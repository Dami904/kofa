import fs from "node:fs";
import { Watchdog, webhook } from "./alert.ts";
import path from "node:path";
import type http from "node:http";
import type { Asset } from "../shared/asset.ts";
import { hintFrom, proxyUpgrades } from "./hub.ts";
import { serve } from "@hono/node-server";
import { buildApi } from "./api.ts";
import { Kofa } from "./core.ts";
import { openDb } from "./db.ts";
import { DemoWallet } from "./demo.ts";
import { FiberNode } from "./fiber.ts";
import { log } from "./log.ts";
import { buildSite } from "./site.ts";

const env = process.env;
const file = env.DB_FILE ?? "data/kofa.db";
fs.mkdirSync(path.dirname(file), { recursive: true });
const organizer = new FiberNode(env.ORGANIZER_RPC ?? "http://127.0.0.1:8227", env.ORGANIZER_TOKEN);
// Payouts get their own token, which can send payments. Without one, organizers can't withdraw.
const payer = env.PAYOUT_TOKEN ? new FiberNode(env.ORGANIZER_RPC ?? "http://127.0.0.1:8227", env.PAYOUT_TOKEN) : null;
const app = new Kofa(openDb(file), organizer, Date.now, payer);
// Organizers' own nodes: their tokens are sealed with this key (64 hex characters). Without it the feature is off.
const ownKey = process.env.OWN_NODE_KEY ?? "";
if (/^[0-9a-f]{64}$/i.test(ownKey)) app.ownNodeKey = Buffer.from(ownKey, "hex");
else if (ownKey) log.error("bad_setting", new Error("OWN_NODE_KEY must be 64 hex characters; own nodes are off"));
app.ownNodeLocal = process.env.OWN_NODE_LOCAL === "1";
if (!app.ownNodeKey && app.ownNodeEvents() > 0) log.error("own_node_locked", new Error(`${app.ownNodeEvents()} events use organizers' own nodes, but OWN_NODE_KEY is missing: their payments can't be checked or collected until it's set`));
// Draws mix in the newest CKB block. A public testnet node by default; nothing secret is sent.
const ckbRpc = env.CKB_RPC ?? "https://testnet.ckbapp.dev/";
const ckb = async (method: string, params: unknown[]) => {
  const r = await fetch(ckbRpc, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: 1, jsonrpc: "2.0", method, params }), signal: AbortSignal.timeout(10_000) });
  if (!r.ok) throw new Error(`CKB node answered ${r.status} to ${method}`);
  const h = ((await r.json()) as { result?: { number: string; hash: string; parent_hash: string; timestamp: string } | null }).result;
  if (!h?.hash) throw new Error(`CKB node gave no block for ${method}`);
  return { number: Number(h.number), hash: h.hash, parentHash: h.parent_hash, timestamp: Number(h.timestamp) };
};
app.beacon = { tip: () => ckb("get_tip_header", []), at: (n) => ckb("get_header_by_number", ["0x" + n.toString(16)]) };
// The payout token must not be able to touch channels or invoices. Wrong: withdrawals stay off, the rest runs.
if (payer) {
  const problem = await payer.payoutTokenProblem().catch((e) => (log.error("token_check", e), undefined));
  if (problem) {
    log.error("wrong_token", `PAYOUT_TOKEN is not safe to use: ${problem}. Withdrawals are off. Run \`pnpm live:tokens\`.`);
    app.payer = null;
  }
}
const guestNode = new FiberNode(env.GUEST_RPC ?? "http://127.0.0.1:8237", env.GUEST_TOKEN);
const demo = env.DEMO_WALLET === "off" ? null : new DemoWallet(guestNode, env.ORGANIZER_P2P ?? "/ip4/127.0.0.1/tcp/8228", 20 * 100_000_000);
// The hub: the guest node also accepts channels from Fiber nodes running in guests' browsers, and settles their
// locks with the organizer while their device is off. Browsers reach it through this site (see server/hub.ts).
let hubKey: Promise<string> | null = null;
const hubPubkey = () => (hubKey ??= guestNode.call<{ pubkey: string }>("node_info", {}).then((i) => i.pubkey, (e) => { hubKey = null; throw e; }));
const hub = demo && env.HUB !== "off" ? {
  pubkey: hubPubkey,
  host: env.PUBLIC_HOST ?? env.RAILWAY_PUBLIC_DOMAIN,
  hint: async (asset: Asset = "CKB") => (demo.organizerPeer ? hintFrom(await hubPubkey(), demo.organizerPeer, await guestNode.channels(), asset) : null),
} : null;
// Without the organizer's id the hub can't tell its own channel from guests' ones, or show wallets the way there.
if (hub && !demo?.organizerPeer) log.error("hub_config", "ORGANIZER_P2P has no /p2p/<id>: browser wallets won't find a route, and the test wallet's balance will include guests' channels. Set it to the organizer node's full address.");

// Refuse to run with a token that could take money from the organizer's node, or that can't do the job.
// If the node is down, wait until we can check.
for (;;) {
  const problem = await organizer.tokenProblem().catch((e) => (log.error("token_check", e), undefined));
  if (problem === null) break;
  if (problem) {
    log.error("wrong_token", `ORGANIZER_TOKEN is not safe to use: ${problem}. Run \`pnpm live:tokens\` and make the node require tokens.`);
    process.exitCode = 1;
    await new Promise((r) => setTimeout(r, 100)); // let open connections close: exiting mid-close crashes Node on Windows
    process.exit();
  }
  await new Promise((r) => setTimeout(r, 5000));
}

const loop = async (fn: () => Promise<unknown>, ms: number) => {
  for (;;) {
    await fn().catch((e) => log.error("loop", e));
    await new Promise((r) => setTimeout(r, ms));
  }
};
void loop(() => app.tick(), 1000);
if (demo) void loop(() => demo.keepConnected(), 15_000);
// Tells a person when money or the node needs them. Without ALERT_WEBHOOK_URL problems only reach the log.
if (env.ALERT_WEBHOOK_URL) {
  const dog = new Watchdog(app, webhook(env.ALERT_WEBHOOK_URL), env.SITE_NAME ?? "Kofa");
  void loop(() => dog.check(), 60_000);
}

const port = Number(env.PORT ?? 8787);
const site = buildSite(buildApi(app, { demo, hub, trustProxy: env.TRUST_PROXY === "1", proxyKey: env.PROXY_KEY }), env.WEB_DIR ?? "dist", { app, trustProxy: env.TRUST_PROXY === "1" });
const server = serve({ fetch: site.fetch, port, hostname: env.HOST ?? "127.0.0.1" }, () => log.info("listening", { port, demoWallet: Boolean(demo), payouts: Boolean(payer), alerts: Boolean(env.ALERT_WEBHOOK_URL), hub: Boolean(hub) }));
if (hub) {
  const [host, p2p] = (env.HUB_P2P ?? "127.0.0.1:8238").split(":");
  proxyUpgrades(server as unknown as http.Server, { host, port: Number(p2p) }, { trustProxy: env.TRUST_PROXY === "1" });
}
