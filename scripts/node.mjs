// Creates (first run only) and starts one local Fiber testnet node: organizer or guest.
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { addressFromSecret } from "./address.mjs";
import { publicKey } from "./tokens.mjs";

const NODES = { organizer: { rpc: 8227, p2p: 8228 }, guest: { rpc: 8237, p2p: 8238 } };
const name = process.argv[2];
const ports = NODES[name];
if (!ports) throw new Error("Use: node scripts/node.mjs organizer|guest");

// FIBER_HOME holds the node folders (the hosted copy keeps them on its disk); FIBER_BIN is the fnn program.
const root = path.resolve(process.env.FIBER_HOME ?? path.join(import.meta.dirname, "../fiber"));
const bin = path.resolve(process.env.FIBER_BIN ?? path.join(import.meta.dirname, "../fiber/bin/fnn.exe"));
const dir = path.join(root, "nodes", name);
const pwFile = path.join(dir, "password");
const configFile = path.join(dir, "config.yml");
// config.yml is written last and marks a finished setup. A key or password that already exists is never replaced.
if (!fs.existsSync(configFile)) {
  fs.mkdirSync(path.join(dir, "ckb"), { recursive: true });
  const keyFile = path.join(dir, "ckb", "key");
  if (!fs.existsSync(keyFile)) {
    const key = crypto.randomBytes(32); // testnet only; fnn encrypts this file on first start
    fs.writeFileSync(path.join(dir, "address"), addressFromSecret(key));
    fs.writeFileSync(keyFile, key.toString("hex"), { mode: 0o600, flag: "wx", flush: true });
  }
  if (!fs.existsSync(pwFile)) fs.writeFileSync(pwFile, crypto.randomBytes(24).toString("base64url"), { mode: 0o600, flag: "wx", flush: true });
  const base = fs.readFileSync(path.join(path.dirname(bin), "config/testnet/config.yml"), "utf8");
  const cfg = base
    .replace("/ip4/0.0.0.0/tcp/8228", `/ip4/127.0.0.1/tcp/${ports.p2p}`)
    .replace("127.0.0.1:8227", `127.0.0.1:${ports.rpc}`)
    .replace("announce_listening_addr: true", "announce_listening_addr: false");
  fs.writeFileSync(`${configFile}.new`, cfg, { flush: true });
  fs.renameSync(`${configFile}.new`, configFile);
}
const child = spawn(bin, ["-c", configFile, "-d", dir], {
  env: { ...process.env, FIBER_SECRET_KEY_PASSWORD: fs.readFileSync(pwFile, "utf8"), RUST_LOG: "info", RPC_BISCUIT_PUBLIC_KEY: publicKey(name), FIBER_STORE_SYNC_WRITES: "true" }, // every request needs a token; every write reaches the disk
  stdio: "inherit",
});
child.on("exit", (c) => process.exit(c ?? 1));
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => child.kill(s));
