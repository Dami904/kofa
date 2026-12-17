// CKB testnet address (RFC 21 full format, bech32m) for a secp256k1 key.
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { blake2b } from "@noble/hashes/blake2.js";

const SECP_CODE_HASH = "9bd7e06f3ecf4be0f2fcd2188b23f1b9fcc88e5d4b65a8637b17723bbda3cce8";
const CHARS = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
const polymod = (v) => {
  let c = 1;
  for (const x of v) {
    const t = c >>> 25;
    c = ((c & 0x1ffffff) << 5) ^ x;
    [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3].forEach((g, i) => { if ((t >>> i) & 1) c ^= g; });
  }
  return c >>> 0;
};
function bech32m(hrp, bytes) {
  const data = [];
  let acc = 0, bits = 0;
  for (const b of bytes) {
    acc = ((acc << 8) | b) & 0xfff; bits += 8;
    while (bits >= 5) { bits -= 5; data.push((acc >> bits) & 31); }
  }
  if (bits) data.push((acc << (5 - bits)) & 31);
  const ex = [...hrp].map((c) => c.charCodeAt(0));
  const pre = [...ex.map((c) => c >> 5), 0, ...ex.map((c) => c & 31), ...data];
  const mod = (polymod([...pre, 0, 0, 0, 0, 0, 0]) ^ 0x2bc830a3) >>> 0;
  const sum = [0, 1, 2, 3, 4, 5].map((i) => (mod >>> (5 * (5 - i))) & 31);
  return `${hrp}1${[...data, ...sum].map((d) => CHARS[d]).join("")}`;
}
export const addressFromHash = (hash, hrp = "ckt") =>
  bech32m(hrp, Buffer.concat([Buffer.from([0]), Buffer.from(SECP_CODE_HASH, "hex"), Buffer.from([1]), hash]));
export function lockArg(secret) {
  const pub = secp256k1.getPublicKey(Uint8Array.from(secret), true);
  return Buffer.from(blake2b(pub, { dkLen: 32, personalization: new TextEncoder().encode("ckb-default-hash") })).subarray(0, 20);
}
export const addressFromSecret = (secret) => addressFromHash(lockArg(secret));
