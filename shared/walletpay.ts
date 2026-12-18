// The browser wallet's payment decisions, kept apart from the Fiber engine so they can be tested without it.
// A payment has three outcomes, not two: when we can't tell, we say so, and never invite paying again.

export type PayResult =
  | { ok: true; status: "locked" | "paid" }
  | { ok: false; error: string }
  /** Sent, or maybe sent: we couldn't find out. Paying again would be refused by Fiber for the same invoice anyway. */
  | { ok: "unknown"; hash: string };

/** How many half-second looks before a payment still in progress counts as "can't tell". */
export const POLLS = 40;

/**
 * What one look at the payment says. `null` means keep looking.
 * `Inflight` means the hub took the locked payment on. A pay-at-the-door payment stays like that until the gate,
 * so after a few looks it counts as locked. Whether a ticket exists is still decided by the organizer's node alone.
 */
export function payOutcome(status: string, look: number, failedError?: string | null): PayResult | null {
  if (status === "Success") return { ok: true, status: "paid" };
  if (status === "Failed") return { ok: false, error: failedError || "The payment didn't go through. Nothing was taken." };
  if (status === "Inflight" && look >= 3) return { ok: true, status: "locked" };
  return null;
}

/**
 * After sending threw (a lost answer, a refusal), the node says it has never heard of this payment: then it never
 * started, and it's safe to call it failed. Anything else (the node can't answer either) stays unknown.
 */
export const neverStarted = (sendFailed: boolean, lookupError: string): boolean => sendFailed && /not found/i.test(lookupError);

/** Closing the channel is refused while money is locked or a payment is on its way and may not show yet. */
export function closeProblem(locked: number, paying: number): string | null {
  if (paying > 0) return "A payment is on its way. Try again when it's finished.";
  if (locked > 0) return "Some money is still locked for a ticket. Close after the event, or hand the ticket back first.";
  return null;
}

/**
 * The exact route wallet -> hub -> organizer, by channel. A new wallet hasn't learned the network map yet, and Fiber
 * won't take route hints with an invoice. `null` means let Fiber find a route itself.
 */
export function routeHops(hubPubkey: string, payee: string | undefined, myChannel: string | undefined, hubToOrganizer: string | undefined) {
  if (!payee || !myChannel || !hubToOrganizer || payee === hubPubkey) return null;
  return [{ pubkey: hubPubkey, channel_outpoint: myChannel }, { pubkey: payee, channel_outpoint: hubToOrganizer }];
}

/** Fiber's errors are Rust debug text; keep the part a person can read. */
export function plainError(e: unknown): string {
  const raw = e instanceof Error ? e.message : String(e);
  if (/no path found|Failed to build route/i.test(raw)) return "No route to the organizer through the hub right now. Try again in a minute.";
  if (/insufficient balance|max outbound liquidity/i.test(raw)) return "Not enough in your channel for this.";
  return /message: "([^"]+)"/.exec(raw)?.[1] ?? raw;
}
