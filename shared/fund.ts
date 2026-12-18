// Rules for "Fund from my wallet": sending CKB from the guest's own wallet (JoyID) to their browser wallet's address.
// Testnet only. Kept apart from the wallet library so they can be tested on their own.

/** Enough for the smallest channel (300) plus fees and spare change. */
export const FUND_MIN = 400;
/** A cap on one send, so a typo can't empty someone's wallet. */
export const FUND_MAX = 100_000;

/** Why this send can't go ahead, in plain words, or null if it can. */
export function fundProblem(to: string, amount: number): string | null {
  if (!/^ckt1[02-9ac-hj-np-z]{40,}$/.test(to)) return "That isn't a CKB test network address. Open this page from your Kofa wallet.";
  if (!Number.isFinite(amount) || amount < FUND_MIN) return `Send at least ${FUND_MIN} CKB: a channel needs 300, plus a little for fees.`;
  if (amount > FUND_MAX) return `Send at most ${FUND_MAX.toLocaleString("en")} CKB at a time.`;
  return null;
}

/**
 * What a failed send means. Before the wallet signed, nothing left the guest's wallet. After it signed, the
 * transaction may already be on its way (a lost answer), so the page says "can't tell yet" and watches the
 * address instead of offering to send again.
 */
export const sendOutcome = (signed: boolean): "failed" | "unknown" => (signed ? "unknown" : "failed");

export type FundResult = { step: "sent"; hash: string } | { step: "failed"; error: string } | { step: "unknown"; hash: string; error: string } | { step: "busy" };

/**
 * One send, in order: JoyID signs, the signed transaction's hash is saved on this device, then it's sent.
 * Saving first means a lost answer, or a reload, still leaves something to check on chain instead of inviting a
 * second send. `lock` is shared by every press of the button: while one send runs, others do nothing.
 */
export async function runFund(lock: { busy: boolean }, s: { sign: () => Promise<string>; save: (hash: string) => void; broadcast: () => Promise<string> }): Promise<FundResult> {
  if (lock.busy) return { step: "busy" };
  lock.busy = true;
  let hash: string | null = null;
  try {
    hash = await s.sign();
    s.save(hash);
    return { step: "sent", hash: await s.broadcast() };
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    return sendOutcome(hash !== null) === "unknown" && hash ? { step: "unknown", hash, error } : { step: "failed", error };
  } finally {
    lock.busy = false;
  }
}

/** A signed send saved on this device, so a reload can't lead to sending twice. */
export interface Pending { to: string; hash: string; amount: number; at: number }
export const pendingKey = (to: string) => `kofa.fund.pending:${to}`;
/** How long a send the chain has never seen still blocks another one. */
export const PENDING_HOLD_MS = 10 * 60_000;

/**
 * What a saved send is now, from the chain's answer (`get_transaction`'s status, or null if the node had none).
 * "waiting" keeps the Send button off. Only a send the chain rejected, or never saw within the hold, is "dropped".
 */
export function pendingState(p: Pending | null, status: string | null | undefined, now: number): "none" | "sent" | "waiting" | "dropped" {
  if (!p) return "none";
  if (status === "committed") return "sent";
  if (status === "pending" || status === "proposed") return "waiting";
  if (status === "rejected") return "dropped";
  return now - p.at > PENDING_HOLD_MS ? "dropped" : "waiting";
}
