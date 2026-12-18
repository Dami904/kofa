// An AI agent buying a Kofa ticket for its person, end to end, with its own Fiber node (here: the local guest node).
// Needs a running Kofa and a funded Fiber node, so it's a live: script. Usage:
//   pnpm live:agent <event-slug> [base url, default http://127.0.0.1:8787] [invite code]
import crypto from "node:crypto";
import { rpc, sleep, URLS } from "./rpc.mjs";
import { ticketKeys, toB64 } from "../shared/ticket.ts";

const [slug, base = "http://127.0.0.1:8787", invite] = process.argv.slice(2);
if (!slug) throw new Error("Usage: pnpm live:agent <event-slug> [base url] [invite code]");

// The agent makes the ticket key itself. Kofa sees only the hash and the public key.
const seed = crypto.randomBytes(32), keys = ticketKeys(seed);
const body = JSON.stringify({ pubkey: keys.pubkey, hash: keys.hash, device: `agent-demo-${crypto.randomUUID()}`, ...(invite ? { invite } : {}) });
const buy = () => fetch(`${base}/api/events/${slug}/buy`, { method: "POST", headers: { "content-type": "application/json" }, body });

let r = await buy();
console.log("1. asked to buy:", r.status);
while (r.status === 202) { await sleep(2000); r = await buy(); }
if (r.status !== 402) throw new Error(`expected 402, got ${r.status}: ${await r.text()}`);
const need = (await r.json()) as { accepts: { maxAmountRequired: string; asset: string; extra: { invoice: string; paymentHash: string; deposit?: { invoice: string | null; amount: string } } }[] };
const req = need.accepts[0];
console.log(`2. 402 payment required: ${Number(req.maxAmountRequired) / 1e8} ${req.asset}, hash ${req.extra.paymentHash.slice(0, 18)}…`);

// Paying is the agent's own node's job. A lost answer is not a reason to pay again: Fiber refuses a second
// payment for the same invoice ("Payment session already exists"), and the next step only asks.
// A deposit event names a second invoice: both are needed, and both return if only one arrives in time.
for (const [what, invoice] of [["ticket", req.extra.invoice], ["deposit", req.extra.deposit?.invoice]] as const) {
  if (!invoice) continue;
  try {
    const p = await rpc(URLS.guest, "send_payment", { invoice });
    console.log(`3. paid the ${what} from the agent's node:`, p.status);
  } catch (e) {
    console.log(`3. send_payment for the ${what} answered:`, (e as Error).message, "(checking with Kofa instead)");
  }
}

for (let i = 0; i < 30; i++) {
  r = await buy();
  if (r.status === 200) break;
  await sleep(2000);
}
if (r.status !== 200) throw new Error(`no ticket yet (${r.status}); run again later with the same key to check, never pay twice`);
const t = (await r.json()) as { ticket: { id: string; url: string; status: string } };
console.log(`4. ticket ${t.ticket.id}: ${t.ticket.status}`);
// The link with the seed is the ticket: printed for the person, never sent to Kofa.
console.log(`5. give this private link to your person:\n   ${base}${t.ticket.url}#${toB64(seed)}`);
