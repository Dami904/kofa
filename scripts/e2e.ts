// Real run against the local server and two Fiber testnet nodes.
import crypto from "node:crypto";
import { gateCode, returnCode, ticketKeys } from "../shared/ticket.ts";
const base = process.env.BASE ?? "http://127.0.0.1:8787/api";
const api = async (m: string, p: string, b?: unknown, h: Record<string, string> = {}) => {
  const r = await fetch(base + p, { method: m, headers: { "content-type": "application/json", ...h }, body: b ? JSON.stringify(b) : undefined });
  const j = await r.json();
  if (!r.ok) throw new Error(`${p}: ${j.message}`);
  return j;
};
const until = async <T>(what: string, fn: () => Promise<T | false>, ms = 30_000): Promise<T> => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 300))) { const v = await fn(); if (v) return v as T; }
  throw new Error("timed out: " + what);
};
const bal = () => api("GET", "/demo/balances");
const show = async (l: string) => { const b = await bal(); console.log(`${l.padEnd(34)} guest ${b.guestCkb}  locked ${b.lockedCkb}  organizer ${b.organizerCkb}`); return b; };
const expect = (ok: boolean, what: string) => { if (!ok) throw new Error("WRONG: " + what); };
async function make(mode: string) {
  const { event, adminKey } = await api("POST", "/events", { title: `Test run ${mode}`, venue: "Lab", organizer: "Kofa", startsAt: Date.now() + 3_600_000, endsAt: Date.now() + 7_200_000, priceCkb: 5, capacity: 5, mode, listed: false });
  const gate = await api("POST", `/events/${event.slug}/gates`, { label: "Main" }, { "x-admin-key": adminKey });
  return { slug: event.slug, adminKey, gate: gate.key };
}
async function buy(slug: string) {
  const k = ticketKeys(crypto.randomBytes(32));
  let o = await api("POST", `/events/${slug}/orders`, { pubkey: k.pubkey, hash: k.hash, device: crypto.randomUUID() });
  const t0 = Date.now();
  await api("POST", `/orders/${o.id}/demo-pay`);
  o = await until("ticket", async () => { const x = await api("GET", `/orders/${o.id}`); return x.ticketId && x; });
  return { k, ticketId: o.ticketId as string, ms: Date.now() - t0 };
}

const start = await show("start");
const door = await make("door"), a = await buy(door.slug);
const locked = await show(`paid, ticket after ${a.ms}ms`);
expect(locked.organizerCkb === start.organizerCkb && locked.lockedCkb === start.lockedCkb + 5, "money should be locked, not paid");
const scan = (g: string, code: string) => api("POST", "/gate/scan", { code }, { "x-gate-key": g });
const code = gateCode(a.ticketId, a.k.signKey, a.k.secret, Date.now());
console.log("scan 1:", JSON.stringify(await scan(door.gate, code)));
console.log("scan 2:", JSON.stringify(await scan(door.gate, code)));
const after = await until("organizer paid", async () => { const b = await bal(); return b.organizerCkb === start.organizerCkb + 5 && b; });
await show("after the scan");
expect(after.guestCkb === start.guestCkb - 5, "guest should be 5 CKB down");

const second = await make("door"); await buy(second.slug);
await show("second event, paid");
console.log("cancelled, locks returned:", (await api("POST", `/events/${second.slug}/cancel`, {}, { "x-admin-key": second.adminKey })).released);
await until("refund", async () => (await bal()).guestCkb === after.guestCkb);
await show("after cancelling");

const back = await make("door"), h = await buy(back.slug);
await show("third event, paid");
await api("POST", `/tickets/${h.ticketId}/return`, returnCode(h.ticketId, h.k.signKey, Date.now()));
await until("hand back", async () => (await bal()).guestCkb === after.guestCkb);
await show("ticket handed back");
expect((await api("GET", `/events/${back.slug}`)).left === 5, "the seat should be on sale again");
expect((await scan(back.gate, gateCode(h.ticketId, h.k.signKey, h.k.secret, Date.now()))).result === "invalid", "a handed-back ticket should not work");

const now = await make("now"); await buy(now.slug);
await until("pay now settled", async () => (await bal()).organizerCkb === after.organizerCkb + 5);
await show("pay-now ticket bought");
// The organizer withdraws the scanned ticket's 5 CKB to an invoice from another wallet (here the guest node).
const { rpc, URLS } = await import("./rpc.mjs");
const admin = await api("GET", `/events/${door.slug}/admin`, undefined, { "x-admin-key": door.adminKey });
console.log("payable after the scan:", admin.payable);
expect(admin.payable === 500_000_000, "the scanned ticket should be payable");
const inv = await rpc(URLS.guest, "new_invoice", { amount: "0x" + (400_000_000).toString(16), currency: "Fibt", description: "kofa e2e payout", expiry: "0xe10" });
const p0 = await api("POST", `/events/${door.slug}/payouts`, { invoice: inv.invoice_address }, { "x-admin-key": door.adminKey });
console.log("payout:", p0.status ?? p0.payout?.status);
const paid = await until("payout paid", async () => {
  const a = await api("GET", `/events/${door.slug}/admin`, undefined, { "x-admin-key": door.adminKey });
  return a.payouts.find((x: { status: string }) => x.status === "paid") ?? false;
}, 60_000);
console.log("payout paid, fee", paid.feeCkb, "CKB");
const twice = await api("POST", `/events/${door.slug}/payouts`, { invoice: inv.invoice_address }, { "x-admin-key": door.adminKey });
const all = (await api("GET", `/events/${door.slug}/admin`, undefined, { "x-admin-key": door.adminKey })).payouts;
console.log("same invoice again gives the same payout:", twice.id === p0.id, "| payouts:", all.length);
expect(twice.id === p0.id && all.length === 1, "the same invoice must never pay twice");
console.log("PASS end to end on Fiber testnet");
