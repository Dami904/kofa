// Public receipts: one for every time money moves on a ticket. Each is signed with Kofa's receipt key and names the
// digest of the one before, so none can be changed, reordered or removed without breaking every later one.
// Fiber payments are private, so there is no public transaction to link to; this is the record anyone can check.
// Runs on the server (signing) and in any browser or script (checking).
//
// Every receipt is signed twice: with ed25519, and with ML-DSA-65 (NIST FIPS 204), a post-quantum signature.
// A forger has to break both. The post-quantum one signs the receipt's full contents, not just its SHA-256 digest.
import { ed25519 } from "@noble/curves/ed25519.js";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { fromHex, toHex } from "./ticket.ts";

/**
 * locked:   a guest's payment is locked on the organizer's node, and the ticket exists
 * let_in:   the ticket was scanned at the gate; the organizer is collecting
 * paid:     the organizer has the money
 * returned: the lock was cancelled; the money is the guest's again
 * lost:     the lock ran out before it could be collected (needs a person)
 */
export type ReceiptKind = "locked" | "let_in" | "paid" | "returned" | "lost";
export interface ReceiptBody { seq: number; at: number; kind: ReceiptKind; event: string; amount: number; asset: string; payment: string; prev: string }
/** `sig`: ed25519 over the digest. `pq`: ML-DSA-65 over the full contents. */
export interface Receipt extends ReceiptBody { digest: string; sig: string; pq: string }
/** The two public keys anyone needs to check receipts. */
export interface ReceiptKeys { key: string; pqKey: string }

/** The first receipt names this as the one before it. */
export const GENESIS = "0".repeat(64);
const enc = new TextEncoder();
/** Fixed field order, so the same receipt always hashes the same. */
const canonical = (r: ReceiptBody) => JSON.stringify([r.seq, r.at, r.kind, r.event, r.amount, r.asset, r.payment, r.prev]);
const message = (r: ReceiptBody) => enc.encode(`kofa:receipt:v1:${canonical(r)}`);
export const digestOf = (r: ReceiptBody) => toHex(sha256(message(r)));

// The post-quantum key comes from the same 32-byte secret, under its own label, so there is one secret to keep.
const pqCache = new Map<string, { publicKey: Uint8Array; secretKey: Uint8Array }>();
function pqPair(key: Uint8Array) {
  const id = toHex(key);
  let p = pqCache.get(id);
  if (!p) pqCache.set(id, (p = ml_dsa65.keygen(sha256(new Uint8Array([...enc.encode("kofa:receipt:ml-dsa-65:"), ...key])))));
  return p;
}

export function signReceipt(body: ReceiptBody, key: Uint8Array): Receipt {
  const digest = digestOf(body);
  return { ...body, digest, sig: toHex(ed25519.sign(fromHex(digest), key)), pq: pqSign(body, key) };
}
/** The post-quantum signature on its own, for receipts written before it existed. */
export const pqSign = (body: ReceiptBody, key: Uint8Array) => toHex(ml_dsa65.sign(message(body), pqPair(key).secretKey));
export const receiptKeys = (key: Uint8Array): ReceiptKeys => ({ key: toHex(ed25519.getPublicKey(key)), pqKey: toHex(pqPair(key).publicKey) });

/**
 * Checks a run of receipts: each signature, each digest, the numbering, and that each names the one before.
 * `prev` is the digest before the first one given (GENESIS when starting from receipt 1).
 */
export function checkReceipts(keys: ReceiptKeys, list: Receipt[], prev = GENESIS, firstSeq = 1): { ok: true; head: string } | { ok: false; seq: number; why: string } {
  let want = prev, seq = firstSeq;
  for (const r of list) {
    if (r.seq !== seq) return { ok: false, seq: r.seq, why: `expected receipt ${seq}` };
    if (r.prev !== want) return { ok: false, seq: r.seq, why: "doesn't follow the receipt before it" };
    if (digestOf(r) !== r.digest) return { ok: false, seq: r.seq, why: "its contents don't match its digest" };
    let good = false;
    try { good = ed25519.verify(fromHex(r.sig), fromHex(r.digest), fromHex(keys.key)); } catch { good = false; }
    if (!good) return { ok: false, seq: r.seq, why: "the signature isn't Kofa's" };
    let pqGood = false;
    try { pqGood = Boolean(r.pq) && ml_dsa65.verify(fromHex(r.pq), message(r), fromHex(keys.pqKey)); } catch { pqGood = false; }
    if (!pqGood) return { ok: false, seq: r.seq, why: "the post-quantum signature isn't Kofa's" };
    want = r.digest;
    seq++;
  }
  return { ok: true, head: want };
}
