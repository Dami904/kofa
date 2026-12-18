// Test 8: what the organizer's node does when it pays an invoice out (a withdrawal). Local nodes, test coins only.
// The guest's node plays the organizer's own wallet and makes the invoice.
import crypto from "node:crypto";
import { CKB, URLS, hex, rpc, sleep } from "./rpc.mjs";
const O = URLS.organizer, G = URLS.guest;
const show = (label, v) => console.log(label.padEnd(34), typeof v === "string" ? v : JSON.stringify(v).slice(0, 400));
const tryIt = (u, m, p) => rpc(u, m, p).then((r) => r, (e) => "ERROR " + e.message.slice(0, 220));
const make = async (amount, expiry = 600) => (await rpc(G, "new_invoice", { amount: hex(amount), currency: "Fibt", description: "Kofa payout test", payment_preimage: "0x" + crypto.randomBytes(32).toString("hex"), hash_algorithm: "sha256", expiry: hex(expiry) })).invoice_address;
const parsed = await rpc(O, "parse_invoice", { invoice: await make(1n * CKB) });
show("parse_invoice", parsed);
const inv = await make(1n * CKB), hash = parsed && (await rpc(O, "parse_invoice", { invoice: inv })).invoice.data.payment_hash;
show("get_payment before sending", await tryIt(O, "get_payment", { payment_hash: hash }));
const t0 = Date.now();
show("send_payment answer", await tryIt(O, "send_payment", { invoice: inv, max_fee_amount: hex(CKB / 100n) }));
show("send_payment again (same invoice)", await tryIt(O, "send_payment", { invoice: inv, max_fee_amount: hex(CKB / 100n) }));
for (let i = 0; i < 20; i++) { const p = await rpc(O, "get_payment", { payment_hash: hash }); if (p.status === "Success" || p.status === "Failed") { show(`get_payment after ${Date.now() - t0} ms`, { status: p.status, fee: p.fee, failed_error: p.failed_error }); break; } await sleep(250); }
show("send_payment after success", await tryIt(O, "send_payment", { invoice: inv }));
show("guest's invoice status", (await rpc(G, "get_invoice", { payment_hash: hash })).status);
const me = await make(1n * CKB); const own = await rpc(O, "new_invoice", { amount: hex(CKB), currency: "Fibt", description: "self", payment_preimage: "0x" + crypto.randomBytes(32).toString("hex"), hash_algorithm: "sha256", expiry: hex(600) });
show("paying an invoice of our own node", await tryIt(O, "send_payment", { invoice: own.invoice_address }));
show("paying too much (100000 CKB)", await tryIt(O, "send_payment", { invoice: await make(100000n * CKB) }));
const late = await make(1n * CKB, 1); await sleep(2500);
show("paying an expired invoice", await tryIt(O, "send_payment", { invoice: late }));
show("garbage invoice", await tryIt(O, "parse_invoice", { invoice: "fibt1nonsense" }));
show("send_payment dry_run", await tryIt(O, "send_payment", { invoice: me, dry_run: true }));
void me;
