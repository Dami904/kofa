import { describe, expect, it } from "vitest";
import { buildApi } from "../server/api.ts";
import { checkDraw, drawCommit, entryOf, pickWinners, type DrawProof } from "../shared/draw.ts";
import { CKB, setup } from "./fake.ts";

const HOUR = 3_600_000;
/** A CKB chain that makes a block every 10 seconds of the test clock. */
function chain(now: () => number) {
  const start = now() - 1000 * 10_000, hash = (n: number) => `0x${n.toString(16).padStart(64, "0")}`;
  const block = (n: number) => ({ number: n, hash: hash(n), parentHash: hash(n - 1), timestamp: start + n * 10_000 });
  return {
    tip: async () => block(Math.floor((now() - start) / 10_000)),
    at: async (n: number) => { if (block(n).timestamp > now()) throw new Error("no such block yet"); return block(n); },
  };
}
/** A pay-at-the-door event with 2 seats and a draw in an hour. */
function drawing(seats = 2) {
  const s = setup();
  s.app.beacon = chain(s.clock.now);
  const { event, adminKey, gate } = s.makeEvent({ capacity: seats, drawAt: s.clock.now() + HOUR, startsAt: s.clock.now() + 2 * HOUR, endsAt: s.clock.now() + 5 * HOUR });
  return { ...s, event, adminKey, gate };
}
const status = (s: ReturnType<typeof drawing>, id: string) => s.app.ticket(id).ticket.status;

describe("fair draws", () => {
  it("lets more people enter than there are seats, and none of them can get in yet", async () => {
    const s = drawing(2);
    const entries = [];
    for (let i = 0; i < 5; i++) entries.push(await s.buy(s.event.slug));
    expect(entries.map((b) => status(s, b.ticket.id))).toEqual(Array(5).fill("entry"));
    expect((await s.app.scan(s.gate.key, entries[0].code())).result).toBe("invalid");
  });
  it("picks exactly the seats, gives everyone else their money back at once", async () => {
    const s = drawing(2);
    const entries = [];
    for (let i = 0; i < 5; i++) entries.push(await s.buy(s.event.slug));
    s.clock.add(HOUR);
    await s.app.tick();
    const st = entries.map((b) => status(s, b.ticket.id));
    expect(st.filter((x) => x === "valid")).toHaveLength(2);
    expect(st.filter((x) => x === "not_picked")).toHaveLength(3);
    for (const b of entries.filter((b) => status(s, b.ticket.id) === "not_picked")) expect(s.app.order(b.o.id).status).toBe("released");
    const winner = entries.find((b) => status(s, b.ticket.id) === "valid")!;
    expect((await s.app.scan(s.gate.key, winner.code())).result).toBe("ok");
  });
  it("publishes a draw anyone can check, and it is the one that ran", async () => {
    const s = drawing(2);
    const entries = [];
    for (let i = 0; i < 6; i++) entries.push(await s.buy(s.event.slug));
    const before = s.app.drawInfo(s.event.id);
    expect(before.commit).toMatch(/^[0-9a-f]{64}$/);
    expect(before).not.toHaveProperty("seed");
    s.clock.add(HOUR);
    await s.app.tick();
    const p = s.app.drawInfo(s.event.id) as DrawProof;
    expect(p.commit).toBe(before.commit);
    expect(checkDraw(p, s.event.draw_at!)).toBeNull();
    const won = entries.filter((b) => status(s, b.ticket.id) === "valid").map((b) => entryOf(b.ticket.id)).sort();
    expect([...p.winners].sort()).toEqual(won);
    // Changing anything breaks the check.
    expect(checkDraw({ ...p, winners: [...p.winners].reverse() }, s.event.draw_at!)).not.toBeNull();
    expect(checkDraw({ ...p, seed: "0".repeat(64) }, s.event.draw_at!)).not.toBeNull();
    expect(checkDraw(p, p.block.timestamp + 1)).not.toBeNull();
  });
  it("uses the first block made after entries closed, however late the draw runs, so the server can't pick a block", async () => {
    const s = drawing(2);
    for (let i = 0; i < 5; i++) await s.buy(s.event.slug);
    s.clock.add(HOUR + 30 * 60_000); // the server was down for half an hour
    await s.app.tick();
    const p = s.app.drawInfo(s.event.id) as DrawProof, at = s.event.draw_at!;
    expect(p.block.timestamp).toBeGreaterThanOrEqual(at);
    expect(p.prev.timestamp).toBeLessThan(at);
    expect(p.prev.number).toBe(p.block.number - 1);
    expect(checkDraw(p, at)).toBeNull();
    // A later block, even with a consistent-looking parent, is refused.
    const later = await s.app.beacon!.at(p.block.number + 1);
    expect(checkDraw({ ...p, block: later, prev: p.block, winners: pickWinners(p.seed, later.hash, p.entries, p.seats) }, at)).toMatch(/first block/);
    // So is a parent that isn't the block's real parent.
    expect(checkDraw({ ...p, prev: { ...p.prev, hash: "0x" + "9".repeat(64) } }, at)).not.toBeNull();
  });
  it("the draw is the same whoever repeats it, and different blocks give different winners", () => {
    const entries = Array.from({ length: 50 }, (_, i) => entryOf(`tkt_${i}`)), seed = "ab".repeat(32);
    expect(pickWinners(seed, "0x01", entries, 5)).toEqual(pickWinners(seed, "0x01", [...entries].reverse(), 5));
    expect(pickWinners(seed, "0x01", entries, 5)).not.toEqual(pickWinners(seed, "0x02", entries, 5));
    expect(drawCommit(seed)).toMatch(/^[0-9a-f]{64}$/);
  });
  it("waits for a block made after entries closed, and never draws twice", async () => {
    const s = drawing(1);
    await s.buy(s.event.slug);
    await s.buy(s.event.slug);
    const real = s.app.beacon!, stale = await real.tip();
    s.app.beacon = { tip: async () => stale, at: real.at }; // the CKB node we ask is behind
    s.clock.add(HOUR);
    await s.app.tick();
    expect(s.app.drawInfo(s.event.id)).not.toHaveProperty("seed");
    s.app.beacon = real;
    await s.app.tick();
    const first = s.app.drawInfo(s.event.id) as DrawProof;
    await s.app.tick();
    expect(s.app.drawInfo(s.event.id)).toEqual(first);
  });
  it("two copies of the server drawing at once draw once", async () => {
    const s = drawing(1), { Kofa } = await import("../server/core.ts");
    for (let i = 0; i < 4; i++) await s.buy(s.event.slug);
    const twin = new Kofa(s.db, s.fiber, s.clock.now);
    twin.beacon = s.app.beacon;
    s.clock.add(HOUR);
    await Promise.all([s.app.tick(), twin.tick()]);
    const p = s.app.drawInfo(s.event.id) as DrawProof;
    expect(p.entries).toHaveLength(4);
    expect(p.winners).toHaveLength(1);
  });
  it("with fewer entries than seats, everyone gets in and sales go on as normal", async () => {
    const s = drawing(3);
    const a = await s.buy(s.event.slug);
    s.clock.add(HOUR);
    await s.app.tick();
    expect(status(s, a.ticket.id)).toBe("valid");
    const late = await s.buy(s.event.slug);
    expect(status(s, late.ticket.id)).toBe("valid");
  });
  it("a payment that lands after the draw, when seats are gone, is given straight back", async () => {
    const s = drawing(1);
    await s.buy(s.event.slug);
    s.clock.add(HOUR - 5 * 60_000);
    const g = s.guest(), o = await s.order(s.event.slug, g); // still paying when the draw runs
    s.clock.add(5 * 60_000);
    await s.app.tick();
    s.fiber.pay(o.hash);
    await s.app.tick();
    await s.app.tick();
    expect(s.app.order(o.id).status).toBe("released");
    expect(s.app.ticketForOrder(o.id)?.status).toBe("not_picked");
  });
  it("entries can be withdrawn before the draw, money back", async () => {
    const { returnCode } = await import("../shared/ticket.ts");
    const s = drawing(1), b = await s.buy(s.event.slug);
    await s.app.giveBack(b.ticket.id, returnCode(b.ticket.id, b.g.signKey, s.clock.now()));
    expect(s.app.order(b.o.id).status).toBe("released");
  });
  it("cancelling before the draw returns every entry", async () => {
    const s = drawing(1), b = await s.buy(s.event.slug);
    await s.app.cancelEvent(s.event.id);
    expect(s.app.order(b.o.id).status).toBe("released");
    expect(status(s, b.ticket.id)).toBe("returned");
  });
  it("draws need pay at the door, a draw time before the start, and cap entries", async () => {
    const s = setup(), t = s.clock.now();
    const base = { startsAt: t + 2 * HOUR, endsAt: t + 4 * HOUR };
    expect(() => s.makeEvent({ ...base, mode: "now", drawAt: t + HOUR })).toThrow(/pay at the door/i);
    expect(() => s.makeEvent({ ...base, drawAt: t + 3 * HOUR })).toThrow(/before the event starts/);
    expect(() => s.makeEvent({ ...base, drawAt: t - 1 })).toThrow(/future/);
    const d = drawing(1);
    for (let i = 0; i < 10; i++) await d.buy(d.event.slug);
    await expect(d.order(d.event.slug, d.guest())).rejects.toMatchObject({ code: "sold_out" });
  });
  it("shows the draw on the event page through the web API", async () => {
    const s = drawing(2), api = buildApi(s.app);
    await s.buy(s.event.slug);
    const v = (await (await api.request(`/api/events/${s.event.slug}`)).json()) as { drawAt: number; draw: { commit: string } };
    expect(v.drawAt).toBe(s.event.draw_at);
    expect(v.draw.commit).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(v)).not.toContain(s.db.prepare("select draw_seed from events").get()!.draw_seed as string);
    void CKB;
  });
});
