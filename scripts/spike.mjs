// Step 1 of the plan: prove Fiber's hold payments behave as the design needs.
import crypto from "node:crypto";
import { CKB, URLS, fmt, hex, rpc, sleep, until, wallet } from "./rpc.mjs";
const O = URLS.organizer, G = URLS.guest;
const org = await wallet("organizer");

const ready = async () => (await rpc(G, "list_channels", { pubkey: org.pubkey })).channels.find((c) => c.state.state_name === "ChannelReady");
if (!(await ready())) {
  await rpc(G, "connect_peer", { address: "/ip4/127.0.0.1/tcp/8228", pubkey: undefined }).catch(async () => {
    const line = (await import("node:fs")).readFileSync("organizer.log", "utf8").match(/\/ip4\/127\.0\.0\.1\/tcp\/8228\/p2p\/\w+/)[0];
    await rpc(G, "connect_peer", { address: line });
  });
  await sleep(2000);
  const open = (await rpc(G, "list_channels", { pubkey: org.pubkey })).channels;
  if (!open.length) await rpc(G, "open_channel", { pubkey: org.pubkey, funding_amount: hex(499n * CKB), public: true });
  console.log("Opening the channel...");
  await until("channel ready", ready, 600_000, 5000);
  await sleep(5000);
}
const bal = async () => { const c = await ready(); return { local: BigInt(c.local_balance), offered: BigInt(c.offered_tlc_balance), remote: BigInt(c.remote_balance) }; };
const status = async (h) => (await rpc(O, "get_invoice", { payment_hash: h })).status;
const pay = async (h) => (await rpc(G, "get_payment", { payment_hash: h })).status;
const PRICE = 5n * CKB, DAY = 86_400_000;

async function lock({ expiry = 600, days = 2 } = {}) {
  const secret = crypto.randomBytes(32);
  const hash = "0x" + crypto.createHash("sha256").update(secret).digest("hex");
  const inv = await rpc(O, "new_invoice", { amount: hex(PRICE), currency: "Fibt", description: "Kofa test", payment_hash: hash, hash_algorithm: "sha256", expiry: hex(expiry), final_expiry_delta: hex(days * DAY) });
  await rpc(G, "send_payment", { invoice: inv.invoice_address });
  await until("money locked", async () => (await status(hash)) === "Received");
  return { hash, secret: "0x" + secret.toString("hex") };
}
const settle = async (t) => {
  await rpc(O, "settle_invoice", { payment_hash: t.hash, payment_preimage: t.secret });
  await until("organizer paid", async () => (await status(t.hash)) === "Paid");
  await until("guest success", async () => (await pay(t.hash)) === "Success");
};
const ok = (c, m) => { if (!c) throw new Error(m); };
const only = process.argv[2];
async function test(id, name, fn) {
  if (only && only !== id) return;
  try { await fn(); console.log(`PASS ${id} ${name}`); } catch (e) { console.log(`FAIL ${id} ${name}: ${e.message}`); process.exitCode = 1; }
}

await test("1", "normal payment", async () => {
  const inv = await rpc(O, "new_invoice", { amount: hex(PRICE), currency: "Fibt", description: "normal", expiry: hex(600), hash_algorithm: "sha256" });
  const h = inv.invoice.data.payment_hash, b = await bal();
  await rpc(G, "send_payment", { invoice: inv.invoice_address });
  await until("paid", async () => (await status(h)) === "Paid");
  await until("balance moved", async () => (await bal()).local === b.local - PRICE);
});
await test("2", "lock with the phone's secret, then collect", async () => {
  const b = await bal(), t = await lock(), mid = await bal();
  ok(mid.remote === b.remote, "organizer was paid before the scan");
  const wrong = await rpc(O, "settle_invoice", { payment_hash: t.hash, payment_preimage: "0x" + "11".repeat(32) }).then(() => true, () => false);
  ok(!wrong, "a wrong secret was accepted");
  await settle(t);
  await until("organizer balance up", async () => (await bal()).remote === b.remote + PRICE);
  const twice = await rpc(O, "settle_invoice", { payment_hash: t.hash, payment_preimage: t.secret }).then(() => true, () => false);
  ok(!twice, "collected twice");
});
await test("3", "lock, then cancel and return the money", async () => {
  const b = await bal(), t = await lock();
  await rpc(O, "cancel_invoice", { payment_hash: t.hash });
  await until("guest payment failed", async () => (await pay(t.hash)) === "Failed");
  await until("guest balance restored", async () => { const n = await bal(); return n.local === b.local && n.remote === b.remote; });
});
await test("4", "collect after the invoice's own time has passed", async () => {
  const t = await lock({ expiry: 30 });
  await sleep(60_000);
  ok((await status(t.hash)) === "Received", `status became ${await status(t.hash)}`);
  await settle(t);
});
const b = await bal();
console.log(`Guest can spend ${fmt(b.local)}; organizer can receive ${fmt(b.local)} and holds ${fmt(b.remote)}`);
