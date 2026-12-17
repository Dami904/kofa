// What happens when nobody collects or cancels a lock before it runs out? Takes about 4 hours.
// The payer's node always adds at least 4 hours, and the receiving node gives up 2h40 before the end,
// so a 2h44 lock capped at 6h44 is given up after about 4h04.
import crypto from "node:crypto";
import { CKB, URLS, hex, rpc, sleep } from "./rpc.mjs";
const O = URLS.organizer, G = URLS.guest, t0 = Date.now(), MIN = 60_000;
const secret = crypto.randomBytes(32), hash = "0x" + crypto.createHash("sha256").update(secret).digest("hex");
const look = async () => {
  const tlc = (await rpc(G, "list_channels", {})).channels.flatMap((c) => c.pending_tlcs).find((t) => t.payment_hash === hash);
  return { invoice: (await rpc(O, "get_invoice", { payment_hash: hash })).status, payment: (await rpc(G, "get_payment", { payment_hash: hash })).status, lock: tlc ? Object.values(tlc.status)[0] : "gone", endsInMin: tlc ? Math.round((Number(tlc.expiry) - Date.now()) / MIN) : null };
};
const inv = await rpc(O, "new_invoice", { amount: hex(5n * CKB), currency: "Fibt", payment_hash: hash, hash_algorithm: "sha256", expiry: hex(60), final_expiry_delta: hex(164 * MIN) });
await rpc(G, "send_payment", { invoice: inv.invoice_address, tlc_expiry_limit: hex(164 * MIN + 4 * 60 * MIN) });
await sleep(3000);
let last = "", gone = false;
while (!gone) {
  const x = await look().catch((e) => ({ error: e.message })), s = JSON.stringify({ ...x, endsInMin: 0 });
  if (s !== last) { console.log(new Date().toISOString(), `${Math.round((Date.now() - t0) / MIN)} min`, JSON.stringify(x)); last = s; }
  gone = x.payment === "Failed" || Date.now() - t0 > 8 * 60 * MIN;
  await sleep(10_000);
}
const say = (p) => p.then(() => "ok", (e) => "refused: " + e.message);
if (process.argv[2] !== "cancel") { // "cancel" tests cancelling a dead lock the node was never given the secret for
  console.log("collect after it ended:", await say(rpc(O, "settle_invoice", { payment_hash: hash, payment_preimage: "0x" + secret.toString("hex") })));
  await sleep(5000); console.log("then", JSON.stringify(await look()));
}
console.log("cancel after it ended:", await say(rpc(O, "cancel_invoice", { payment_hash: hash })));
await sleep(3000); console.log("finally", JSON.stringify(await look()));
