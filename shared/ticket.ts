// Ticket secrets and gate codes. Runs on the guest's phone and on the server.
import { ed25519 } from "@noble/curves/ed25519.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";

const enc = new TextEncoder();
export const WINDOW_MS = 30_000;

export const toHex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
export function fromHex(h: string): Uint8Array {
  const s = h.replace(/^0x/, "");
  if (!/^([0-9a-f]{2})*$/i.test(s)) throw new Error("bad hex");
  return Uint8Array.from(s.match(/../g) ?? [], (x) => parseInt(x, 16));
}
export const toB64 = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
export const fromB64 = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

/** Everything a ticket needs comes from one random seed that stays on the guest's phone. */
export function ticketKeys(seed: Uint8Array) {
  if (seed.length !== 32) throw new Error("seed must be 32 bytes");
  const derive = (label: string) => hkdf(sha256, seed, undefined, enc.encode(`kofa:v1:${label}`), 32);
  const secret = derive("payment-secret");
  const signKey = derive("signing-key");
  return { secret, hash: `0x${toHex(sha256(secret))}`, signKey, pubkey: toHex(ed25519.getPublicKey(signKey)) };
}
/** A short public fingerprint of a ticket's key, so a phone can check a ticket link without the key itself being published. */
export const ticketCheck = (pubkey: string) => toHex(sha256(enc.encode(`kofa:check:v1:${pubkey}`))).slice(0, 16);
export const hashSecret = (secret: Uint8Array) => `0x${toHex(sha256(secret))}`;

const message = (ticketId: string, window: number, secret: string) => enc.encode(`kofa:gate:v1:${ticketId}:${window}:${secret}`);

/** The QR shown at the gate. Pass the payment secret only for "pay at the door" tickets. */
export function gateCode(ticketId: string, signKey: Uint8Array, secret: Uint8Array | null, now: number): string {
  const w = Math.floor(now / WINDOW_MS);
  const s = secret ? toB64(secret) : "-";
  return ["KF1", ticketId, w.toString(36), s, toB64(ed25519.sign(message(ticketId, w, s), signKey))].join(".");
}

export interface GateCode { ticketId: string; window: number; secret: string; sig: string }
export function parseGateCode(code: string): GateCode | null {
  const m = /^KF1\.(tkt_[\w-]{10,40})\.([0-9a-z]{1,10})\.(-|[\w-]{43})\.([\w-]{86})$/.exec(code.trim());
  return m && { ticketId: m[1], window: parseInt(m[2], 36), secret: m[3], sig: m[4] };
}
function check(sig: string, message: Uint8Array, pubkey: string, window: number, now: number): "ok" | "stale" | "bad_signature" {
  try {
    if (!ed25519.verify(fromB64(sig), message, fromHex(pubkey))) return "bad_signature";
  } catch {
    return "bad_signature";
  }
  return Math.abs(Math.floor(now / WINDOW_MS) - window) <= 1 ? "ok" : "stale";
}
export const verifyGateCode = (c: GateCode, pubkey: string, now: number) => check(c.sig, message(c.ticketId, c.window, c.secret), pubkey, c.window, now);

/** Handing a ticket back, signed by the phone that holds it. The label differs from the gate's, so a scanned QR can't be turned into one of these. */
const returnMessage = (ticketId: string, window: number) => enc.encode(`kofa:return:v1:${ticketId}:${window}`);
export interface ReturnCode { window: number; sig: string }
export function returnCode(ticketId: string, signKey: Uint8Array, now: number): ReturnCode {
  const window = Math.floor(now / WINDOW_MS);
  return { window, sig: toB64(ed25519.sign(returnMessage(ticketId, window), signKey)) };
}
export const verifyReturn = (r: ReturnCode, ticketId: string, pubkey: string, now: number) => check(r.sig, returnMessage(ticketId, r.window), pubkey, r.window, now);

/**
 * Passing a ticket on, signed by the phone that holds it. `offer` is the fingerprint of a one-time code that travels
 * in the link to the new holder; the server keeps only this fingerprint, so its database can't be used to claim.
 */
const passMessage = (ticketId: string, window: number, offer: string) => enc.encode(`kofa:pass:v1:${ticketId}:${window}:${offer}`);
export interface PassCode { window: number; offer: string; sig: string }
export const offerOf = (token: string) => toHex(sha256(enc.encode(`kofa:offer:v1:${token}`)));
export function passCode(ticketId: string, signKey: Uint8Array, token: string, now: number): PassCode {
  const window = Math.floor(now / WINDOW_MS), offer = offerOf(token);
  return { window, offer, sig: toB64(ed25519.sign(passMessage(ticketId, window, offer), signKey)) };
}
export const verifyPass = (p: PassCode, ticketId: string, pubkey: string, now: number) => check(p.sig, passMessage(ticketId, p.window, p.offer), pubkey, p.window, now);
