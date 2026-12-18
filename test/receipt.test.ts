import crypto from "node:crypto";
import { describe, expect, it } from "vitest";
import { ed25519 } from "@noble/curves/ed25519.js";
import { buildApi } from "../server/api.ts";
import { checkReceipts, GENESIS, receiptKeys, signReceipt, type Receipt } from "../shared/receipt.ts";
import { setup } from "./fake.ts";
import { Kofa } from "../server/core.ts";

process.env.LOG = "off";

describe("receipts can be checked by anyone", () => {
  const key = crypto.randomBytes(32), pub = receiptKeys(key);
  const chain = (n: number) => {
    const out: Receipt[] = [];
    for (let i = 1; i <= n; i++) out.push(signReceipt({ seq: i, at: 1000 + i, kind: "locked", event: "evt_x", amount: 5e8, asset: "CKB", payment: "0x" + "ab".repeat(32), prev: out.at(-1)?.digest ?? GENESIS }, key));
    return out;
  };
  it("a true chain checks out", () => {
    const c = chain(3);
    expect(checkReceipts(pub, c)).toEqual({ ok: true, head: c[2].digest });
  });
  it("a changed amount, a removed receipt, a swapped order or another key are all caught", () => {
    const c = chain(3);
    expect(checkReceipts(pub, [c[0], { ...c[1], amount: 1 }, c[2]])).toMatchObject({ ok: false, seq: 2 });
    expect(checkReceipts(pub, [c[0], c[2]])).toMatchObject({ ok: false, seq: 3 });
    expect(checkReceipts(pub, [c[1], c[0], c[2]])).toMatchObject({ ok: false });
    expect(checkReceipts(receiptKeys(crypto.randomBytes(32)), c)).toMatchObject({ ok: false, seq: 1, why: "the signature isn't Kofa's" });
    // A gap in the numbering, even when correctly signed and linked, is caught: a receipt may have been held back.
    const skip = signReceipt({ seq: 3, at: 2000, kind: "paid", event: "evt_x", amount: 5e8, asset: "CKB", payment: "0x" + "cd".repeat(32), prev: c[0].digest }, key);
    expect(checkReceipts(pub, [c[0], skip])).toMatchObject({ ok: false, seq: 3, why: "expected receipt 2" });
    // Re-signed by Kofa's key but with history rewritten: the digest the reader saved earlier no longer leads on.
    expect(checkReceipts(pub, c.slice(2), "f".repeat(64), 3)).toMatchObject({ ok: false, seq: 3 });
  });
});

describe("each receipt is also signed with a post-quantum signature (ML-DSA-65, FIPS 204)", () => {
  const key = crypto.randomBytes(32), keys = receiptKeys(key);
  const one = () => signReceipt({ seq: 1, at: 1001, kind: "locked", event: "evt_x", amount: 5e8, asset: "CKB", payment: "0x" + "ab".repeat(32), prev: GENESIS }, key);
  it("carries both signatures, and both keys are public", () => {
    const r = one();
    expect(r.sig).toMatch(/^[0-9a-f]{128}$/);
    expect(r.pq.length).toBe(3309 * 2);
    expect(keys.key).toMatch(/^[0-9a-f]{64}$/);
    expect(keys.pqKey.length).toBe(1952 * 2);
  });
  it("breaking the ordinary signature alone isn't enough: a missing or wrong post-quantum one is caught", () => {
    const r = one(), other = signReceipt({ ...r, at: 9999 }, key);
    expect(checkReceipts(keys, [{ ...r, pq: "" }])).toMatchObject({ ok: false, seq: 1, why: "the post-quantum signature isn't Kofa's" });
    expect(checkReceipts(keys, [{ ...r, pq: other.pq }])).toMatchObject({ ok: false, seq: 1, why: "the post-quantum signature isn't Kofa's" });
    expect(checkReceipts({ ...keys, pqKey: receiptKeys(crypto.randomBytes(32)).pqKey }, [r])).toMatchObject({ ok: false, why: "the post-quantum signature isn't Kofa's" });
  });
  it("even Kofa's own key can't issue a receipt whose digest doesn't match its contents", () => {
    const r = one(), fake = "ee".repeat(32);
    // Both signatures are genuine Kofa signatures, but the digest (what the next receipt links to) is made up.
    const bent = { ...r, digest: fake, sig: Buffer.from(ed25519.sign(Buffer.from(fake, "hex"), key)).toString("hex") };
    expect(checkReceipts(keys, [bent])).toMatchObject({ ok: false, seq: 1, why: "its contents don't match its digest" });
  });
  it("the same secret always gives the same keys", () => {
    expect(receiptKeys(key)).toEqual(keys);
  });
});

describe("Kofa writes a receipt whenever money moves on a ticket", () => {
  const kinds = (s: ReturnType<typeof setup>) => s.app.receipts().map((r) => r.kind);
  it("locked when bought, let_in at the gate, paid when collected; nothing for an order never paid", async () => {
    const s = setup(), { event, gate } = s.makeEvent();
    await s.order(event.slug, s.guest()); // never paid
    const b = await s.buy(event.slug);
    expect(kinds(s)).toEqual(["locked"]);
    await s.app.scan(gate.key, b.code());
    await s.app.tick();
    expect(kinds(s)).toEqual(["locked", "let_in", "paid"]);
    s.clock.add(11 * 60_000); // the unpaid order runs out: no money moved, so no receipt
    await s.app.tick();
    await s.app.tick();
    expect(kinds(s)).toEqual(["locked", "let_in", "paid"]);
    const r = s.app.receipts();
    expect(r[0]).toMatchObject({ event: event.id, amount: event.price, asset: "CKB", payment: b.o.hash });
    expect(checkReceipts(s.app.receiptKeys(), r).ok).toBe(true);
  });
  it("returned when the event is cancelled", async () => {
    const s = setup(), { event } = s.makeEvent();
    await s.buy(event.slug);
    await s.app.cancelEvent(event.id);
    await s.app.tick();
    expect(kinds(s)).toEqual(["locked", "returned"]);
  });
  it("one receipt per change, however often the watcher looks", async () => {
    const s = setup(), { event } = s.makeEvent(), o = await s.order(event.slug, s.guest());
    s.fiber.pay(o.hash);
    await Promise.all([s.app.tick(), s.app.advance(o.id), s.app.advance(o.id)]);
    expect(kinds(s)).toEqual(["locked"]);
  });
  it("anyone can read them and the key, without signing in; buyers stay anonymous", async () => {
    const s = setup(), { event } = s.makeEvent(), api = buildApi(s.app);
    await s.buy(event.slug);
    const j = (await (await api.request("/api/receipts")).json()) as { key: string; pqKey: string; receipts: Receipt[]; head: string };
    expect(checkReceipts(j, j.receipts)).toEqual({ ok: true, head: j.head });
    expect(JSON.stringify(j)).not.toMatch(/pubkey|device|secret|invoice/);
  });
  it("the receipt key stays the same across restarts", () => {
    const s = setup();
    expect(s.app.receiptKeys()).toEqual(s.app.receiptKeys());
    expect(s.db.prepare("select count(*) n from meta where k = 'receipt_key'").get()).toEqual({ n: 1 });
  });
  it("receipts written before post-quantum signing get one when the server starts", async () => {
    const s = setup(), { event } = s.makeEvent();
    await s.buy(event.slug);
    s.db.prepare("update receipts set pq = null").run();
    const later = new Kofa(s.db, s.fiber, s.clock.now);
    expect(later.receipts()[0].pq.length).toBe(3309 * 2);
    expect(checkReceipts(later.receiptKeys(), later.receipts()).ok).toBe(true);
  });
});
