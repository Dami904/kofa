// The hosted copy's entry point: starts both Fiber nodes, waits until they answer, then starts the Kofa server.
// Every key and password is made on the first start and kept on the volume (FIBER_HOME), so none of them
// ever passes through a person, an env var or a build log. If any of the three stops, all stop and the host restarts them.
import { spawn } from "node:child_process";
import path from "node:path";
import { hostedDiskProblem } from "./channel-step.ts";
import { ensureChannel, ensurePublicChannel } from "./channel.mjs";
import { peerId, rpc, sleep, URLS } from "./rpc.mjs";
import { mint, RIGHTS } from "./tokens.mjs";

const here = import.meta.dirname;
const env = { ...process.env, FIBER_HOME: process.env.FIBER_HOME ?? "/data/fiber" };
process.env.FIBER_HOME = env.FIBER_HOME;
env.DB_FILE ??= "/data/kofa.db";
const say = (what, more = {}, level = "info") => console.log(JSON.stringify({ at: new Date().toISOString(), level, what, ...more }));

// Before anything is created: without its disk a redeploy would destroy the keys and channel.
const diskProblem = hostedDiskProblem(env);
if (diskProblem) {
  say("start_refused", { error: diskProblem }, "error");
  process.exit(1);
}

const kids = [];
let stopping = false;
function run(name, file, args, extra = {}) {
  const child = spawn(process.execPath, [file, ...args], { env: { ...env, ...extra }, stdio: "inherit" });
  child.on("exit", (code, signal) => {
    say("stopped", { name, code, signal });
    if (!stopping) stop(1);
  });
  kids.push({ name, child });
  return child;
}

// Server first, nodes last, so nothing is mid-payment when a node goes down.
async function stop(code) {
  if (stopping) return;
  stopping = true;
  for (const { name, child } of [...kids].reverse()) {
    if (child.exitCode !== null || child.signalCode !== null) continue;
    say("stopping", { name });
    child.kill("SIGTERM");
    await Promise.race([new Promise((r) => child.once("exit", r)), sleep(20_000)]);
  }
  process.exit(code);
}
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => void stop(0));

run("organizer node", path.join(here, "node.mjs"), ["organizer"]);
run("guest node", path.join(here, "node.mjs"), ["guest"]);

async function answering(name) {
  const end = Date.now() + 180_000;
  for (;;) {
    try { return await rpc(URLS[name], "node_info"); } catch (e) {
      if (Date.now() > end) throw new Error(`${name} node did not start: ${e.message}`);
      await sleep(2000);
    }
  }
}
try {
  const org = await answering("organizer");
  await answering("guest");
  if (stopping) await new Promise(() => {}); // stop() is shutting the nodes down and will exit
  say("nodes ready", { organizer: org.pubkey });
  run("server", path.join(here, "../server/index.ts"), [], {
    HOST: "0.0.0.0",
    PORT: process.env.PORT ?? "8787",
    TRUST_PROXY: process.env.TRUST_PROXY ?? "1",
    WEB_DIR: process.env.WEB_DIR ?? path.join(here, "../dist"),
    // Limited tokens, made fresh from the signing keys on the volume. Only the server process gets them.
    ORGANIZER_TOKEN: mint("organizer", RIGHTS.organizer),
    GUEST_TOKEN: mint("guest", RIGHTS.guest),
    PAYOUT_TOKEN: mint("payout", RIGHTS.payout),
    ORGANIZER_P2P: `/ip4/127.0.0.1/tcp/8228/p2p/${peerId(org.pubkey)}`,
  });
  void ensureChannel(say);
  void ensurePublicChannel(say);
} catch (e) {
  console.error(JSON.stringify({ at: new Date().toISOString(), level: "error", what: "start_failed", error: String(e) }));
  await stop(1);
}
