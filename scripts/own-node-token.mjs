// For an organizer who wants ticket money to go to their own Fiber node.
// Makes a signing key for your node (kept in the file you name, default ./kofa-node-key) and a limited token for Kofa:
// it can make, read, collect and cancel invoices and read channels. It can't send money or change channels.
//   pnpm token:own-node [key file]
// Then start your node with RPC_BISCUIT_PUBLIC_KEY set to the public key printed below, and give Kofa the token.
import crypto from "node:crypto";
import fs from "node:fs";
import { Biscuit, PrivateKey, SignatureAlgorithm } from "@biscuit-auth/biscuit-wasm";

const file = process.argv[2] ?? "kofa-node-key";
if (!fs.existsSync(file)) fs.writeFileSync(file, crypto.randomBytes(32).toString("hex"), { mode: 0o600, flag: "wx" });
const key = PrivateKey.fromBytes(Buffer.from(fs.readFileSync(file, "utf8").trim(), "hex"), SignatureAlgorithm.Ed25519);
const b = Biscuit.builder();
b.addCode(['read("invoices");', 'write("invoices");', 'read("channels");'].join("\n"));
console.log(`Your node's key is in ${file}. Keep it private; anyone with it can make tokens for your node.\n`);
console.log("1. Start your Fiber node with:");
console.log(`   RPC_BISCUIT_PUBLIC_KEY=${key.getPublicKey().toString()}\n`);
console.log("2. Paste this token into Kofa (it can only handle invoices, never send):");
console.log(`   ${b.build(key).toBase64()}`);
