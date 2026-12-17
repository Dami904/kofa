// Test 5: lock two payments, crash both nodes, restart, then collect one and cancel the other.
import crypto from "node:crypto";
import { execSync, spawn } from "node:child_process";
import fs from "node:fs";
import { CKB, URLS, hex, rpc, sleep, until, wallet } from "./rpc.mjs";
const O = URLS.organizer, G = URLS.guest, org = await wallet("organizer");
const chan = async () => (await rpc(G, "list_channels", { pubkey: org.pubkey })).channels.find((c) => c.state.state_name === "ChannelReady");
const status = async (h) => (await rpc(O, "get_invoice", { payment_hash: h })).status;
const lock = async () => {
  const s = crypto.randomBytes(32), hash = "0x" + crypto.createHash("sha256").update(s).digest("hex");
  const inv = await rpc(O, "new_invoice", { amount: hex(5n * CKB), currency: "Fibt", payment_hash: hash, hash_algorithm: "sha256", expiry: hex(600), final_expiry_delta: hex(2 * 86_400_000) });
  await rpc(G, "send_payment", { invoice: inv.invoice_address });
  await until("locked", async () => (await status(hash)) === "Received");
  return { hash, secret: "0x" + s.toString("hex") };
};
const before = await chan(), keep = await lock(), drop = await lock();
// Stop only the processes listening on our own two RPC ports.
for (const port of [8227, 8237]) {
  const pid = execSync("netstat -ano -p tcp").toString().split("\n").find((l) => l.includes(`127.0.0.1:${port} `) && l.includes("LISTENING")).trim().split(/\s+/).pop();
  if (!execSync(`tasklist /FI "PID eq ${pid}"`).toString().includes("fnn.exe")) throw new Error("unexpected process on port " + port);
  process.kill(Number(pid));
}
console.log("Both nodes killed with 10 CKB locked"); await sleep(4000);
for (const n of ["organizer", "guest"]) {
  const f = fs.openSync(`${n}.log`, "a");
  spawn(process.execPath, ["scripts/node.mjs", n], { detached: true, stdio: ["ignore", f, f], windowsHide: true }).unref();
}
await until("nodes back", () => Promise.all([rpc(O, "node_info"), rpc(G, "node_info")]).then(() => true, () => false), 90_000);
const t0 = Date.now();
await until("peers reconnected", async () => (await rpc(G, "list_peers")).peers.some((p) => p.pubkey === org.pubkey), 20_000).catch(async () => {
  console.log("No automatic reconnect in 20s; connecting by hand");
  const addr = fs.readFileSync("organizer.log", "utf8").match(/\/ip4\/127\.0\.0\.1\/tcp\/8228\/p2p\/\w+/)[0];
  await rpc(G, "connect_peer", { address: addr, save: true });
});
console.log(`Reconnected after ${Math.round((Date.now() - t0) / 1000)}s; still locked: ${await status(keep.hash)}, ${await status(drop.hash)}`);
await sleep(3000);
await rpc(O, "settle_invoice", { payment_hash: keep.hash, payment_preimage: keep.secret });
await rpc(O, "cancel_invoice", { payment_hash: drop.hash });
await until("collected", async () => (await status(keep.hash)) === "Paid");
await until("returned", async () => (await rpc(G, "get_payment", { payment_hash: drop.hash })).status === "Failed");
await until("balances", async () => { const c = await chan(); return BigInt(c.local_balance) === BigInt(before.local_balance) - 5n * CKB && BigInt(c.remote_balance) === BigInt(before.remote_balance) + 5n * CKB; });
console.log("PASS 5 survives a crash: one collected, one returned, balances exact");
