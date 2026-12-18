import fs from "node:fs";
import { Watchdog, webhook } from "./alert.ts";
import path from "node:path";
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
const demo = env.DEMO_WALLET === "off" ? null : new DemoWallet(new FiberNode(env.GUEST_RPC ?? "http://127.0.0.1:8237", env.GUEST_TOKEN), env.ORGANIZER_P2P ?? "/ip4/127.0.0.1/tcp/8228", 20 * 100_000_000);

// Refuse to run with a token that could take money from the organizer's node, or that can't do the job.
// If the node is down, wait until we can check.
for (;;) {
  const problem = await organizer.tokenProblem().catch((e) => (log.error("token_check", e), undefined));
  if (problem === null) break;
  if (problem) {
    log.error("wrong_token", `ORGANIZER_TOKEN is not safe to use: ${problem}. Run \`pnpm live:tokens\` and make the node require tokens.`);
    process.exit(1);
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
const site = buildSite(buildApi(app, { demo, trustProxy: env.TRUST_PROXY === "1", proxyKey: env.PROXY_KEY }), env.WEB_DIR ?? "dist", { app, trustProxy: env.TRUST_PROXY === "1" });
serve({ fetch: site.fetch, port, hostname: env.HOST ?? "127.0.0.1" }, () => log.info("listening", { port, demoWallet: Boolean(demo), payouts: Boolean(payer), alerts: Boolean(env.ALERT_WEBHOOK_URL) }));
