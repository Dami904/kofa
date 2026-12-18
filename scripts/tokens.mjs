// Access tokens for our Fiber nodes. Each node has a signing key in fiber/nodes/<name>/token-key (never in git)
// and only accepts tokens signed with it.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Biscuit, PrivateKey, SignatureAlgorithm } from "@biscuit-auth/biscuit-wasm";

function signingKey(name) {
  // Read when used, not when imported: the hosted start sets FIBER_HOME after its imports run.
  const nodes = path.join(path.resolve(process.env.FIBER_HOME ?? path.join(import.meta.dirname, "../fiber")), "nodes");
  const file = path.join(nodes, name, "token-key");
  if (!fs.existsSync(file)) {
    fs.mkdirSync(path.dirname(file), { recursive: true }); // a fresh clone has no node folder yet
    try {
      fs.writeFileSync(file, crypto.randomBytes(32).toString("hex"), { mode: 0o600, flag: "wx", flush: true });
    } catch (e) {
      if (e.code !== "EEXIST") throw e; // another process made it first; use theirs
    }
  }
  return PrivateKey.fromBytes(Buffer.from(fs.readFileSync(file, "utf8"), "hex"), SignatureAlgorithm.Ed25519);
}
export const publicKey = (name) => signingKey(name).getPublicKey().toString();

/** What each token may do. Anything not listed is refused by the node. */
export const RIGHTS = {
  // The server's token for the organizer's node: make, read, collect and cancel invoices. It can't send money or touch channels.
  organizer: ['read("invoices")', 'write("invoices")', 'read("channels")'],
  // Payouts to organizers: send a payment and check on it, nothing else. Kept apart so the server's everyday key still can't send.
  payout: ['write("payments")', 'read("payments")'],
  // The demo wallet has to pay, so its token can.
  guest: ['write("payments")', 'read("channels")', 'read("peers")', 'write("peers")', 'read("node")'],
};
const ALL = ["invoices", "payments", "channels", "peers", "node", "graph"].flatMap((r) => [`read("${r}")`, `write("${r}")`]);

/** The key a token is signed with is the node's: the payout token belongs to the organizer's node. */
const NODE = { payout: "organizer" };
export function mint(name, rights, minutes) {
  name = NODE[name] ?? name;
  const b = Biscuit.builder();
  b.addCode(rights.map((r) => `${r};`).join("\n"));
  if (minutes !== undefined) b.addCode(`check if time($t), $t <= ${new Date(Date.now() + minutes * 60_000).toISOString().replace(/\.\d+Z/, "Z")};`);
  return b.build(signingKey(name)).toBase64();
}
/** Short-lived full access, for our own command-line scripts only. */
export const ownerToken = (name) => mint(name, ALL, 60);

if (import.meta.main) {
  // Writes the server's two limited tokens into .env, keeping any other lines.
  const file = path.resolve(import.meta.dirname, "../.env");
  const keep = fs.existsSync(file) ? fs.readFileSync(file, "utf8").split(/\r?\n/).filter((l) => l && !/^(ORGANIZER|GUEST|PAYOUT)_TOKEN=/.test(l)) : [];
  fs.writeFileSync(file, [...keep, `ORGANIZER_TOKEN=${mint("organizer", RIGHTS.organizer)}`, `GUEST_TOKEN=${mint("guest", RIGHTS.guest)}`, `PAYOUT_TOKEN=${mint("payout", RIGHTS.payout)}`, ""].join("\n"), { mode: 0o600 });
  console.log("Saved the server's three tokens in .env");
}
