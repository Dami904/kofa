import { describe, expect, it } from "vitest";
import { buildApi } from "../server/api.ts";
import { CKB, setup } from "./fake.ts";

/** An event with `n` guests who were let in and whose money the organizer has collected. */
async function earned(n = 2) {
  const s = setup(), { event, adminKey, gate } = s.makeEvent({ capacity: 10 });
  for (let i = 0; i < n; i++) {
    const b = await s.buy(event.slug);
    await s.app.scan(gate.key, b.code());
  }
  await s.app.tick();
  return { ...s, event, adminKey, gate };
}

describe("organizers getting paid", () => {
  it("sends money the organizer has collected to their own wallet", async () => {
    const s = await earned(2);
    expect(s.app.payable(s.event.id)).toBe(10 * CKB);
    const p = await s.app.withdraw(s.event.id, s.wallet.invoice(4 * CKB));
    expect(p.status).toBe("paid");
    expect(s.wallet.received).toBe(4 * CKB);
    expect(s.app.payable(s.event.id)).toBe(6 * CKB);
  });
  it("can't touch money that is still locked for guests who haven't come in", async () => {
    const s = setup(), { event } = s.makeEvent();
    await s.buy(event.slug);
    expect(s.app.payable(event.id)).toBe(0);
    await expect(s.app.withdraw(event.id, s.wallet.invoice(1 * CKB))).rejects.toThrow(/more than/);
    expect(s.wallet.received).toBe(0);
  });
  it("keeps room for the network fee, and charges only the fee really paid", async () => {
    const s = await earned(1);
    await expect(s.app.withdraw(s.event.id, s.wallet.invoice(5 * CKB))).rejects.toThrow(/more than/);
    s.payer.fee = 1000;
    await s.app.withdraw(s.event.id, s.wallet.invoice(4 * CKB));
    expect(s.app.payable(s.event.id)).toBe(1 * CKB - 1000);
  });
  it("a payment still on its way stays on its way: the money stays held and nothing is sent again", async () => {
    const s = await earned(2);
    s.payer.slow = true;
    const p = await s.app.withdraw(s.event.id, s.wallet.invoice(4 * CKB));
    expect(p.status).toBe("sending");
    for (let i = 0; i < 3; i++) await s.app.tick();
    expect(s.app.payouts(s.event.id)[0].status).toBe("sending");
    expect(s.app.payable(s.event.id)).toBeLessThanOrEqual(6 * CKB);
    await expect(s.app.withdraw(s.event.id, s.wallet.invoice(6 * CKB))).rejects.toThrow(/more than/);
    expect(s.payer.sent).toBe(1);
    s.payer.settle();
    await s.app.tick();
    expect(s.app.payouts(s.event.id)[0].status).toBe("paid");
    expect(s.app.payable(s.event.id)).toBe(6 * CKB);
  });
  it("a refusal from the node is only a failure if the node really never started the payment", async () => {
    const s = await earned(2);
    s.payer.refuseAfterStart = true;
    const p = await s.app.withdraw(s.event.id, s.wallet.invoice(4 * CKB));
    expect(p.status).toBe("paid");
    expect(s.app.payable(s.event.id)).toBe(6 * CKB);
    await expect(s.app.withdraw(s.event.id, s.wallet.invoice(7 * CKB))).rejects.toThrow(/more than/);
  });
  it("never pays one invoice twice, even when asked twice", async () => {
    const s = await earned(2), inv = s.wallet.invoice(3 * CKB);
    const [a, b] = await Promise.all([s.app.withdraw(s.event.id, inv), s.app.withdraw(s.event.id, inv)]);
    expect(a.id).toBe(b.id);
    expect(s.wallet.received).toBe(3 * CKB);
  });
  it("two withdrawals at once can't add up to more than there is", async () => {
    const s = await earned(1);
    const r = await Promise.allSettled([s.app.withdraw(s.event.id, s.wallet.invoice(4 * CKB)), s.app.withdraw(s.event.id, s.wallet.invoice(4 * CKB))]);
    expect(r.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    expect(s.wallet.received).toBe(4 * CKB);
  });
  it("a lost answer is not a failure: it checks, and never sends again", async () => {
    const s = await earned(2);
    s.payer.loseAnswer = true;
    const p = await s.app.withdraw(s.event.id, s.wallet.invoice(3 * CKB));
    expect(p.status).toBe("sending");
    s.payer.loseAnswer = false;
    await s.app.tick();
    expect(s.app.payouts(s.event.id)[0].status).toBe("paid");
    expect(s.wallet.received).toBe(3 * CKB);
    expect(s.payer.sent).toBe(1);
  });
  it("sends after all if the node was down when asked", async () => {
    const s = await earned(2);
    s.payer.offline = true;
    expect((await s.app.withdraw(s.event.id, s.wallet.invoice(3 * CKB))).status).toBe("sending");
    expect(s.app.payable(s.event.id)).toBeLessThan(7 * CKB); // held back while unsure
    s.payer.offline = false;
    await s.app.tick();
    expect(s.app.payouts(s.event.id)[0].status).toBe("paid");
    expect(s.wallet.received).toBe(3 * CKB);
  });
  it("gives the money back to the balance when a payment fails", async () => {
    const s = await earned(2);
    s.payer.failNext = true;
    await s.app.withdraw(s.event.id, s.wallet.invoice(3 * CKB));
    await s.app.tick();
    expect(s.app.payouts(s.event.id)[0].status).toBe("failed");
    expect(s.app.payable(s.event.id)).toBe(10 * CKB);
  });
  it("lets an unsent payout go once its invoice has run out", async () => {
    const s = await earned(2);
    s.payer.offline = true;
    await s.app.withdraw(s.event.id, s.wallet.invoice(3 * CKB, 120));
    s.clock.add(4 * 60_000);
    s.payer.offline = false;
    await s.app.tick();
    expect(s.app.payouts(s.event.id)[0].status).toBe("failed");
    expect(s.wallet.received).toBe(0);
    expect(s.app.payable(s.event.id)).toBe(10 * CKB);
  });
  it("refuses invoices it can't or shouldn't pay", async () => {
    const s = await earned(2);
    // Refused on purpose (a 400 with a reason), not by some error further down.
    const no = (inv: string, why: RegExp) => expect(s.app.withdraw(s.event.id, inv)).rejects.toMatchObject({ code: "bad_invoice", message: expect.stringMatching(why) });
    await no("hello", /isn't a Fiber invoice/);
    await no(s.wallet.invoice(0), /amount/);
    await no(s.wallet.invoice(1 * CKB, 30), /runs out/);
    await no(s.wallet.invoice(1 * CKB, 600, "Fibb"), /testnet/);
    await no(s.wallet.invoice(1 * CKB, 600, "Fibt", "0xabc"), /CKB/);
    // An invoice for a ticket on this site: paying it would buy tickets with the organizer's money.
    const o = await s.order(s.event.slug, s.guest());
    await no(s.wallet.invoiceFor(o.hash, 5 * CKB), /ticket/);
    expect(s.wallet.received).toBe(0);
  });
  it("an invoice used for one event can't be paid from another", async () => {
    const s = await earned(2), b = s.makeEvent({ capacity: 10 });
    await s.app.scan(b.gate.key, (await s.buy(b.event.slug)).code());
    await s.app.tick();
    const inv = s.wallet.invoice(1 * CKB);
    await s.app.withdraw(s.event.id, inv);
    await expect(s.app.withdraw(b.event.id, inv)).rejects.toMatchObject({ code: "bad_invoice" });
    expect(s.app.payouts(b.event.id)).toHaveLength(0);
    expect(s.app.payable(b.event.id)).toBe(5 * CKB);
  });
  it("a node that hasn't listed a payment it already started is not a failure", async () => {
    const s = await earned(2);
    s.payer.lagging = 1; // sent, then the node says "not found" once, then "already exists"
    s.payer.loseAnswer = true;
    await s.app.withdraw(s.event.id, s.wallet.invoice(3 * CKB));
    s.payer.loseAnswer = false;
    await s.app.tick();
    await s.app.tick();
    expect(s.app.payouts(s.event.id)[0].status).toBe("paid");
    expect(s.app.payable(s.event.id)).toBe(7 * CKB);
  });
  it("is off when the site has no payout key", async () => {
    const s = await earned(1);
    s.app.payer = null;
    await expect(s.app.withdraw(s.event.id, s.wallet.invoice(1 * CKB))).rejects.toThrow(/switched off/);
  });
  it("each event pays out only its own money", async () => {
    const s = await earned(1), other = s.makeEvent();
    expect(s.app.payable(other.event.id)).toBe(0);
    await expect(s.app.withdraw(other.event.id, s.wallet.invoice(1 * CKB))).rejects.toThrow(/more than/);
  });
  it("pay-now money can be withdrawn once collected", async () => {
    const s = setup(), { event } = s.makeEvent({ mode: "now" });
    await s.buy(event.slug);
    await s.app.tick();
    expect(s.app.payable(event.id)).toBe(5 * CKB);
  });
  it("tells the organizer about a payout that hasn't finished", async () => {
    const s = await earned(2);
    s.payer.offline = true;
    await s.app.withdraw(s.event.id, s.wallet.invoice(3 * CKB, 3600));
    s.clock.add(6 * 60_000);
    expect(s.app.alerts(s.event.id).map((a) => a.kind)).toContain("payout_stuck");
  });
  it("only the organizer's private link can ask, through the web API", async () => {
    const s = await earned(2), api = buildApi(s.app);
    const ask = (key: string) => api.request(`/api/events/${s.event.slug}/payouts`, { method: "POST", headers: { "content-type": "application/json", "x-admin-key": key }, body: JSON.stringify({ invoice: s.wallet.invoice(1 * CKB) }) });
    expect((await ask("x".repeat(40))).status).toBe(403);
    expect(s.wallet.received).toBe(0);
    const r = await ask(s.adminKey);
    expect(r.status).toBe(201);
    expect(await r.json()).toMatchObject({ status: "paid", amountCkb: 1 });
    const d = await (await api.request(`/api/events/${s.event.slug}/admin`, { headers: { "x-admin-key": s.adminKey } })).json() as { payable: number; payouts: unknown[] };
    expect(d.payable).toBe(9 * CKB);
    expect(d.payouts).toHaveLength(1);
  });
  it("gate links can't withdraw", async () => {
    const s = await earned(2), api = buildApi(s.app);
    const r = await api.request(`/api/events/${s.event.slug}/payouts`, { method: "POST", headers: { "content-type": "application/json", "x-admin-key": s.gate.key }, body: JSON.stringify({ invoice: s.wallet.invoice(1 * CKB) }) });
    expect(r.status).toBe(403);
  });
});
