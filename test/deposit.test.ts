import { describe, expect, it } from "vitest";
import { buildApi } from "../server/api.ts";
import { CKB, setup } from "./fake.ts";

process.env.LOG = "off";
const refused = (p: Promise<unknown>) => p.then(() => "allowed", (e) => e.code);

// "Part now, rest at the door": a deposit the organizer gets at once, and the rest locked until the gate.
describe("a deposit: part now, the rest at the door", () => {
  const withDeposit = () => {
    const s = setup(), ev = s.makeEvent({ price: 5 * CKB, deposit: 1 * CKB });
    const start = async () => {
      const g = s.guest(), o = await s.order(ev.event.slug, g);
      const d = s.app.order(o.pair!);
      return { g, o, d };
    };
    return { s, ev, start };
  };

  it("each order is two locks: the rest with the guest's secret, the deposit with Kofa's", async () => {
    const { start } = withDeposit(), { g, o, d } = await start();
    expect(o).toMatchObject({ amount: 4 * CKB, hash: g.hash, mode: "door", part: null });
    expect(d).toMatchObject({ amount: 1 * CKB, mode: "now", part: "deposit", pair: o.id });
    expect(d.secret).toMatch(/^0x/);
    expect(o.secret).toBeNull();
  });
  it("no ticket until both are locked", async () => {
    const { s, start } = withDeposit(), { o, d } = await start();
    s.fiber.pay(o.hash);
    await s.app.tick();
    expect(s.app.ticketForOrder(o.id)).toBeUndefined();
    s.fiber.pay(d.hash);
    await s.app.tick();
    expect(s.app.ticketForOrder(o.id)?.status).toBe("valid");
  });
  it("the deposit reaches the organizer at once; the rest only at the gate", async () => {
    const { s, ev, start } = withDeposit(), { g, o, d } = await start();
    s.fiber.pay(o.hash); s.fiber.pay(d.hash);
    await s.app.tick(); await s.app.tick();
    expect(s.fiber.earned).toBe(1 * CKB);
    const t = s.app.ticketForOrder(o.id)!;
    const { gateCode } = await import("../shared/ticket.ts");
    await s.app.scan(ev.gate.key, gateCode(t.id, g.signKey, g.secret, s.clock.now()));
    await s.app.tick();
    expect(s.fiber.earned).toBe(5 * CKB);
  });
  it("only one of the two paid in time: both are cancelled and the guest gets everything back", async () => {
    const { s, start } = withDeposit(), { o, d } = await start();
    s.fiber.pay(o.hash);
    s.clock.add(11 * 60_000);
    for (let i = 0; i < 3; i++) await s.app.tick();
    expect(s.app.order(o.id).status).toBe("released");
    expect(["released", "expired"]).toContain(s.app.order(d.id).status);
    expect(s.app.ticketForOrder(o.id)).toBeUndefined();
    expect(s.fiber.earned).toBe(0);
  });
  it("one part paid and the other cancelled on the node: the paid part is returned, not left locked", async () => {
    const { s, start } = withDeposit(), { o, d } = await start();
    s.fiber.pay(o.hash);
    await s.fiber.cancel(d.hash);
    await s.app.advance(d.id);
    expect(s.app.order(d.id).status).toBe("expired");
    await s.app.advance(o.id);
    expect(s.app.order(o.id).status).not.toBe("waiting");
  });
  it("when one part runs out of time, the other part is returned straight away too", async () => {
    const { s, start } = withDeposit(), { o, d } = await start();
    s.fiber.pay(d.hash);
    s.clock.add(11 * 60_000);
    await s.app.advance(o.id);
    expect(s.app.order(d.id).status).not.toBe("waiting");
  });
  it("a no-show: the rest returns to the guest after the event, the organizer keeps the deposit", async () => {
    const { s, start } = withDeposit(), { o, d } = await start();
    s.fiber.pay(o.hash); s.fiber.pay(d.hash);
    await s.app.tick(); await s.app.tick();
    s.clock.add(5 * 3_600_000 + 7 * 3_600_000);
    for (let i = 0; i < 3; i++) await s.app.tick();
    expect(s.app.order(o.id).status).toBe("released");
    expect(s.app.order(d.id).status).toBe("paid");
    expect(s.fiber.earned).toBe(1 * CKB);
  });
  it("event cancelled: the rest returns by itself, and the deposit shows as a refund the organizer owes", async () => {
    const { s, ev, start } = withDeposit(), { o, d } = await start();
    s.fiber.pay(o.hash); s.fiber.pay(d.hash);
    await s.app.tick(); await s.app.tick();
    await s.app.cancelEvent(ev.event.id);
    await s.app.tick();
    expect(s.app.order(o.id).status).toBe("released");
    expect(s.app.ticketForOrder(o.id)?.status).toBe("refund_owed");
    expect(s.app.summary(s.app.event(ev.event.slug)).refundsOwed).toBe(1);
    expect(s.app.record().totals.refundsOwed).toBe(1 * CKB);
  });
  it("a deposit order counts as one seat and one per person, not two", async () => {
    const s = setup(), { event } = s.makeEvent({ capacity: 2, perDevice: 1, deposit: 1 * CKB });
    await s.order(event.slug, s.guest("phone-a-0000000000"));
    expect(event.capacity - s.app.seatsTaken(event.id)).toBe(1);
    expect(await refused(s.order(event.slug, s.guest("phone-a-0000000000")))).toBe("limit");
  });
  it("the organizer can withdraw deposits; the public record counts them as paid", async () => {
    const { s, ev, start } = withDeposit(), { o, d } = await start();
    s.fiber.pay(o.hash); s.fiber.pay(d.hash);
    await s.app.tick(); await s.app.tick();
    expect(s.app.payable(ev.event.id)).toBe(1 * CKB);
    expect(s.app.record().totals).toMatchObject({ sold: 1, paid: 1 * CKB, locked: 4 * CKB });
  });
  it("a deposit must be less than the price, needs pay at the door, and can't be used with a draw", () => {
    const s = setup();
    expect(() => s.makeEvent({ price: 5 * CKB, deposit: 5 * CKB })).toThrow(/less than the price/);
    expect(() => s.makeEvent({ mode: "now", deposit: 1 * CKB })).toThrow(/pay at the door/);
    expect(() => s.makeEvent({ deposit: 1 * CKB, drawAt: s.clock.now() + 60_000 })).toThrow(/draw/);
  });
  it("the guest sees both invoices, and the demo wallet pays both", async () => {
    const s = setup(), { event } = s.makeEvent({ deposit: 1 * CKB }), g = s.guest(), api = buildApi(s.app);
    const r = await api.request(`/api/events/${event.slug}/orders`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ pubkey: g.pubkey, hash: g.hash, device: g.device }) });
    const v = (await r.json()) as { amountCkb: number; invoice: string; deposit: { amountCkb: number; invoice: string } };
    expect(v.amountCkb).toBe(4);
    expect(v.deposit.amountCkb).toBe(1);
    expect(v.deposit.invoice).toMatch(/^fibt/);
    expect(v.deposit.invoice).not.toBe(v.invoice);
  });
});
