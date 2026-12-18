import crypto from "node:crypto";
import { describe, expect, it } from "vitest";
import { buildApi } from "../server/api.ts";
import { gateCode, passCode, returnCode, ticketKeys, toB64 } from "../shared/ticket.ts";
import { setup } from "./fake.ts";

/** A ticket bought, then offered to someone by its holder. `token` is what travels in the link. */
async function offered(mode: "door" | "now" = "door") {
  const s = setup(), { event, gate } = s.makeEvent({ mode });
  const b = await s.buy(event.slug);
  const token = toB64(crypto.randomBytes(32));
  await s.app.offerTicket(b.ticket.id, passCode(b.ticket.id, b.g.signKey, token, s.clock.now()));
  const next = ticketKeys(crypto.randomBytes(32)); // the new holder's phone
  return { ...s, event, gate, b, token, next };
}

describe("passing a ticket to someone you choose", () => {
  it("moves the ticket to the new phone: their QR works, the old one doesn't", async () => {
    const s = await offered();
    await s.app.claimTicket(s.b.ticket.id, s.token, s.next.pubkey);
    const old = s.b.code();
    expect((await s.app.scan(s.gate.key, old)).result).toBe("invalid");
    // The new holder has the payment secret from the link, and signs with their own key.
    const mine = gateCode(s.b.ticket.id, s.next.signKey, s.b.g.secret, s.clock.now());
    expect((await s.app.scan(s.gate.key, mine)).result).toBe("ok");
    await s.app.tick();
    expect(s.app.payable(s.event.id)).toBe(5 * 100_000_000);
  });
  it("works for pay-now tickets too, with no secret in the link", async () => {
    const s = await offered("now");
    await s.app.claimTicket(s.b.ticket.id, s.token, s.next.pubkey);
    expect((await s.app.scan(s.gate.key, gateCode(s.b.ticket.id, s.next.signKey, null, s.clock.now()))).result).toBe("ok");
  });
  it("only the phone holding the ticket can offer it", async () => {
    const s = setup(), { event } = s.makeEvent();
    const b = await s.buy(event.slug), stranger = ticketKeys(crypto.randomBytes(32));
    await expect(s.app.offerTicket(b.ticket.id, passCode(b.ticket.id, stranger.signKey, "x".repeat(43), s.clock.now()))).rejects.toMatchObject({ code: "bad_signature" });
  });
  it("an old signed offer can't be sent again later", async () => {
    const s = setup(), { event } = s.makeEvent();
    const b = await s.buy(event.slug), p = passCode(b.ticket.id, b.g.signKey, "y".repeat(43), s.clock.now());
    s.clock.add(5 * 60_000);
    await expect(s.app.offerTicket(b.ticket.id, p)).rejects.toMatchObject({ code: "stale" });
  });
  it("the link works once: a second claim, or a wrong code, gets nothing", async () => {
    const s = await offered();
    await expect(s.app.claimTicket(s.b.ticket.id, toB64(crypto.randomBytes(32)), s.next.pubkey)).rejects.toMatchObject({ code: "bad_link" });
    await s.app.claimTicket(s.b.ticket.id, s.token, s.next.pubkey);
    const thief = ticketKeys(crypto.randomBytes(32));
    await expect(s.app.claimTicket(s.b.ticket.id, s.token, thief.pubkey)).rejects.toMatchObject({ code: "bad_link" });
  });
  it("claiming twice from the same phone after a lost answer is fine", async () => {
    const s = await offered();
    await s.app.claimTicket(s.b.ticket.id, s.token, s.next.pubkey);
    await expect(s.app.claimTicket(s.b.ticket.id, s.token, s.next.pubkey)).resolves.toBeTruthy();
  });
  it("a new offer replaces the old link", async () => {
    const s = await offered();
    const again = toB64(crypto.randomBytes(32));
    await s.app.offerTicket(s.b.ticket.id, passCode(s.b.ticket.id, s.b.g.signKey, again, s.clock.now()));
    await expect(s.app.claimTicket(s.b.ticket.id, s.token, s.next.pubkey)).rejects.toMatchObject({ code: "bad_link" });
    await expect(s.app.claimTicket(s.b.ticket.id, again, s.next.pubkey)).resolves.toBeTruthy();
  });
  it("after passing it on, the old phone can't hand it back or offer it again", async () => {
    const s = await offered();
    await s.app.claimTicket(s.b.ticket.id, s.token, s.next.pubkey);
    await expect(s.app.giveBack(s.b.ticket.id, returnCode(s.b.ticket.id, s.b.g.signKey, s.clock.now()))).rejects.toBeTruthy();
    await expect(s.app.offerTicket(s.b.ticket.id, passCode(s.b.ticket.id, s.b.g.signKey, "z".repeat(43), s.clock.now()))).rejects.toMatchObject({ code: "bad_signature" });
  });
  it("can't pass a ticket that was used, handed back, or whose event is over", async () => {
    const s = await offered();
    await s.app.scan(s.gate.key, s.b.code());
    await expect(s.app.claimTicket(s.b.ticket.id, s.token, s.next.pubkey)).rejects.toMatchObject({ code: "not_passable" });
    const t = setup(), e = t.makeEvent(), b = await t.buy(e.event.slug);
    t.clock.add(5 * 3_600_000);
    await expect(t.app.offerTicket(b.ticket.id, passCode(b.ticket.id, b.g.signKey, "w".repeat(43), t.clock.now()))).rejects.toMatchObject({ code: "not_passable" });
  });
  it("the new key must be a real, unused key", async () => {
    const s = await offered();
    await expect(s.app.claimTicket(s.b.ticket.id, s.token, "nothex")).rejects.toMatchObject({ code: "bad_key" });
    await expect(s.app.claimTicket(s.b.ticket.id, s.token, s.b.g.pubkey)).rejects.toMatchObject({ code: "bad_key" });
  });
  it("through the web API, the server never sees the payment secret", async () => {
    const s = setup(), { event } = s.makeEvent(), api = buildApi(s.app);
    const b = await s.buy(event.slug), token = toB64(crypto.randomBytes(32)), next = ticketKeys(crypto.randomBytes(32));
    const post = (path: string, body: object) => api.request(`/api/tickets/${b.ticket.id}/${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    expect((await post("offer", passCode(b.ticket.id, b.g.signKey, token, s.clock.now()))).status).toBe(200);
    const r = await post("claim", { token, pubkey: next.pubkey });
    expect(r.status).toBe(200);
    const view = (await r.json()) as { check: string; status: string };
    expect(view.status).toBe("valid");
    expect(JSON.stringify(s.db.prepare("select * from ticket_offers").all())).not.toContain(token);
  });
});
