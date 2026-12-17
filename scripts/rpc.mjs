import crypto from "node:crypto";
import { addressFromHash } from "./address.mjs";
import { Refused } from "./channel-step.ts";
import { ownerToken } from "./tokens.mjs";
export const URLS = { organizer: "http://127.0.0.1:8227", guest: "http://127.0.0.1:8237" };
const nameOf = (url) => Object.keys(URLS).find((n) => URLS[n] === url);
export async function rpc(url, method, params, token = ownerToken(nameOf(url))) {
  let j;
  try {
    const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify({ id: 1, jsonrpc: "2.0", method, params: params ? [params] : [] }), signal: AbortSignal.timeout(20_000) });
    j = await r.json();
  } catch (e) {
    throw new Error(`${method} on ${nameOf(url) ?? url}: no answer (${e.message})`, { cause: e });
  }
  if (j.error) throw new Refused(`${method} on ${nameOf(url) ?? url}: ${j.error.message} ${j.error.data ? JSON.stringify(j.error.data) : ""}`);
  return j.result;
}
export const CKB = 100_000_000n;
export const hex = (n) => "0x" + BigInt(n).toString(16);
export const fmt = (n) => `${Number(BigInt(n)) / 1e8} CKB`;
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export async function until(label, fn, ms = 60_000, every = 1000) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) { last = await fn(); if (last) return last; await sleep(every); }
  throw new Error(`Timed out: ${label}`);
}
export async function wallet(name) {
  const info = await rpc(URLS[name], "node_info");
  const script = info.default_funding_lock_script;
  const c = await rpc2("get_cells_capacity", [{ script, script_type: "lock" }]);
  return { pubkey: info.pubkey, address: addressFromHash(Buffer.from(script.args.slice(2), "hex")), onchain: BigInt(c.capacity) };
}
async function rpc2(method, params) {
  const r = await fetch("https://testnet.ckbapp.dev/", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: 1, jsonrpc: "2.0", method, params }), signal: AbortSignal.timeout(20_000) });
  const j = await r.json();
  if (j.error) throw new Error(`${method}: ${j.error.message}`);
  return j.result;
}

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
/** A node's p2p id, worked out from its public key (sha256 multihash, base58). Checked against fnn's own log line. */
export function peerId(pubkeyHex) {
  const bytes = Buffer.concat([Buffer.from([0x12, 0x20]), crypto.createHash("sha256").update(Buffer.from(pubkeyHex, "hex")).digest()]);
  let n = BigInt("0x" + bytes.toString("hex")), s = "";
  while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n; }
  return s;
}
