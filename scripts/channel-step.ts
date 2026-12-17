// The decisions behind opening the channel, kept apart from the network so they can be tested (test/channel.test.ts).
// The rule: a second channel is never asked for unless we know the first request did not take.

/** The node answered and said no. Anything else (timeout, dropped connection) means we don't know. */
export class Refused extends Error {}

export type Intent = { at: number; temporaryChannelId?: string };
type Level = "info" | "warn" | "error";
type Wallet = { pubkey: string; address: string; onchain: bigint };
type Channel = { state: { state_name: string }; created_at?: string; failure_detail?: string | null };
export type StepDeps = {
  amount: bigint;
  now: () => number;
  sleep: (ms: number) => Promise<unknown>;
  say: (what: string, more?: Record<string, unknown>, level?: Level) => void;
  organizer: () => Promise<Wallet>;
  guest: () => Promise<Wallet>;
  connect: (organizerPubkey: string) => Promise<unknown>;
  /** The guest node's channels with the organizer. `pendingOnly` also shows openings the normal list hides, failed ones included. */
  channels: (pendingOnly: boolean, organizerPubkey: string) => Promise<Channel[]>;
  open: (organizerPubkey: string, amount: bigint) => Promise<string>;
  /** Kept on disk. `create` returns false if there is one already, so two openers can't both ask. */
  intent: { read: () => Intent | null; create: (i: Intent) => boolean; update: (i: Intent) => void; clear: () => void };
};
export type Step = "ready" | "waiting" | "unfunded" | "opening" | "refused";

const CKB = 100_000_000n;
const NEVER_ARRIVED_MS = 10 * 60_000;

export async function channelStep(d: StepDeps): Promise<Step> {
  const org = await d.organizer();
  const normal = await d.channels(false, org.pubkey);
  if (normal.some((c) => c.state.state_name === "ChannelReady")) {
    d.intent.clear();
    return "ready";
  }
  const pending = await d.channels(true, org.pubkey);
  const alive = [...normal, ...pending].filter((c) => c.state.state_name !== "Closed");
  if (alive.length) {
    const note = d.intent.read();
    // Never ask again while the node still lists an opening; a person has to look.
    if (note && d.now() - note.at > NEVER_ARRIVED_MS) d.say("channel_open_stuck", { temporaryChannelId: note.temporaryChannelId, askedAt: new Date(note.at).toISOString() }, "error");
    else d.say("channel_waiting", { seen: alive.map((c) => c.state.state_name) });
    return "waiting";
  }

  const asked = d.intent.read();
  if (asked) {
    // Failed openings stay listed for good, so only one made after we asked is ours.
    const failed = pending.find((c) => Number(c.created_at ?? 0) >= asked.at - 60_000);
    if (failed) {
      d.intent.clear();
      d.say("channel_open_failed", { reason: failed.failure_detail ?? "unknown", temporaryChannelId: asked.temporaryChannelId }, "error");
      return "refused";
    }
    if (d.now() - asked.at > NEVER_ARRIVED_MS) {
      d.intent.clear();
      d.say("channel_open_never_arrived", { askedAt: new Date(asked.at).toISOString() }, "warn");
      return "refused";
    }
    d.say("channel_waiting", { seen: [], askedAt: new Date(asked.at).toISOString() }, "warn");
    return "waiting";
  }

  const guest = await d.guest();
  // The organizer's node puts in its own small share when it accepts, so it needs coins too.
  if (guest.onchain < d.amount + 100n * CKB || org.onchain < 200n * CKB) {
    d.say("fund_these_testnet_wallets", { guest: guest.address, guestHas: String(guest.onchain / CKB), organizer: org.address, organizerHas: String(org.onchain / CKB) });
    return "unfunded";
  }
  await d.connect(org.pubkey);
  await d.sleep(2000);
  const at = d.now();
  if (!d.intent.create({ at })) return "waiting"; // someone else is asking
  try {
    const temporaryChannelId = await d.open(org.pubkey, d.amount);
    d.intent.update({ at, temporaryChannelId });
    d.say("channel_opening", { temporaryChannelId });
    return "opening";
  } catch (e) {
    if (e instanceof Refused) {
      d.intent.clear();
      d.say("channel_open_refused", { error: e.message }, "error");
      return "refused";
    }
    d.say("channel_open_unknown", { error: String(e) }, "warn");
    return "waiting";
  }
}

/** On Railway the keys and database must be on the attached volume, or a redeploy destroys them. Returns what is wrong, or null. */
export function hostedDiskProblem(env: Record<string, string | undefined>): string | null {
  if (!env.RAILWAY_ENVIRONMENT_ID) return null;
  const disk = env.RAILWAY_VOLUME_MOUNT_PATH?.replace(/\/+$/, "");
  if (!disk) return "No volume is attached. Attach one at /data before deploying.";
  const outside = [env.FIBER_HOME, env.DB_FILE].filter((p) => !p?.startsWith(`${disk}/`));
  return outside.length ? `Not on the volume (${disk}): ${outside.join(", ")}` : null;
}
