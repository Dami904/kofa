import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import crypto from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { buildApi } from "../server/api.ts";
import { Kofa } from "../server/core.ts";
import { gateCode, parseGateCode, returnCode, ticketKeys, toB64, toHex } from "../shared/ticket.ts";
import { CKB, setup } from "./fake.ts";
import { openDb } from "../server/db.ts";

process.env.LOG = "off";
const refused = (p: Promise<unknown>) => p.then(() => "allowed", (e) => e.code);

describe("buying", () => {
  it("gives no ticket until the money is locked on the organizer's node", async () => {
    const s = setup(), { event } = s.makeEvent(), o = await s.order(event.slug, s.guest());
    expect(o.status).toBe("waiting");
    await s.app.tick();
    expect(s.app.ticketForOrder(o.id)).toBeUndefined();
    s.fiber.pay(o.hash);
    await s.app.tick();
    expect(s.app.ticketForOrder(o.id)?.status).toBe("valid");
    expect(s.fiber.earned).toBe(0); // locked, not collected
  });
  it("never gives the last seat to two people", async () => {
    const s = setup(), { event } = s.makeEvent({ capacity: 1 });
    const r = await Promise.all([refused(s.order(event.slug, s.guest())), refused(s.order(event.slug, s.guest()))]);
    expect(r.sort()).toEqual(["allowed", "sold_out"]);
  });
  it("one payment makes one ticket, however often we look", async () => {
    const s = setup(), { event } = s.makeEvent(), b = await s.buy(event.slug);
    await Promise.all([s.app.tick(), s.app.advance(b.o.id), s.app.advance(b.o.id)]);
    expect(s.app.summary(event).sold).toBe(1);
  });
  it("a retry returns the same order", async () => {
    const s = setup(), { event } = s.makeEvent(), g = s.guest();
    const [a, b] = await Promise.all([s.order(event.slug, g), s.order(event.slug, g)]);
    const c = await s.order(event.slug, g);
    expect(new Set([a.id, b.id, c.id]).size).toBe(1);
    expect(s.app.seatsTaken(event.id)).toBe(1);
  });
  it("frees an unpaid seat only after cancelling its invoice", async () => {
    const s = setup(), { event } = s.makeEvent({ capacity: 1 }), o = await s.order(event.slug, s.guest());
    s.clock.add(11 * 60_000);
    await s.app.tick();
    expect(s.fiber.inv.get(o.hash)!.status).toBe("Cancelled");
    expect(await refused(s.order(event.slug, s.guest()))).toBe("allowed");
  });
  it("enforces the per-device limit", async () => {
    const s = setup(), { event } = s.makeEvent({ perDevice: 1 });
    await s.order(event.slug, s.guest("same-phone"));
    expect(await refused(s.order(event.slug, s.guest("same-phone")))).toBe("limit");
  });
  it("stops selling when the channel has no room, or the node is offline", async () => {
    const s = setup(), { event } = s.makeEvent();
    s.fiber.canReceive = 7 * CKB;
    await s.order(event.slug, s.guest());
    expect(await refused(s.order(event.slug, s.guest()))).toBe("no_room");
    s.fiber.offline = true;
    expect(await refused(s.order(event.slug, s.guest()))).toBe("node_offline");
  });
  it("won't accept a cheaper invoice that already exists on the node", async () => {
    const s = setup(), { event } = s.makeEvent(), g = s.guest();
    s.fiber.inv.set(g.hash, { amount: 1, status: "Received", expires: Infinity, asset: "CKB" });
    const o = await s.order(event.slug, g);
    await s.app.tick();
    expect(s.app.order(o.id).status).toBe("expired");
    expect(s.app.ticketForOrder(o.id)).toBeUndefined();
  });
  it("refuses pay at the door for events too far away", () => {
    const s = setup(), far = s.clock.now() + 13 * 86_400_000;
    expect(() => s.makeEvent({ startsAt: far, endsAt: far + 1000 })).toThrow(/within 12 days/);
    expect(() => s.makeEvent({ startsAt: far, endsAt: far + 1000, mode: "now" })).not.toThrow();
  });
  it("pay now: collects only after the ticket is saved", async () => {
    const s = setup(), { event, gate } = s.makeEvent({ mode: "now" }), b = await s.buy(event.slug);
    expect(s.app.order(b.o.id).status).toBe("paid");
    expect(s.fiber.earned).toBe(5 * CKB);
    expect((await s.app.scan(gate.key, b.code())).result).toBe("ok");
    expect(s.fiber.earned).toBe(5 * CKB);
  });
});

describe("at the gate", () => {
  it("lets the guest in once and pays the organizer at that moment", async () => {
    const s = setup(), { event, gate } = s.makeEvent(), b = await s.buy(event.slug);
    expect(await s.app.scan(gate.key, b.code())).toMatchObject({ result: "ok", payment: "paid" });
    expect(s.fiber.earned).toBe(5 * CKB);
    expect((await s.app.scan(gate.key, b.code())).result).toBe("used");
    expect(s.fiber.earned).toBe(5 * CKB);
  });
  it("two scans at the same instant: one gets in", async () => {
    const s = setup(), { event, gate } = s.makeEvent(), b = await s.buy(event.slug), c = b.code();
    const r = await Promise.all([1, 2, 3].map(() => s.app.scan(gate.key, c)));
    expect(r.map((x) => x.result).sort()).toEqual(["ok", "used", "used"]);
  });
  it("refuses screenshots, fakes, other phones and other events", async () => {
    const s = setup(), { event, gate } = s.makeEvent(), other = s.makeEvent(), b = await s.buy(event.slug);
    const old = b.code(), thief = s.guest(), now = s.clock.now;
    const say = async (key: string, code: string) => (await s.app.scan(key, code)).message;
    expect(await say(gate.key, "hello")).toMatch(/not a Kofa ticket/);
    expect(await say(gate.key, gateCode(b.ticket.id, thief.signKey, b.g.secret, now()))).toMatch(/not made by the ticket owner/);
    expect(await say(gate.key, gateCode(b.ticket.id, b.g.signKey, thief.secret, now()))).toMatch(/doesn't match/);
    expect(await say(gate.key, gateCode(b.ticket.id, b.g.signKey, null, now()))).toMatch(/missing its payment/);
    expect(await say(other.gate.key, b.code())).toMatch(/different event/);
    s.clock.add(90_000);
    expect(await say(gate.key, old)).toMatch(/screenshot/);
    expect(s.fiber.earned).toBe(0);
    expect((await s.app.scan(gate.key, b.code())).result).toBe("ok");
  });
  it("refuses when the lock is gone", async () => {
    const s = setup(), { event, gate } = s.makeEvent(), b = await s.buy(event.slug);
    await s.fiber.cancel(b.o.hash);
    expect((await s.app.scan(gate.key, b.code())).result).toBe("invalid");
  });
  it("a switched-off gate link stops working", async () => {
    const s = setup(), { event, gate } = s.makeEvent(), b = await s.buy(event.slug);
    s.app.revokeGateKey(event.id, gate.id);
    expect(await refused(s.app.scan(gate.key, b.code()))).toBe("forbidden");
  });
});

describe("changes that land in the middle of a scan", () => {
  it("switching off the gate link stops a scan already in progress", async () => {
    const s = setup(), { event, gate } = s.makeEvent(), b = await s.buy(event.slug);
    const scanning = refused(s.app.scan(gate.key, b.code()));
    s.app.revokeGateKey(event.id, gate.id);
    expect(await scanning).toBe("forbidden");
    expect(s.app.ticket(b.ticket.id).ticket.status).toBe("valid");
    expect(s.fiber.earned).toBe(0);
  });
  it("cancelling the event stops a scan already in progress", async () => {
    const s = setup(), { event, gate } = s.makeEvent(), b = await s.buy(event.slug);
    const scanning = s.app.scan(gate.key, b.code());
    await s.app.cancelEvent(event.id);
    expect((await scanning).result).toBe("invalid");
    await s.app.tick();
    expect(s.fiber.inv.get(b.o.hash)!.status).toBe("Cancelled");
  });
});

describe("a payment that lands while the event is being cancelled", () => {
  it("gives no ticket and returns the money", async () => {
    const s = setup(), { event } = s.makeEvent(), o = await s.order(event.slug, s.guest());
    s.fiber.inv.get(o.hash)!.status = "Received";
    const watching = s.app.advance(o.id); // has read the order, now waiting for the node
    const cancelling = s.app.cancelEvent(event.id);
    await Promise.all([watching, cancelling]);
    await s.app.tick();
    expect(s.db.prepare("select count(*) as n from tickets").get()).toMatchObject({ n: 0 });
    expect(s.app.order(o.id).status).toBe("released");
    expect(s.fiber.inv.get(o.hash)!.status).toBe("Cancelled");
  });
});

describe("when things go wrong", () => {
  it("lost answer while making the invoice: finds it again, makes only one", async () => {
    const s = setup(), { event } = s.makeEvent();
    s.fiber.loseAnswer.add("new");
    const o = await s.order(event.slug, s.guest());
    expect(o.status).toBe("creating");
    s.fiber.loseAnswer.clear();
    await s.app.tick();
    expect(s.app.order(o.id).status).toBe("waiting");
    expect(s.fiber.calls.filter((c) => c === "new")).toHaveLength(1);
  });
  it("node offline at the gate: guest gets in, money is collected later", async () => {
    const s = setup(), { event, gate } = s.makeEvent(), b = await s.buy(event.slug);
    s.fiber.offline = true;
    expect(await s.app.scan(gate.key, b.code())).toMatchObject({ result: "ok", payment: "collecting" });
    s.fiber.offline = false;
    await s.app.tick();
    expect(s.app.order(b.o.id).status).toBe("paid");
  });
  it("lost answer while collecting: ends up paid, exactly once", async () => {
    const s = setup(), { event, gate } = s.makeEvent(), b = await s.buy(event.slug);
    s.fiber.loseAnswer.add("settle");
    await s.app.scan(gate.key, b.code());
    s.fiber.loseAnswer.clear();
    await s.app.tick();
    expect(s.app.order(b.o.id).status).toBe("paid");
    expect(s.fiber.earned).toBe(5 * CKB);
  });
  it("server crash right after the scan: a fresh server collects from the saved record", async () => {
    const s = setup(), { event, gate } = s.makeEvent(), b = await s.buy(event.slug);
    s.fiber.offline = true;
    await s.app.scan(gate.key, b.code());
    s.fiber.offline = false;
    const restarted = new Kofa(s.db, s.fiber, s.clock.now);
    await restarted.tick();
    expect(restarted.order(b.o.id).status).toBe("paid");
  });
  it("money that is already gone is flagged, not hidden", async () => {
    const s = setup(), { event, gate } = s.makeEvent(), b = await s.buy(event.slug);
    s.fiber.offline = true;
    await s.app.scan(gate.key, b.code());
    s.fiber.offline = false;
    s.fiber.inv.get(b.o.hash)!.status = "Cancelled";
    await s.app.tick();
    expect(s.app.summary(event).lost).toBe(1);
  });
});

describe("nothing waits forever", () => {
  it("gives up on an unpaid order even if the node never says it expired", async () => {
    const s = setup(), { event } = s.makeEvent(), o = await s.order(event.slug, s.guest());
    s.fiber.inv.get(o.hash)!.expires = Infinity;
    s.clock.add(12 * 60_000);
    await s.app.tick();
    expect(s.app.order(o.id).status).toBe("released");
  });
  it("gives up on an invoice the node has forgotten, or never confirmed", async () => {
    const s = setup(), { event } = s.makeEvent(), a = await s.order(event.slug, s.guest());
    s.fiber.inv.delete(a.hash);
    s.fiber.loseAnswer.add("new");
    const b = await s.order(event.slug, s.guest());
    s.fiber.loseAnswer.clear();
    s.clock.add(12 * 60_000);
    await s.app.tick();
    expect(s.app.order(a.id).status).toBe("expired");
    expect(s.fiber.inv.get(b.hash)!.status).toBe("Cancelled");
    expect(s.app.seatsTaken(event.id)).toBe(0);
  });
  it("stops trying to collect once the lock must have ended, though the node still says Received", async () => {
    const s = setup(), { event, gate } = s.makeEvent(), b = await s.buy(event.slug);
    s.fiber.offline = true;
    await s.app.scan(gate.key, b.code());
    s.clock.add(15 * 86_400_000);
    s.fiber.offline = false;
    await s.app.tick();
    expect(s.app.summary(event).lost).toBe(1);
  });
  it("still collects after the time we asked for, because real locks usually last longer", async () => {
    const s = setup(), { event, gate } = s.makeEvent(), b = await s.buy(event.slug);
    s.fiber.offline = true;
    await s.app.scan(gate.key, b.code());
    s.clock.add(b.o.lock_ms + 86_400_000);
    s.fiber.offline = false;
    await s.app.tick();
    expect(s.app.order(b.o.id).status).toBe("paid");
  });
  it("a seat stays taken until its cancel is confirmed", async () => {
    const s = setup(), { event } = s.makeEvent(), o = await s.order(event.slug, s.guest());
    s.clock.add(11 * 60_000);
    s.fiber.cancel = async () => { throw new Error("no answer"); };
    await s.app.tick();
    expect(s.app.order(o.id).status).toBe("releasing");
    expect(s.app.seatsTaken(event.id)).toBe(1);
  });
  it("collects once even when asked many times while the node is still working", async () => {
    const s = setup(), { event, gate } = s.makeEvent(), b = await s.buy(event.slug);
    s.fiber.slowSettle = true;
    await Promise.all([s.app.scan(gate.key, b.code()), s.app.tick(), s.app.tick()]);
    await Promise.all([s.app.advance(b.o.id), s.app.advance(b.o.id), s.app.tick()]);
    await s.app.tick();
    await s.app.tick();
    expect(s.app.order(b.o.id).status).toBe("paid");
    expect(s.fiber.earned).toBe(5 * CKB);
  });
});

describe("telling the organizer when money is stuck", () => {
  it("reports a refund the node keeps refusing, and clears it once it goes through", async () => {
    const s = setup(), { event } = s.makeEvent(), b = await s.buy(event.slug), cancel = s.fiber.cancel;
    s.fiber.cancel = async () => { throw new Error("node says no"); };
    await s.app.cancelEvent(event.id);
    expect(s.app.summary(event).alerts).toEqual([]); // a short delay is normal
    s.clock.add(4 * 60_000);
    await s.app.tick();
    expect(s.app.summary(event).alerts).toEqual([]);
    s.clock.add(2 * 60_000);
    await s.app.tick();
    const o = s.app.order(b.o.id);
    expect(s.app.summary(event).alerts).toEqual([{ kind: "refund_stuck", count: 1, amount: 5 * CKB, since: o.updated_at, endsBy: o.pay_by + 14 * 86_400_000 }]);
    s.fiber.cancel = cancel;
    await s.app.tick();
    expect(s.app.summary(event).alerts).toEqual([]);
  });
  it("reports money it can't collect yet, and money that is lost, only to that event's organizer", async () => {
    const s = setup(), { event, gate } = s.makeEvent(), other = s.makeEvent(), b = await s.buy(event.slug);
    s.fiber.offline = true;
    await s.app.scan(gate.key, b.code());
    s.clock.add(6 * 60_000);
    await s.app.tick();
    expect(s.app.summary(event).alerts.map((a) => a.kind)).toEqual(["collect_stuck"]);
    expect(s.app.summary(other.event).alerts).toEqual([]);
    s.clock.add(15 * 86_400_000);
    s.fiber.offline = false;
    await s.app.tick();
    expect(s.app.summary(event).alerts.map((a) => a.kind)).toEqual(["payment_lost"]);
  });
});

describe("keeping events apart", () => {
  it("one ticket key used for two events at once gets only one order", async () => {
    const s = setup(), a = s.makeEvent(), b = s.makeEvent(), g = s.guest();
    const both = await Promise.allSettled([s.order(a.event.slug, g), s.order(b.event.slug, g)]);
    expect(both.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect((both.find((r) => r.status === "rejected") as PromiseRejectedResult).reason.code).toBe("key_reused");
  });
  it("one organizer can't switch off another's gate", async () => {
    const s = setup(), mine = s.makeEvent(), theirs = s.makeEvent();
    s.app.revokeGateKey(mine.event.id, theirs.gate.id);
    expect(s.app.asGate(theirs.gate.key).event.id).toBe(theirs.event.id);
  });
  it("tells the gate when a pay-now refund is still owed", async () => {
    const s = setup(), { event, gate } = s.makeEvent({ mode: "now" }), b = await s.buy(event.slug);
    await s.app.cancelEvent(event.id);
    expect((await s.app.scan(gate.key, b.code())).message).toMatch(/still owes/);
  });
});

describe("giving money back", () => {
  it("cancelling returns every unused lock but not scanned ones", async () => {
    const s = setup(), { event, gate } = s.makeEvent(), a = await s.buy(event.slug), b = await s.buy(event.slug), c = await s.order(event.slug, s.guest());
    await s.app.scan(gate.key, a.code());
    await s.app.cancelEvent(event.id);
    expect([a.o, b.o, c].map((o) => s.fiber.inv.get(o.hash)!.status)).toEqual(["Paid", "Cancelled", "Cancelled"]);
    expect((await s.app.scan(gate.key, b.code())).message).toMatch(/cancelled and the payment was released/);
    expect(await refused(s.order(event.slug, s.guest()))).toBe("closed");
  });
  it("keeps trying if the node is offline during a cancel", async () => {
    const s = setup(), { event } = s.makeEvent(), b = await s.buy(event.slug);
    s.fiber.offline = true;
    await s.app.cancelEvent(event.id);
    expect(s.app.order(b.o.id).status).toBe("releasing");
    s.fiber.offline = false;
    await s.app.tick();
    expect(s.app.order(b.o.id).status).toBe("released");
  });
  it("no-shows get their money back after the event", async () => {
    const s = setup(), { event } = s.makeEvent(), b = await s.buy(event.slug);
    s.clock.add(5 * 3_600_000);
    await s.app.tick();
    expect(s.app.order(b.o.id).status).toBe("ticketed");
    s.clock.add(2 * 3_600_000);
    await s.app.tick();
    expect(s.fiber.inv.get(b.o.hash)!.status).toBe("Cancelled");
  });
  it("pay-now guests are marked as owed a refund", async () => {
    const s = setup(), { event } = s.makeEvent({ mode: "now" });
    await s.buy(event.slug);
    await s.app.cancelEvent(event.id);
    expect(s.app.summary(event).refundsOwed).toBe(1);
  });
});

describe("rules that must hold whatever happens", () => {
  it("survives 40 random nights", { timeout: 30_000 }, async () => {
    for (let seed = 1; seed <= 40; seed++) {
      let x = seed;
      const rnd = (n: number) => ((x = (x * 48271) % 2147483647), x % n);
      const s = setup(), { event, gate } = s.makeEvent({ capacity: 4 });
      s.fiber.slowSettle = seed % 2 === 0;
      const guests: { g: ReturnType<typeof s.guest>; id: string; hash: string }[] = [];
      let letIn = 0;
      for (let i = 0; i < 60; i++) {
        s.fiber.offline = rnd(8) === 0;
        for (const c of ["new", "settle", "cancel", "get"]) {
          if (rnd(10) === 0) s.fiber.loseAnswer.add(c);
          else s.fiber.loseAnswer.delete(c);
        }
        const pick = guests[rnd(Math.max(1, guests.length))];
        const what = rnd(7);
        const background = rnd(2) ? s.app.tick() : null; // the watcher runs while other things happen
        if (what < 2) { const g = s.guest(); await s.order(event.slug, g).then((o) => guests.push({ g, id: o.id, hash: o.hash }), () => {}); }
        else if (what === 2 && pick) s.fiber.pay(pick.hash);
        else if (what === 3 && pick) { const t = s.app.ticketForOrder(pick.id); if (t && (await s.app.scan(gate.key, gateCode(t.id, pick.g.signKey, pick.g.secret, s.clock.now()))).result === "ok") letIn++; }
        else if (what === 4) s.clock.add(rnd(6) * 60_000);
        else await s.app.tick();
        await background;
        if (i === 50 && seed % 3 === 0) await s.app.cancelEvent(event.id);
        expect(s.app.seatsTaken(event.id)).toBeLessThanOrEqual(4);
        expect(s.fiber.earned).toBeLessThanOrEqual(letIn * 5 * CKB); // never paid for someone not let in
      }
      s.fiber.offline = false;
      s.fiber.loseAnswer.clear();
      s.clock.add(8 * 3_600_000);
      for (let i = 0; i < 6; i++) await s.app.tick();
      expect(s.fiber.earned).toBe(letIn * 5 * CKB); // everyone let in is paid for
      expect([...s.fiber.inv.values()].filter((i) => i.status === "Received")).toHaveLength(0); // nobody's money stays stuck
      const left = s.db.prepare("select distinct status from orders").all().map((r) => r.status as string);
      expect(left.filter((x) => !["paid", "released", "expired"].includes(x))).toEqual([]);
    }
  });
});

describe("the public record", () => {
  it("shows where each event's money went, and adds up", async () => {
    const s = setup(), { event, gate } = s.makeEvent({ capacity: 5 });
    const a = await s.buy(event.slug), b = await s.buy(event.slug);
    await s.buy(event.slug);
    await s.app.scan(gate.key, a.code());
    await s.app.giveBack(b.ticket.id, returnCode(b.ticket.id, b.g.signKey, s.clock.now()));
    await s.app.tick();
    const r = s.app.record();
    const sums = { sold: 3, letIn: 1, locked: 5 * CKB, pending: 0, paid: 5 * CKB, returned: 5 * CKB, lost: 0, refundsOwed: 0 };
    // Exactly these fields: nothing about any one guest may slip into the public record.
    expect(r.events).toEqual([{ ...sums, slug: event.slug, title: "Test Night", asset: "CKB", mode: "door", status: "live", startsAt: event.starts_at }]);
    expect(r.totals).toEqual(sums);
  });
  it("never counts money from orders that got no ticket", async () => {
    const s = setup(), { event } = s.makeEvent();
    await s.order(event.slug, s.guest()); // an unpaid order is not a sale
    const none = { sold: 0, letIn: 0, locked: 0, pending: 0, paid: 0, returned: 0, lost: 0, refundsOwed: 0 };
    expect(s.app.record()).toEqual({ events: [], totals: none, totalsByAsset: { CKB: none, RUSD: none } });
  });
  it("still counts money that is on its way, or gone", async () => {
    const s = setup(), { event, gate } = s.makeEvent(), a = await s.buy(event.slug), b = await s.buy(event.slug);
    s.fiber.offline = true;
    await s.app.scan(gate.key, a.code());
    await s.app.giveBack(b.ticket.id, returnCode(b.ticket.id, b.g.signKey, s.clock.now()));
    expect(s.app.record().totals).toMatchObject({ pending: 10 * CKB, locked: 0, paid: 0, returned: 0 });
    s.fiber.offline = false;
    s.fiber.inv.get(a.o.hash)!.status = "Cancelled";
    await s.app.tick();
    expect(s.app.record().totals).toMatchObject({ pending: 0, lost: 5 * CKB, returned: 5 * CKB });
  });
  it("says when a pay-now organizer still owes refunds", async () => {
    const s = setup(), { event } = s.makeEvent({ mode: "now" });
    await s.buy(event.slug);
    await s.app.tick();
    await s.app.cancelEvent(event.id);
    expect(s.app.record().totals).toMatchObject({ paid: 5 * CKB, refundsOwed: 5 * CKB });
  });
  it("is still served when the test wallet's node is down, and says why in the log", async () => {
    const s = setup(), lines: string[] = [], spy = vi.spyOn(console, "error").mockImplementation((x) => void lines.push(String(x)));
    const demo = { node: { channelTxs: () => Promise.reject(new Error("node is down")) } } as never;
    process.env.LOG = "on";
    try {
      const r = await buildApi(s.app, { demo }).request("/api/record");
      expect(r.status).toBe(200);
      expect(await r.json()).toMatchObject({ channels: [], events: [] });
      expect(lines.join()).toContain("node is down");
    } finally {
      process.env.LOG = "off";
      spy.mockRestore();
    }
  });
  it("asks the node for its channels once, however many people are looking", async () => {
    const s = setup(), channelTxs = vi.fn(async () => ["0xaa"]), api = buildApi(s.app, { demo: { node: { channelTxs } } as never });
    const look = async () => ((await (await api.request("/api/record")).json()) as { channels: string[] }).channels;
    expect(await Promise.all([look(), look(), look()])).toEqual([["0xaa"], ["0xaa"], ["0xaa"]]);
    expect(channelTxs).toHaveBeenCalledTimes(1);
    // The node goes down: the last answer stays up, and the node isn't asked again on every visit.
    channelTxs.mockRejectedValue(new Error("down"));
    s.clock.add(61_000);
    expect([await look(), await look()]).toEqual([["0xaa"], ["0xaa"]]);
    expect(channelTxs).toHaveBeenCalledTimes(2);
    s.clock.add(21_000);
    await look();
    expect(channelTxs).toHaveBeenCalledTimes(3);
  });
  it("counts tries per visitor behind the website's proxy, and believes only the real one", async () => {
    const proxyKey = "k".repeat(40), api = buildApi(setup().app, { trustProxy: true, proxyKey });
    const tries = async (n: number, headers: (i: number) => Record<string, string>) => {
      let last = 0;
      for (let i = 0; i < n; i++) last = (await api.request("/api/events", { method: "POST", body: "{}", headers: headers(i) })).status;
      return last;
    };
    const via = (ip: string) => () => ({ "x-kofa-proxy": proxyKey, "x-real-ip": "9.9.9.9", "x-forwarded-for": `${ip}, 10.0.0.${Math.random()}` });
    expect(await tries(11, via("1.1.1.1"))).toBe(429);
    expect(await tries(1, via("2.2.2.2"))).toBe(400); // another visitor isn't blocked by the first
    // Straight to the backend with made-up addresses and no key, or a wrong one: still one visitor.
    expect(await tries(11, (i) => ({ "x-real-ip": "8.8.8.8", "x-vercel-forwarded-for": `3.3.3.${i}`, "x-forwarded-for": `3.3.3.${i}, 10.0.0.${i}` }))).toBe(429);
    expect(await tries(11, (i) => ({ "x-kofa-proxy": "wrong", "x-real-ip": "7.7.7.7", "x-vercel-forwarded-for": `4.4.4.${i}`, "x-forwarded-for": `4.4.4.${i}, 10.0.0.${i}` }))).toBe(429);
  });
  it("adds up the whole record at most once every 5 seconds", async () => {
    const s = setup(), count = vi.spyOn(s.app, "record"), api = buildApi(s.app);
    for (let i = 0; i < 5; i++) await api.request("/api/record");
    expect(count).toHaveBeenCalledTimes(1);
    s.clock.add(6000);
    await api.request("/api/record");
    expect(count).toHaveBeenCalledTimes(2);
  });
  it("totals cover every event, not only the ones shown", async () => {
    const s = setup();
    for (let i = 0; i < 4; i++) await s.buy(s.makeEvent().event.slug);
    const r = s.app.record(2);
    expect(r.events).toHaveLength(2);
    expect(r.totals.sold).toBe(4);
  });
});

describe("events for people with the link only", () => {
  it("stay off the home page and the public record, but still sell", async () => {
    const s = setup(), { event } = s.makeEvent({ listed: false });
    const open = s.makeEvent();
    await s.buy(event.slug);
    expect(s.app.events().map((e) => e.slug)).toEqual([open.event.slug]);
    expect(s.app.record().events).toEqual([]);
    expect(s.app.record().totals.sold).toBe(0);
    expect(s.app.event(event.slug).title).toBe("Test Night");
  });
  it("get an address that can't be guessed", () => {
    const s = setup();
    expect(s.makeEvent({ listed: false }).event.slug).toMatch(/-[0-9a-f]{24}$/);
    expect(s.makeEvent().event.slug).toMatch(/-[0-9a-f]{6}$/);
  });
  it("the organizer can switch it either way, and nobody else can", async () => {
    const s = setup(), { event, adminKey, gate } = s.makeEvent(), api = buildApi(s.app);
    const set = (key: string, listed: unknown) => api.request(`/api/events/${event.slug}/listed`, { method: "POST", headers: { "content-type": "application/json", "x-admin-key": key }, body: JSON.stringify({ listed }) });
    expect((await set(gate.key, false)).status).toBe(403);
    expect(s.app.events()).toHaveLength(1);
    expect((await set(adminKey, "no")).status).toBe(400);
    expect((await set(adminKey, false)).status).toBe(200);
    expect(s.app.events()).toHaveLength(0);
    await set(adminKey, true);
    expect(s.app.events()).toHaveLength(1);
  });
  it("whoever runs the site can take an event off the home page, and the organizer can't put it back", () => {
    const s = setup(), { event } = s.makeEvent();
    s.app.hide(event.slug);
    s.app.setListed(event.id, true);
    expect(s.app.events()).toHaveLength(0);
    expect(s.app.record().events).toEqual([]);
  });
  it("a database made before this existed keeps its events, all public", () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "kofa-db-")), "old.db");
    const old = new DatabaseSync(file);
    old.exec(`create table events (id text primary key, slug text unique not null, title text not null, description text not null, venue text not null, organizer text not null,
      starts_at integer not null, ends_at integer not null, price integer not null check (price > 0), capacity integer not null, per_device integer not null,
      mode text not null, status text not null, admin_hash text not null, created_at integer not null) strict;
      insert into events values ('evt_1','old-night','Old Night','','Hall','Me',1,9999999999999,1,1,1,'door','live','x',1);`);
    old.close();
    for (let i = 0; i < 2; i++) { // opening twice must not add the column twice
      const db = openDb(file);
      expect(new Kofa(db, setup().fiber).events().map((e) => [e.slug, e.listed])).toEqual([["old-night", 1]]);
      db.close();
    }
  });
});

describe("what the logs may say", () => {
  it("never the payment secret, the signing key, a private link or a gate code", async () => {
    const lines: string[] = [], keep = (...a: unknown[]) => void lines.push(a.map(String).join(" "));
    const spies = [vi.spyOn(console, "log").mockImplementation(keep), vi.spyOn(console, "error").mockImplementation(keep)];
    process.env.LOG = "on";
    try {
      const s = setup(), hidden: string[] = [];
      for (const mode of ["door", "now"] as const) {
        const { event, adminKey, gate } = s.makeEvent({ mode }), b = await s.buy(event.slug), kept = await s.buy(event.slug), api = buildApi(s.app);
        const code = b.code();
        for (const k of [b.g, kept.g]) hidden.push(toHex(k.secret), toB64(k.secret), toHex(k.signKey), toB64(k.signKey));
        for (const o of [b.o, kept.o]) if (o.secret) hidden.push(o.secret.slice(2));
        hidden.push(adminKey, gate.key, code);
        await s.app.scan(gate.key, code + "x");
        s.fiber.loseAnswer.add("settle"); // the node fails while it is being handed the secret
        await api.request("/api/gate/scan", { method: "POST", headers: { "content-type": "application/json", "x-gate-key": gate.key }, body: JSON.stringify({ code }) });
        s.fiber.loseAnswer.clear();
        s.fiber.offline = true;
        await s.app.tick();
        await api.request(`/api/events/${event.slug}/admin`, { headers: { "x-admin-key": adminKey } });
        s.fiber.offline = false;
        await s.app.cancelEvent(event.id);
        await s.app.tick();
      }
      const all = lines.join("\n");
      expect(all).toContain("order_step"); // the failures really were logged
      expect(hidden.length).toBeGreaterThan(20);
      for (const h of hidden) expect(all).not.toContain(h);
    } finally {
      process.env.LOG = "off";
      for (const x of spies) x.mockRestore();
    }
  });
});

describe("web API", () => {
  const call = (s: ReturnType<typeof setup>) => {
    const api = buildApi(s.app);
    return async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
      const r = await api.request(`/api${path}`, { method, headers: { "content-type": "application/json", ...headers }, body: body ? JSON.stringify(body) : undefined });
      return { status: r.status, body: (await r.json()) as Record<string, any> };
    };
  };
  it("a gate key can't open the dashboard or cancel the event, and no key opens nothing", async () => {
    const s = setup(), { event, adminKey, gate } = s.makeEvent(), api = call(s);
    expect((await api("GET", `/events/${event.slug}/admin`, undefined, { "x-admin-key": gate.key })).status).toBe(403);
    expect((await api("POST", `/events/${event.slug}/cancel`, {}, { "x-admin-key": gate.key })).status).toBe(403);
    expect((await api("GET", `/events/${event.slug}/admin`)).status).toBe(403);
    expect((await api("GET", `/events/${event.slug}/admin`, undefined, { "x-admin-key": adminKey })).status).toBe(200);
    expect((await api("POST", "/gate/scan", { code: "x" }, { "x-gate-key": adminKey })).status).toBe(403);
  });
  it("never sends out secrets, gate codes or key fingerprints", async () => {
    const s = setup(), { event, adminKey, gate } = s.makeEvent({ mode: "now" }), api = call(s), b = await s.buy(event.slug);
    await s.app.scan(gate.key, b.code());
    expect(s.app.order(b.o.id).secret).toBeNull(); // forgotten once the money is in
    const secret = b.o.secret!.slice(2);
    const all = JSON.stringify(await Promise.all([api("GET", `/events/${event.slug}`), api("GET", `/orders/${b.o.id}`), api("GET", `/tickets/${b.ticket.id}`), api("GET", `/events/${event.slug}/admin`, undefined, { "x-admin-key": adminKey })]));
    for (const hidden of [secret, event.admin_hash, b.g.pubkey, "key_hash", "KF1."]) expect(all).not.toContain(hidden);
  });
  it("gives plain messages for bad input", async () => {
    const s = setup(), api = call(s);
    expect((await api("POST", "/events", { title: "x" })).status).toBe(400);
    expect((await api("GET", "/events/nope")).body.message).toMatch(/couldn't find/);
  });
});

describe("ticket codes", () => {
  it("same seed gives the same ticket; codes parse back", () => {
    const seed = crypto.randomBytes(32), k = ticketKeys(seed);
    expect(ticketKeys(seed).pubkey).toBe(k.pubkey);
    const c = gateCode("tkt_abcdefghijkl", k.signKey, k.secret, 1e12);
    expect(parseGateCode(c)?.ticketId).toBe("tkt_abcdefghijkl");
    expect(c.length).toBeLessThan(200);
  });
});

describe("retrying when an answer was lost", () => {
  it("the gate asks again with the same attempt and hears 'let in', not 'already used'", async () => {
    const s = setup(), { event, gate } = s.makeEvent(), b = await s.buy(event.slug);
    const code = b.code();
    expect((await s.app.scan(gate.key, code, "attempt-aaaaaaaaaaaaaaaa")).result).toBe("ok");
    const again = await s.app.scan(gate.key, code, "attempt-aaaaaaaaaaaaaaaa");
    expect(again).toMatchObject({ result: "ok", replay: true });
    expect(s.fiber.earned).toBe(5 * CKB); // paid once
    expect((await s.app.scan(gate.key, code, "attempt-bbbbbbbbbbbbbbbb")).result).toBe("used");
    expect((await s.app.scan(gate.key, code)).result).toBe("used");
  });
  it("another gate, or the same attempt much later, can't use that attempt to get a second person in", async () => {
    const s = setup(), { event, gate, adminKey } = s.makeEvent(), b = await s.buy(event.slug);
    const other = s.app.asAdmin(event.slug, adminKey) && s.app.addGateKey(event.id, "Back door");
    await s.app.scan(gate.key, b.code(), "attempt-aaaaaaaaaaaaaaaa");
    expect((await s.app.scan(other.key, b.code(), "attempt-aaaaaaaaaaaaaaaa")).result).toBe("used");
    s.clock.add(3 * 60_000);
    expect((await s.app.scan(gate.key, b.code(), "attempt-aaaaaaaaaaaaaaaa")).result).not.toBe("ok");
  });
  it("making an event twice with the same key gives one event", () => {
    const s = setup(), key = "k1_" + "abcdefghijklmnopqrstuvwxyz0123456789";
    const base = { title: "Again", description: "", venue: "Hall", organizer: "Me", startsAt: s.clock.now() + 3_600_000, endsAt: s.clock.now() + 7_200_000, price: CKB, capacity: 5, perDevice: 1, mode: "door" as const };
    const a = s.app.createEvent({ ...base, adminKey: key }), b = s.app.createEvent({ ...base, adminKey: key });
    expect(b.event.id).toBe(a.event.id);
    expect(b.adminKey).toBe(key);
    expect(s.app.events().filter((e) => e.title === "Again")).toHaveLength(1);
    expect(() => s.app.createEvent({ ...base, adminKey: "short" })).toThrow();
  });
  it("making a gate link twice with the same key gives one link, and never another event's", () => {
    const s = setup(), one = s.makeEvent(), two = s.makeEvent(), key = "g1_" + "abcdefghijklmnopqrstuvwxyz0123456789";
    const a = s.app.addGateKey(one.event.id, "Main", key), b = s.app.addGateKey(one.event.id, "Main", key);
    expect(b.id).toBe(a.id);
    expect(s.app.summary(one.event).gates).toHaveLength(2); // the one from setup, and this one
    expect(() => s.app.addGateKey(two.event.id, "Main", key)).toThrow();
    s.app.revokeGateKey(one.event.id, a.id);
    expect(() => s.app.addGateKey(one.event.id, "Main", key)).toThrow();
  });
});

describe("checking a moved ticket", () => {
  it("the public ticket check matches only the right seed", async () => {
    const s = setup(), { event } = s.makeEvent(), b = await s.buy(event.slug);
    const api = buildApi(s.app);
    const t = (await (await api.request(`/api/tickets/${b.ticket.id}`)).json()) as { check: string };
    const { ticketCheck } = await import("../shared/ticket.ts");
    expect(t.check).toBe(ticketCheck(b.g.pubkey));
    expect(t.check).not.toBe(ticketCheck(s.guest().pubkey));
    expect(JSON.stringify(t)).not.toContain(b.g.pubkey);
  });
});

describe("retries can't be stretched", () => {
  it("an attempt id only ever answers for the ticket it was made for", async () => {
    const s = setup(), { event, gate } = s.makeEvent(), a = await s.buy(event.slug), b = await s.buy(event.slug);
    expect((await s.app.scan(gate.key, b.code())).result).toBe("ok"); // b is now used
    expect((await s.app.scan(gate.key, a.code(), "attempt-xxxxxxxxxxxxxxxx")).result).toBe("ok");
    expect((await s.app.scan(gate.key, b.code(), "attempt-xxxxxxxxxxxxxxxx")).result).toBe("used");
  });
  it("refuses weak keys from a browser, for events and gate links", () => {
    const s = setup(), { event } = s.makeEvent();
    const base = { title: "Weak", description: "", venue: "Hall", organizer: "Me", startsAt: s.clock.now() + 3_600_000, endsAt: s.clock.now() + 7_200_000, price: CKB, capacity: 5, perDevice: 1, mode: "door" as const };
    for (const k of ["short", "a".repeat(40), "abab".repeat(10)]) {
      expect(refusedSync(() => s.app.createEvent({ ...base, adminKey: k }))).toBe("weak_key");
      expect(refusedSync(() => s.app.addGateKey(event.id, "Main", k))).toBe("weak_key");
    }
  });
  it("sending the form again after the event has started still finds the event", () => {
    const s = setup(), key = "Zq8_" + "x".repeat(4) + "abcdefghijklmnopqrstuvwxyz0123456789";
    const base = { title: "Soon", description: "", venue: "Hall", organizer: "Me", startsAt: s.clock.now() + 60_000, endsAt: s.clock.now() + 120_000, price: CKB, capacity: 5, perDevice: 1, mode: "door" as const };
    const a = s.app.createEvent({ ...base, adminKey: key });
    s.clock.add(5 * 60_000);
    expect(s.app.createEvent({ ...base, adminKey: key }).event.id).toBe(a.event.id);
  });
  it("forgets old retry records", async () => {
    const s = setup(), { event, gate } = s.makeEvent(), b = await s.buy(event.slug);
    await s.app.scan(gate.key, b.code(), "attempt-oooooooooooooooo");
    s.clock.add(10 * 60_000);
    await s.app.tick();
    expect((s.db.prepare("select count(*) n from scan_attempts").get() as { n: number }).n).toBe(0);
  });
});

describe("handing a ticket back", () => {
  it("returns the money, frees the seat and kills the ticket", async () => {
    const s = setup(), { event, gate } = s.makeEvent({ capacity: 1 }), b = await s.buy(event.slug);
    await s.app.giveBack(b.ticket.id, returnCode(b.ticket.id, b.g.signKey, s.clock.now()));
    expect(s.fiber.inv.get(b.o.hash)!.status).toBe("Cancelled");
    expect(s.app.order(b.o.id).status).toBe("released");
    expect((await s.app.scan(gate.key, b.code())).result).toBe("invalid");
    expect(await refused(s.order(event.slug, s.guest()))).toBe("allowed");
    expect(s.app.summary(event).returned).toBe(1);
    expect(s.fiber.earned).toBe(0);
  });
  it("can be asked twice, and a second ask changes nothing", async () => {
    const s = setup(), { event } = s.makeEvent(), b = await s.buy(event.slug), code = returnCode(b.ticket.id, b.g.signKey, s.clock.now());
    await s.app.giveBack(b.ticket.id, code);
    expect(await refused(s.app.giveBack(b.ticket.id, code))).toBe("allowed");
    expect(s.app.summary(event).returned).toBe(1);
  });
  it("only the phone holding the ticket can do it, and only with a fresh request", async () => {
    const s = setup(), { event } = s.makeEvent(), b = await s.buy(event.slug), other = await s.buy(event.slug);
    expect(await refused(s.app.giveBack(b.ticket.id, returnCode(b.ticket.id, s.guest().signKey, s.clock.now())))).toBe("forbidden");
    expect(await refused(s.app.giveBack(b.ticket.id, returnCode(other.ticket.id, b.g.signKey, s.clock.now())))).toBe("forbidden");
    const old = returnCode(b.ticket.id, b.g.signKey, s.clock.now());
    s.clock.add(90_000);
    expect(await refused(s.app.giveBack(b.ticket.id, old))).toBe("stale");
    expect(s.app.ticket(b.ticket.id).ticket.status).toBe("valid");
  });
  it("gate staff can't hand back a ticket using the QR they scanned", async () => {
    const s = setup(), { event } = s.makeEvent(), b = await s.buy(event.slug), c = parseGateCode(b.code())!;
    expect(await refused(s.app.giveBack(b.ticket.id, { window: c.window, sig: c.sig }))).toBe("forbidden");
  });
  it("not after being let in", async () => {
    const s = setup(), { event, gate } = s.makeEvent(), b = await s.buy(event.slug);
    await s.app.scan(gate.key, b.code());
    expect(await refused(s.app.giveBack(b.ticket.id, returnCode(b.ticket.id, b.g.signKey, s.clock.now())))).toBe("not_returnable");
    expect(s.fiber.earned).toBe(5 * CKB);
  });
  it("scanned and handed back at the same moment: one wins, and the money follows it", async () => {
    for (const scanFirst of [true, false]) {
      const s = setup(), { event, gate } = s.makeEvent(), b = await s.buy(event.slug);
      const scan = () => s.app.scan(gate.key, b.code()).then((r) => r.result), back = () => refused(s.app.giveBack(b.ticket.id, returnCode(b.ticket.id, b.g.signKey, s.clock.now())));
      const both = scanFirst ? [scan(), back()] : [back(), scan()];
      const r = await Promise.all(both);
      await s.app.tick();
      const letIn = r.includes("ok");
      expect(letIn).not.toBe(r.includes("allowed"));
      expect(s.fiber.earned).toBe(letIn ? 5 * CKB : 0);
      expect(s.app.order(b.o.id).status).toBe(letIn ? "paid" : "released");
    }
  });
  it("not for pay now: the organizer already has the money", async () => {
    const s = setup(), { event } = s.makeEvent({ mode: "now" }), b = await s.buy(event.slug);
    expect(await refused(s.app.giveBack(b.ticket.id, returnCode(b.ticket.id, b.g.signKey, s.clock.now())))).toBe("not_returnable");
  });
  it("if the node is offline, the money still goes back when it returns", async () => {
    const s = setup(), { event, gate } = s.makeEvent(), b = await s.buy(event.slug);
    s.fiber.offline = true;
    await s.app.giveBack(b.ticket.id, returnCode(b.ticket.id, b.g.signKey, s.clock.now()));
    expect((await s.app.scan(gate.key, b.code())).result).toBe("invalid");
    expect(s.app.order(b.o.id).status).toBe("releasing");
    expect(s.app.seatsTaken(event.id)).toBe(1); // not resold until the cancel is confirmed
    s.fiber.offline = false;
    await s.app.tick();
    expect(s.app.order(b.o.id).status).toBe("released");
    expect(s.app.seatsTaken(event.id)).toBe(0);
  });
  it("works over the web API and shows on the ticket", async () => {
    const s = setup(), { event } = s.makeEvent(), b = await s.buy(event.slug), api = buildApi(s.app);
    const post = (body: unknown) => api.request(`/api/tickets/${b.ticket.id}/return`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    expect((await post({ window: 1 })).status).toBe(400);
    expect((await post(returnCode(b.ticket.id, b.g.signKey, s.clock.now()))).status).toBe(200);
    expect(await (await api.request(`/api/tickets/${b.ticket.id}`)).json()).toMatchObject({ status: "given_back", payment: "released" });
  });
});
const refusedSync = (fn: () => unknown) => { try { fn(); return "allowed"; } catch (e) { return (e as { code?: string }).code; } };
