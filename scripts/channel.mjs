// The channel from the guest (demo wallet) node to the organizer's node. start.mjs opens it by itself on the
// hosted copy once both wallets are funded; locally, with both nodes running: `pnpm live:channel [ckb]`.
import fs from "node:fs";
import path from "node:path";
import { channelStep, Refused } from "./channel-step.ts";
import { CKB, URLS, hex, peerId, rpc, sleep, wallet } from "./rpc.mjs";

/** The note that we are asking for a channel, on the same disk as the node so it survives a restart. */
function intentFile() {
  const file = path.join(path.resolve(process.env.FIBER_HOME ?? path.join(import.meta.dirname, "../fiber")), "channel-open.json");
  const write = (i, flag) => fs.writeFileSync(file, JSON.stringify(i), { flag, flush: true });
  return {
    read: () => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : null),
    create: (i) => {
      try { write(i, "wx"); return true; } catch (e) { if (e.code === "EEXIST") return false; throw e; }
    },
    update: (i) => write(i, "w"),
    clear: () => fs.rmSync(file, { force: true }),
  };
}

/** Opens one channel if there is none, and resolves when it is ready. Says what it is waiting for through `say`. */
export async function ensureChannel(say, amount = 499n * CKB) {
  const deps = {
    amount, say, sleep,
    now: () => Date.now(),
    organizer: () => wallet("organizer"),
    guest: () => wallet("guest"),
    connect: (pubkey) => rpc(URLS.guest, "connect_peer", { address: `/ip4/127.0.0.1/tcp/8228/p2p/${peerId(pubkey)}` }),
    channels: async (only_pending, pubkey) => (await rpc(URLS.guest, "list_channels", { pubkey, only_pending })).channels,
    open: async (pubkey, funding) => (await rpc(URLS.guest, "open_channel", { pubkey, funding_amount: hex(funding), public: true })).temporary_channel_id,
    intent: intentFile(),
  };
  for (;;) {
    try {
      if ((await channelStep(deps)) === "ready") return say("channel_ready");
    } catch (e) {
      say("channel_check_failed", { error: e instanceof Refused ? e.message : String(e) }, "error");
    }
    await sleep(30_000);
  }
}

if (import.meta.main) {
  await ensureChannel((what, more) => console.log(what, more ?? ""), BigInt(process.argv[2] ?? 499) * CKB);
}
