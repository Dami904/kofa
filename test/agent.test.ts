import crypto from "node:crypto";
import { describe, expect, it } from "vitest";
import { buildApi } from "../server/api.ts";
import { ticketKeys } from "../shared/ticket.ts";
import { setup } from "./fake.ts";

process.env.LOG = "off";

// An AI agent buying a ticket for its person: the same order rules as a phone, answered the x402 way.
describe("agents buy with HTTP 402 and a Fiber invoice", () => {
  const agent = () => {
    const keys = ticketKeys(crypto.randomBytes(32));
    return { keys, body: { pubkey: keys.pubkey, hash: keys.hash, device: "agent-" + crypto.randomUUID() } };
  };
  const buy = (api: ReturnType<typeof buildApi>, slug: string, body: object) =>
    api.request(`/api/events/${slug}/buy`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

  it("first call: 402 with a Fiber invoice to pay, and no ticket", async () => {
    const s = setup(), { event } = s.makeEvent(), api = buildApi(s.app), a = agent();
    const r = await buy(api, event.slug, a.body);
    expect(r.status).toBe(402);
    const j = (await r.json()) as { accepts: { scheme: string; network: string; maxAmountRequired: string; asset: string; extra: { invoice: string; paymentHash: string; order: string } }[] };
    expect(j.accepts[0]).toMatchObject({ scheme: "fiber-hold-invoice", network: "fiber-testnet", asset: "CKB", maxAmountRequired: String(event.price) });
    expect(j.accepts[0].extra.invoice).toMatch(/^fibt/);
    expect(j.accepts[0].extra.paymentHash).toBe(a.keys.hash);
    // The same requirements in the header, as x402 clients look for them there.
    const header = JSON.parse(Buffer.from(r.headers.get("payment-required") ?? "", "base64").toString()) as { accepts: unknown[] };
    expect(header.accepts).toEqual(j.accepts);
    expect(s.app.ticketForOrder(j.accepts[0].extra.order)).toBeUndefined();
  });
  it("after paying, the same call returns the ticket: one order, one ticket", async () => {
    const s = setup(), { event } = s.makeEvent(), api = buildApi(s.app), a = agent();
    const first = (await (await buy(api, event.slug, a.body)).json()) as { accepts: { extra: { order: string } }[] };
    s.fiber.pay(a.keys.hash);
    const r = await buy(api, event.slug, a.body);
    expect(r.status).toBe(200);
    const j = (await r.json()) as { order: string; ticket: { id: string; url: string; status: string } };
    expect(j.order).toBe(first.accepts[0].extra.order);
    expect(j.ticket.status).toBe("valid");
    expect(j.ticket.url).toBe(`/t/${j.ticket.id}`);
    expect((await (await buy(api, event.slug, a.body)).json()) as object).toEqual(j); // asking again changes nothing
    expect(s.app.summary(event).sold).toBe(1);
  });
  it("never learns the agent's secret: pay at the door still pays the organizer only at the gate", async () => {
    const s = setup(), { event } = s.makeEvent(), api = buildApi(s.app), a = agent();
    await buy(api, event.slug, a.body);
    s.fiber.pay(a.keys.hash);
    await buy(api, event.slug, a.body);
    expect(s.fiber.earned).toBe(0);
    expect(JSON.stringify(s.db.prepare("select * from orders").all())).not.toContain(Buffer.from(a.keys.secret).toString("hex"));
  });
  it("the same rules as people: sold out, limits and invite codes", async () => {
    const s = setup(), { event } = s.makeEvent({ capacity: 1 }), api = buildApi(s.app);
    expect((await buy(api, event.slug, agent().body)).status).toBe(402);
    const full = await buy(api, event.slug, agent().body);
    expect(full.status).toBe(409);
    expect(((await full.json()) as { error: string }).error).toBe("sold_out");
    const inv = s.makeEvent({ inviteOnly: true });
    expect((await buy(api, inv.event.slug, agent().body)).status).toBe(403);
  });
  it("an order that ran out unpaid says so, and isn't brought back", async () => {
    const s = setup(), { event } = s.makeEvent(), api = buildApi(s.app), a = agent();
    await buy(api, event.slug, a.body);
    s.clock.add(11 * 60_000);
    await s.app.tick();
    await s.app.tick();
    const r = await buy(api, event.slug, a.body);
    expect(r.status).toBe(410);
  });
  it("agents can find the instructions without signing in", async () => {
    const s = setup(), api = buildApi(s.app);
    const r = await api.request("/api/agents");
    expect(r.status).toBe(200);
    const j = (await r.json()) as { buy: string; skill: string };
    expect(j.buy).toBe("POST /api/events/{slug}/buy");
    expect(j.skill).toBe("/skill.md");
  });
  it("a deposit event names both invoices, and gives the ticket only once both are paid", async () => {
    const s = setup(), { event } = s.makeEvent({ deposit: 1e8 }), api = buildApi(s.app), a = agent();
    const j = (await (await buy(api, event.slug, a.body)).json()) as { accepts: { maxAmountRequired: string; extra: { paymentHash: string; deposit: { invoice: string; paymentHash: string; amount: string } } }[] };
    const x = j.accepts[0];
    expect(x.maxAmountRequired).toBe(String(event.price));
    expect(x.extra.deposit.amount).toBe("100000000");
    expect(x.extra.deposit.invoice).toMatch(/^fibt/);
    s.fiber.pay(x.extra.paymentHash);
    expect((await buy(api, event.slug, a.body)).status).toBe(402);
    s.fiber.pay(x.extra.deposit.paymentHash);
    expect((await buy(api, event.slug, a.body)).status).toBe(200);
  });
});
