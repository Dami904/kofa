import fs from "node:fs";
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
const app = new Kofa(openDb(file), organizer);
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

const port = Number(env.PORT ?? 8787);
const site = buildSite(buildApi(app, { demo, trustProxy: env.TRUST_PROXY === "1", proxyKey: env.PROXY_KEY }), env.WEB_DIR ?? "dist", { app, trustProxy: env.TRUST_PROXY === "1" });
serve({ fetch: site.fetch, port, hostname: env.HOST ?? "127.0.0.1" }, () => log.info("listening", { port, demoWallet: Boolean(demo) }));
