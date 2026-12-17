// Test 6: hold payments that cross Fiber's public testnet nodes instead of our own direct channel.
// guest -> CkbaNode-2 ("bracer") -> CkbaNode-1 ("bottle") -> organizer. Costs test coins only.
import crypto from "node:crypto";
import { CKB, URLS, hex, rpc, sleep, until } from "./rpc.mjs";
const VIA = {
  guest: "0291a6576bd5a94bd74b27080a48340875338fff9f6d6361fe6b8db8d0d1912fcc",
  organizer: "02b6d4e3ab86a2ca2fad6fae0ecb2e1e559e0b911939872a90abdda6d20302be71",
};
const O = URLS.organizer, G = URLS.guest, DAY = 86_400_000;
const chan = async (u, pubkey) => (await rpc(u, "list_channels", { pubkey })).channels.find((c) => c.state.state_name === "ChannelReady");
for (const [name, pubkey] of Object.entries(VIA)) {
  const u = URLS[name];
  await rpc(u, "connect_peer", { pubkey }).catch(() => {});
  await sleep(3000);
  if (!(await rpc(u, "list_channels", { pubkey })).channels.length) await rpc(u, "open_channel", { pubkey, funding_amount: hex(500n * CKB), public: true });
}
await until("both channels ready", async () => (await chan(G, VIA.guest)) && (await chan(O, VIA.organizer)), 900_000, 5000);
const org = (await rpc(O, "node_info")).pubkey, me = (await rpc(G, "node_info")).pubkey;
const direct = await chan(G, org), back = await chan(O, me);
const inbound = async () => { const c = await chan(O, VIA.organizer); return { mine: BigInt(c.local_balance), coming: BigInt(c.received_tlc_balance) }; };
const directNow = async () => { const c = await chan(G, org); return c.local_balance + c.offered_tlc_balance; };
const status = async (h) => (await rpc(O, "get_invoice", { payment_hash: h })).status;
const make = async (lockMs) => {
  const s = crypto.randomBytes(32), hash = "0x" + crypto.createHash("sha256").update(s).digest("hex");
  const i = await rpc(O, "new_invoice", { amount: hex(5n * CKB), currency: "Fibt", description: "Public route test", payment_hash: hash, hash_algorithm: "sha256", expiry: hex(600), final_expiry_delta: hex(lockMs) });
  return { hash, secret: "0x" + s.toString("hex"), invoice: i.invoice_address };
};
const ok = (c, m) => { if (!c) throw new Error(m); };
const lock = async (t) => {
  const at = Date.now();
  await until("route found", () => rpc(G, "send_payment", { invoice: t.invoice }).then((p) => p, (e) => (console.log("  ", e.message.slice(0, 140)), false)), 300_000, 10_000);
  await until("locked", async () => (await status(t.hash)) === "Received", 60_000, 250);
  const p = await rpc(G, "get_payment", { payment_hash: t.hash });
  return { ms: Date.now() - at, fee: Number(p.fee) / 1e8 };
};
// Switch our direct channel off so the payment has to use the public network. Always switched back on.
await rpc(G, "update_channel", { channel_id: direct.channel_id, enabled: false });
await rpc(O, "update_channel", { channel_id: back.channel_id, enabled: false });
try {
  await sleep(3000);
  const d = await directNow(), b = await inbound();
  const one = await make(2 * DAY), l = await lock(one), mid = await inbound();
  console.log(`locked across the public nodes in ${l.ms} ms, fee ${l.fee} CKB`);
  ok((await directNow()) === d, "it used our direct channel");
  ok(mid.coming === b.coming + 5n * CKB && mid.mine === b.mine, "money not locked on the public channel");
  await rpc(O, "settle_invoice", { payment_hash: one.hash, payment_preimage: one.secret });
  await until("guest sees success", async () => (await rpc(G, "get_payment", { payment_hash: one.hash })).status === "Success");
  await until("organizer has it", async () => (await inbound()).mine === b.mine + 5n * CKB);
  console.log("PASS 6a lock and collect across public nodes");
  await until("first payment fully settled", async () => BigInt((await chan(G, VIA.guest)).offered_tlc_balance) === 0n);
  const guestBefore = BigInt((await chan(G, VIA.guest)).local_balance);
  const two = await make(2 * DAY); await lock(two);
  await rpc(O, "cancel_invoice", { payment_hash: two.hash });
  await until("guest sees it failed", async () => (await rpc(G, "get_payment", { payment_hash: two.hash })).status === "Failed");
  await until("all of it came back, fee too", async () => { const c = await chan(G, VIA.guest); return BigInt(c.local_balance) === guestBefore && BigInt(c.offered_tlc_balance) === 0n; });
  console.log("PASS 6b lock and cancel: guest got everything back, fee included");
  for (const days of [12, 12.5, 13, 13.5]) {
    const t = await make(days * DAY);
    console.log(`  ${days}-day lock, practice run:`, await rpc(G, "send_payment", { invoice: t.invoice, dry_run: true }).then((p) => `route found, fee ${Number(p.fee) / 1e8}`, (e) => "no: " + e.message.slice(0, 160)));
    await rpc(O, "cancel_invoice", { payment_hash: t.hash });
  }
} finally {
  await rpc(G, "update_channel", { channel_id: direct.channel_id, enabled: true });
  await rpc(O, "update_channel", { channel_id: back.channel_id, enabled: true });
  console.log("direct channel switched back on");
}
