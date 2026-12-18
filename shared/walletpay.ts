// The browser wallet's payment decisions, kept apart from the Fiber engine so they can be tested without it.
// A payment has three outcomes, not two: when we can't tell, we say so, and never invite paying again.
import { assetOf, type Asset, type Script } from "./asset.ts";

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
 * Sending threw. If the payment was never handed to the node (working out the route failed), nothing was sent.
 * If it was handed over, only a plain refusal from the node counts as failed; anything else (a lost answer) means
 * keep asking the node, and end with "can't tell" rather than "failed".
 */
export function afterSendError(handedOver: boolean, error: string): "failed" | "check" {
  if (!handedOver) return "failed";
  return /insufficient balance|max outbound liquidity|failed to build route|no path found|invalid invoice|invoice .*expired/i.test(error) ? "failed" : "check";
}

/** A new wallet learns the network map for its first minutes. Working out a route moves no money, so it's tried
 * again, but only while the map is the problem ("no path found"), and at most `tries` times. */
export async function routeWithRetry<T>(build: () => Promise<T>, wait: (ms: number) => Promise<void>, tries: number, waitMs: number): Promise<T> {
  for (let n = 1; ; n++) {
    try { return await build(); } catch (e) {
      if (n >= tries || !/no path found/i.test(String(e))) throw e;
      console.warn("kofa_route_wait", { try: n });
      await wait(waitMs);
    }
  }
}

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

/** Which coin an invoice asks for: its `udt_script` attribute names the token; none means CKB. Null: a token we don't take. */
export function invoiceAsset(attrs: { udt_script?: string }[]): Asset | null {
  const udt = attrs.find((a) => a.udt_script)?.udt_script;
  return assetOf(udt ?? null);
}

/** This wallet's ready channel to the hub in one coin. Each channel holds one coin, so a payment uses the matching one. */
export function channelIn<C extends { state: { state_name: string }; channel_outpoint?: string; funding_udt_type_script?: Script | null }>(channels: C[], asset: Asset): C | undefined {
  return channels.find((c) => c.state.state_name === "ChannelReady" && c.channel_outpoint && assetOf(c.funding_udt_type_script ?? null) === asset);
}

/** A token cell's amount: the first 16 bytes of its data, little-endian. */
export function udtAmount(data: string): bigint {
  const hex = data.replace(/^0x/, "").slice(0, 32);
  if (hex.length < 32) return 0n;
  let n = 0n;
  for (let i = 30; i >= 0; i -= 2) n = (n << 8n) + BigInt(parseInt(hex.slice(i, i + 2), 16));
  return n;
}
