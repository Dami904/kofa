// Long locks. "start" makes two real 12-day locks and leaves them; "check" looks at them; "finish" collects one
// and cancels the other. Their secrets are kept in data/ (never in git).
import crypto from "node:crypto";
import fs from "node:fs";
import { CKB, URLS, hex, rpc, sleep, until } from "./rpc.mjs";
const O = URLS.organizer, G = URLS.guest, file = "data/long-locks.json", what = process.argv[2];
const status = async (h) => (await rpc(O, "get_invoice", { payment_hash: h })).status;
const payment = async (h) => (await rpc(G, "get_payment", { payment_hash: h })).status;
if (what === "start") {
  if (fs.existsSync(file)) throw new Error("Already started. Use check or finish.");
  const locks = [];
  for (const plan of ["collect", "cancel"]) {
    const s = crypto.randomBytes(32), hash = "0x" + crypto.createHash("sha256").update(s).digest("hex");
    locks.push({ plan, hash, secret: "0x" + s.toString("hex"), at: Date.now() });
    fs.writeFileSync(file, JSON.stringify(locks), { mode: 0o600 }); // saved before any money moves
    const i = await rpc(O, "new_invoice", { amount: hex(5n * CKB), currency: "Fibt", payment_hash: hash, hash_algorithm: "sha256", expiry: hex(600), final_expiry_delta: hex(12 * 86_400_000) });
    await rpc(G, "send_payment", { invoice: i.invoice_address });
    await until("locked", async () => (await status(hash)) === "Received");
  }
}
const locks = JSON.parse(fs.readFileSync(file, "utf8"));
for (const l of locks) console.log(`${l.plan}: locked for ${((Date.now() - l.at) / 3_600_000).toFixed(1)} h, invoice ${await status(l.hash)}, payment ${await payment(l.hash)}`);
if (what === "finish") {
  const [c, x] = locks;
  await rpc(O, "settle_invoice", { payment_hash: c.hash, payment_preimage: c.secret });
  await rpc(O, "cancel_invoice", { payment_hash: x.hash });
  await until("collected", async () => (await status(c.hash)) === "Paid" && (await payment(c.hash)) === "Success");
  await until("returned", async () => (await payment(x.hash)) === "Failed");
  await sleep(500);
  fs.renameSync(file, `data/long-locks-done-${Date.now()}.json`);
  console.log("PASS long locks: one collected, one returned");
}
