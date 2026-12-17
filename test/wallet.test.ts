import { describe, expect, it } from "vitest";
import { parseGateCode, ticketCheck, verifyGateCode } from "../shared/ticket.ts";
import { liveCode, newKey, orderKeys, outcome, Wallet } from "../web/src/wallet.ts";

const shop = () => {
  const m = new Map<string, string>();
  return { m, store: { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) } };
};
const ev = { slug: "a", title: "A", mode: "door" as const };

describe("tickets on the phone", () => {
  it("saves the seed before any order exists, and survives a closed tab", () => {
    const { store } = shop(), h = new Wallet(store).start(ev);
    expect(new Wallet(store).all()).toEqual([h]);
    expect(new Wallet(store).start(ev).seed).toBe(h.seed); // same order again, not a second seat
  });
  it("starts a fresh ticket once the first has its order", () => {
    const w = new Wallet(shop().store), h = w.start(ev);
    w.update(h.seed, { orderId: "ord_1" });
    expect(w.start(ev).seed).not.toBe(h.seed);
    expect(w.all()).toHaveLength(2);
  });
  it("refuses to begin when the browser won't save", () => {
    expect(() => new Wallet({ getItem: () => null, setItem: () => {} }).start(ev)).toThrow();
  });
  it("a ticket link must match the ticket, and never replaces a good ticket already here", () => {
    const w = new Wallet(shop().store), mine = w.start(ev), other = new Wallet(shop().store).start(ev);
    const check = ticketCheck(orderKeys(mine).pubkey);
    w.update(mine.seed, { orderId: "o", ticketId: "tkt_a" });
    expect(w.import({ ...other, ticketId: "tkt_a" }, check)).toBe(false); // wrong seed
    expect(w.import({ ...mine, ticketId: "tkt_a" }, check)).toBe(false); // already here
    expect(w.import({ ...other, seed: "nope", ticketId: "tkt_b" }, check)).toBe(false);
    expect(w.byTicket("tkt_a")!.seed).toBe(mine.seed);
  });
  it("a good link replaces a bad seed that got stuck on this phone", () => {
    const w = new Wallet(shop().store), bad = w.start(ev), good = new Wallet(shop().store).start(ev);
    w.update(bad.seed, { orderId: "o", ticketId: "tkt_a" });
    expect(w.import({ ...good, ticketId: "tkt_a" }, ticketCheck(orderKeys(good).pubkey))).toBe(true);
    expect(w.byTicket("tkt_a")!.seed).toBe(good.seed);
    expect(w.all().filter((h) => h.ticketId === "tkt_a")).toHaveLength(1);
  });
  it("keeps the ticket key unless the server clearly said no", () => {
    expect(outcome(0, "offline")).toBe("unknown");
    expect(outcome(500, "server_error")).toBe("unknown");
    expect(outcome(502, "x")).toBe("unknown");
    expect(outcome(503, "demo_busy")).toBe("unknown");
    expect(outcome(503, "node_offline")).toBe("no");
    expect(outcome(503, "no_room")).toBe("no");
    expect(outcome(409, "sold_out")).toBe("no");
    expect(outcome(400, "invalid")).toBe("no");
    for (const proxy of [408, 425, 499]) expect(outcome(proxy, "x")).toBe("unknown");
  });
  it("makes long random keys the server accepts", () => {
    const a = newKey(), b = newKey();
    expect(a).toMatch(/^[\w-]{32,128}$/);
    expect(a).not.toBe(b);
  });
  it("makes a QR the gate accepts, and leaves the payment secret out for pay now", () => {
    const w = new Wallet(shop().store), h = { ...w.start(ev), ticketId: "tkt_aaaaaaaaaaaa" }, now = Date.now();
    const c = parseGateCode(liveCode(h, now))!;
    expect(verifyGateCode(c, orderKeys(h).pubkey, now)).toBe("ok");
    expect(c.secret).not.toBe("-");
    expect(parseGateCode(liveCode({ ...h, mode: "now" }, now))!.secret).toBe("-");
    expect(orderKeys({ ...h, mode: "now" }).hash).toBeUndefined();
  });
  it("copes with damaged storage", () => {
    const { m, store } = shop();
    m.set("kofa.tickets", "{oops");
    expect(new Wallet(store).all()).toEqual([]);
  });
});
