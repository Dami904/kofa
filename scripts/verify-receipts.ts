// Checks Kofa's public receipts without trusting its web page: every signature, every digest, nothing missing.
//   pnpm verify:receipts [base url, default https://kofa-tickets.vercel.app] [digest you saved earlier]
// Read-only: it only reads the public list.
import { checkReceipts, GENESIS, type Receipt } from "../shared/receipt.ts";

const [base = "https://kofa-tickets.vercel.app", saved] = process.argv.slice(2);
const all: Receipt[] = [];
let keys: { key: string; pqKey: string } | null = null;
for (let after = 0; ; ) {
  const r = await fetch(`${base}/api/receipts?after=${after}`);
  if (!r.ok) throw new Error(`receipts: HTTP ${r.status}`);
  const j = (await r.json()) as { key: string; pqKey: string; receipts: Receipt[] };
  if (keys && (j.key !== keys.key || j.pqKey !== keys.pqKey)) throw new Error("the receipt keys changed while reading");
  keys = { key: j.key, pqKey: j.pqKey };
  all.push(...j.receipts);
  if (j.receipts.length < 200) break;
  after = j.receipts.at(-1)!.seq;
}
if (!keys) throw new Error("no answer");
const c = checkReceipts(keys, all, GENESIS);
if (!c.ok) { console.error(`NOT OK: receipt ${c.seq}: ${c.why}`); process.exit(1); }
console.log(`OK: ${all.length} receipts, each signed twice by Kofa (ed25519 ${keys.key.slice(0, 16)}…, post-quantum ML-DSA-65 ${keys.pqKey.slice(0, 16)}…), none missing or changed.`);
console.log("This trusts the keys the site sends. To catch a site that swapped keys and re-signed everything, keep the digest below and pass it next time.");
console.log(`Latest digest: ${c.head}  (save it; pass it next time to check history wasn't rewritten)`);
if (saved && saved !== GENESIS && !all.some((r) => r.digest === saved)) { console.error("NOT OK: the digest you saved is no longer in the history."); process.exit(1); }
if (saved) console.log("The digest you saved is still in the history.");
