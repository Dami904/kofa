// Checking tickets at the gate with no connection. While online, the gate keeps a small list for its event;
// offline, it checks each QR against that list on the phone, and sends the check-ins once it is back online.
//
// The list is keyed by a fingerprint of the ticket id, so it doesn't hand the gate every ticket's id: a gate only
// learns the ids of the tickets it actually scans. It does show how many tickets exist and which were used.
import { sha256 } from "@noble/hashes/sha2.js";
import { fromB64, hashSecret, parseGateCode, toHex, verifyGateCode } from "./ticket.ts";

const enc = new TextEncoder();
export const packKey = (ticketId: string) => toHex(sha256(enc.encode(`kofa:gate-pack:v1:${ticketId}`)));

/** `hash` is the payment fingerprint for pay-at-the-door tickets (null for pay now); `used` as of when the list was made. */
export interface PackTicket { pubkey: string; hash: string | null; used: boolean }
export interface GatePack { eventId: string; at: number; tickets: Record<string, PackTicket> }

export type OfflineResult = { ok: true; ticketId: string } | { ok: false; reason: string; message: string };
/** Checks one QR on the phone. `usedHere`: tickets this phone let in since the list was made. */
export function checkOffline(pack: GatePack, code: string, now: number, usedHere: Set<string>): OfflineResult {
  const no = (reason: string, message: string): OfflineResult => ({ ok: false, reason, message });
  const c = parseGateCode(code);
  if (!c) return no("not_a_ticket", "This is not a Kofa ticket.");
  const t = pack.tickets[packKey(c.ticketId)];
  if (!t) return no("unknown_ticket", "Not on this gate's list. It may be for another event, or bought after the list was saved.");
  const sig = verifyGateCode(c, t.pubkey, now);
  if (sig === "bad_signature") return no("bad_signature", "This QR was not made by the ticket owner's phone.");
  if (t.used || usedHere.has(c.ticketId)) return no("already_used", "This ticket was already used.");
  if (sig === "stale") return no("stale", "This QR is out of date. It may be a screenshot. Ask the guest to open their ticket.");
  if (t.hash) {
    if (c.secret === "-") return no("no_secret", "This QR is missing its payment. Ask the guest to open their ticket again.");
    let ok = false;
    try { ok = hashSecret(fromB64(c.secret)) === t.hash; } catch { ok = false; }
    if (!ok) return no("wrong_secret", "This QR's payment doesn't match the ticket.");
  }
  return { ok: true, ticketId: c.ticketId };
}
