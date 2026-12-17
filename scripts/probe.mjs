// Measures node behaviour that the server depends on. Results are written up in docs/API_NOTES.md.
import crypto from "node:crypto";
import { CKB, URLS, hex, rpc, sleep } from "./rpc.mjs";
const O = URLS.organizer, G = URLS.guest;
const say = (p) => p.then((r) => "ok " + JSON.stringify(r)?.slice(0, 60), (e) => "refused: " + e.message);
const st = async (h) => (await rpc(O, "get_invoice", { payment_hash: h })).status;
const make = async (expiry) => {
  const s = crypto.randomBytes(32), hash = "0x" + crypto.createHash("sha256").update(s).digest("hex");
  const i = await rpc(O, "new_invoice", { amount: hex(CKB), currency: "Fibt", payment_hash: hash, hash_algorithm: "sha256", expiry: hex(expiry), final_expiry_delta: hex(21_600_000) });
  return { hash, secret: "0x" + s.toString("hex"), invoice: i.invoice_address };
};
const a = await make(5);
console.log("unpaid, fresh:", await st(a.hash));
await sleep(8000);
console.log("unpaid, past expiry:", await st(a.hash));
console.log("pay after expiry:", await say(rpc(G, "send_payment", { invoice: a.invoice })));
console.log("cancel expired:", await say(rpc(O, "cancel_invoice", { payment_hash: a.hash })), "->", await st(a.hash));
const b = await make(300);
console.log("pay twice at once:", await Promise.all([1, 2].map(() => say(rpc(G, "send_payment", { invoice: b.invoice })))));
await sleep(3000);
console.log("status:", await st(b.hash), "| pay again while locked:", await say(rpc(G, "send_payment", { invoice: b.invoice })));
const ch = async () => { const c = (await rpc(O, "list_channels", {})).channels[0]; return Number(c.received_tlc_balance) / 1e8; };
console.log("locked CKB (should be 1):", await ch());
console.log("settle twice at once:", await Promise.all([1, 2].map(() => say(rpc(O, "settle_invoice", { payment_hash: b.hash, payment_preimage: b.secret })))), "right after:", await st(b.hash));
await sleep(1500);
console.log("then:", await st(b.hash), "| pay after paid:", await say(rpc(G, "send_payment", { invoice: b.invoice })));
const nope = "0x" + "33".repeat(32);
console.log("unknown hash cancel:", await say(rpc(O, "cancel_invoice", { payment_hash: nope })), "| settle:", await say(rpc(O, "settle_invoice", { payment_hash: nope, payment_preimage: nope })));
