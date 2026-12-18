import { describe, expect, it } from "vitest";
import { buildApi } from "../server/api.ts";
import { RUSD, assetOf, money } from "../shared/asset.ts";
import { CKB, setup } from "./fake.ts";

const UNIT = CKB; // RUSD also has 8 decimals

/** A Kofa whose node has a channel that can take RUSD. */
function withRusd() {
  const s = setup();
  s.fiber.rusdCanReceive = 1000 * UNIT;
  return s;
}

describe("prices in a stablecoin (RUSD)", () => {
  it("knows RUSD by its token script and by how an invoice names it", () => {
    expect(assetOf(null)).toBe("CKB");
    expect(assetOf(RUSD.script)).toBe("RUSD");
    expect(assetOf(RUSD.molecule)).toBe("RUSD");
    expect(assetOf(RUSD.molecule.toUpperCase().replace("0X", "0x"))).toBe("RUSD");
    expect(assetOf({ ...RUSD.script, args: "0x01" })).toBeNull();
    expect(assetOf("0x1234")).toBeNull();
    expect(money(250_000_000, "RUSD")).toBe("2.5 RUSD");
  });
  it("an RUSD event asks the guest for RUSD, not CKB", async () => {
    const s = withRusd(), { event } = s.makeEvent({ asset: "RUSD", price: 3 * UNIT });
    expect(event.asset).toBe("RUSD");
    const o = await s.order(event.slug, s.guest());
    expect(s.fiber.inv.get(o.hash)).toMatchObject({ asset: "RUSD", amount: 3 * UNIT });
  });
  it("CKB stays the default", async () => {
    const s = setup(), { event } = s.makeEvent();
    expect(event.asset).toBe("CKB");
    const o = await s.order(event.slug, s.guest());
    expect(s.fiber.inv.get(o.hash)?.asset).toBe("CKB");
  });
  it("won't sell an RUSD ticket when the node has no room for RUSD, whatever its CKB room", async () => {
    const s = setup(), { event } = s.makeEvent({ asset: "RUSD", price: 3 * UNIT });
    await expect(s.order(event.slug, s.guest())).rejects.toThrow(/can't take/);
    s.fiber.rusdCanReceive = 1000 * UNIT;
    s.fiber.canReceive = 0;
    await expect(s.order(event.slug, s.guest())).resolves.toBeTruthy();
  });
  it("lets guests in and pays the organizer in RUSD, the same way as CKB", async () => {
    const s = withRusd(), { event, gate } = s.makeEvent({ asset: "RUSD", price: 3 * UNIT });
    const b = await s.buy(event.slug);
    expect((await s.app.scan(gate.key, b.code())).result).toBe("ok");
    await s.app.tick();
    expect(s.app.payable(event.id)).toBe(3 * UNIT);
  });
  it("pays an RUSD event's organizer only with an RUSD invoice", async () => {
    const s = withRusd(), { event, gate } = s.makeEvent({ asset: "RUSD", price: 3 * UNIT });
    await s.app.scan(gate.key, (await s.buy(event.slug)).code());
    await s.app.tick();
    await expect(s.app.withdraw(event.id, s.wallet.invoice(1 * UNIT))).rejects.toThrow(/RUSD/);
    const p = await s.app.withdraw(event.id, s.wallet.invoice(1 * UNIT, 600, "Fibt", RUSD.molecule));
    expect(p.status).toBe("paid");
  });
  it("won't pay a CKB event's money to an RUSD invoice, or any other token", async () => {
    const s = setup(), { event, gate } = s.makeEvent();
    await s.app.scan(gate.key, (await s.buy(event.slug)).code());
    await s.app.tick();
    await expect(s.app.withdraw(event.id, s.wallet.invoice(1 * CKB, 600, "Fibt", RUSD.molecule))).rejects.toThrow(/CKB/);
    await expect(s.app.withdraw(event.id, s.wallet.invoice(1 * CKB, 600, "Fibt", "0xdeadbeef"))).rejects.toThrow(/CKB/);
    expect(s.wallet.received).toBe(0);
  });
  it("keeps each coin's totals apart in the public record", async () => {
    const s = withRusd();
    const a = s.makeEvent(), b = s.makeEvent({ asset: "RUSD", price: 2 * UNIT });
    await s.app.scan(a.gate.key, (await s.buy(a.event.slug)).code());
    await s.app.scan(b.gate.key, (await s.buy(b.event.slug)).code());
    await s.app.tick();
    const r = s.app.record();
    expect(r.totals.paid).toBe(5 * CKB);
    expect(r.totalsByAsset.RUSD.paid).toBe(2 * UNIT);
    expect(r.events.find((e) => e.slug === b.event.slug)?.asset).toBe("RUSD");
  });
  it("organizers pick the coin through the web API, and only a coin we take", async () => {
    const s = withRusd(), api = buildApi(s.app);
    const base = { title: "Stable Night", description: "", venue: "Hall", organizer: "Me", startsAt: s.clock.now() + 3_600_000, endsAt: s.clock.now() + 7_200_000, priceCkb: 2.5, capacity: 10, perDevice: 2, mode: "door" };
    const make = (extra: object) => api.request("/api/events", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...base, ...extra }) });
    const ok = await make({ asset: "RUSD" });
    expect(ok.status).toBe(201);
    const { event } = (await ok.json()) as { event: { asset: string; priceCkb: number } };
    expect(event).toMatchObject({ asset: "RUSD", priceCkb: 2.5 });
    expect((await make({ asset: "USDT" })).status).toBe(400);
    expect((await (await make({})).json()) as object).toMatchObject({ event: { asset: "CKB" } });
  });
});
