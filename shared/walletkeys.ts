// Keys for the Fiber wallet that runs in a guest's browser, and the encrypted backup of them.
// Two keys: `node` is the Fiber node's identity, `ckb` owns the on-chain CKB that funds the channel to the hub, and is
// where that money returns when the channel closes. Whoever has `ckb` can take that money, so it never leaves the
// device except inside a backup sealed with the guest's passphrase.
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { blake2b } from "@noble/hashes/blake2.js";

export interface WalletKeys { node: Uint8Array; ckb: Uint8Array }

const SECP_CODE_HASH = "9bd7e06f3ecf4be0f2fcd2188b23f1b9fcc88e5d4b65a8637b17723bbda3cce8";
const CHARS = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
const toHex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const fromHex = (s: string) => Uint8Array.from(s.match(/../g) ?? [], (x) => parseInt(x, 16));

const randomKey = (): Uint8Array => {
  for (;;) { const k = crypto.getRandomValues(new Uint8Array(32)); if (secp256k1.utils.isValidSecretKey(k)) return k; }
};
export const newKeys = (): WalletKeys => ({ node: randomKey(), ckb: randomKey() });

/** The 20-byte lock args of the standard CKB lock (secp256k1, blake160) for this key. */
export function lockArgs(secret: Uint8Array): string {
  const pub = secp256k1.getPublicKey(secret, true);
  return "0x" + toHex(blake2b(pub, { dkLen: 32, personalization: new TextEncoder().encode("ckb-default-hash") }).subarray(0, 20));
}

function polymod(v: number[]) {
  let c = 1;
  for (const x of v) {
    const t = c >>> 25;
    c = ((c & 0x1ffffff) << 5) ^ x;
    [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3].forEach((g, i) => { if ((t >>> i) & 1) c ^= g; });
  }
  return c >>> 0;
}
function bech32m(hrp: string, bytes: Uint8Array) {
  const data: number[] = [];
  let acc = 0, bits = 0;
  for (const b of bytes) {
    acc = ((acc << 8) | b) & 0xfff; bits += 8;
    while (bits >= 5) { bits -= 5; data.push((acc >> bits) & 31); }
  }
  if (bits) data.push((acc << (5 - bits)) & 31);
  const ex = [...hrp].map((c) => c.charCodeAt(0));
  const mod = (polymod([...ex.map((c) => c >> 5), 0, ...ex.map((c) => c & 31), ...data, 0, 0, 0, 0, 0, 0]) ^ 0x2bc830a3) >>> 0;
  const sum = [0, 1, 2, 3, 4, 5].map((i) => (mod >>> (5 * (5 - i))) & 31);
  return `${hrp}1${[...data, ...sum].map((d) => CHARS[d]).join("")}`;
}
/** The CKB testnet address (full format) for this key. */
export function ckbAddress(secret: Uint8Array, hrp = "ckt"): string {
  const bytes = new Uint8Array([0, ...fromHex(SECP_CODE_HASH), 1, ...fromHex(lockArgs(secret).slice(2))]);
  return bech32m(hrp, bytes);
}

// ---------- backup: both keys, sealed with a passphrase (PBKDF2-SHA256, 600,000 rounds, then AES-GCM) ----------
const PREFIX = "kofa-wallet-1.";
const ROUNDS = 600_000;
const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64 = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
async function keyFrom(passphrase: string, salt: Uint8Array) {
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(passphrase), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt: salt as BufferSource, iterations: ROUNDS }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}
export async function sealBackup(k: WalletKeys, passphrase: string): Promise<string> {
  if (passphrase.length < 10) throw new Error("Use a passphrase of at least 10 characters.");
  const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
  const plain = new Uint8Array([...k.node, ...k.ckb]);
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await keyFrom(passphrase, salt), plain));
  return PREFIX + b64(new Uint8Array([...salt, ...iv, ...sealed]));
}
export async function openBackup(text: string, passphrase: string): Promise<WalletKeys> {
  const t = text.trim();
  if (!t.startsWith(PREFIX)) throw new Error("That isn't a Kofa wallet backup.");
  let raw: Uint8Array;
  try { raw = unb64(t.slice(PREFIX.length)); } catch { throw new Error("That backup is damaged."); }
  if (raw.length !== 16 + 12 + 64 + 16) throw new Error("That backup is damaged.");
  let plain: Uint8Array;
  try {
    plain = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: raw.slice(16, 28) }, await keyFrom(passphrase, raw.slice(0, 16)), raw.slice(28)));
  } catch {
    throw new Error("Wrong passphrase, or the backup was changed.");
  }
  return { node: plain.slice(0, 32), ckb: plain.slice(32, 64) };
}
