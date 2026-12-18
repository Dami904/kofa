import { ASSETS } from "../shared/asset.ts";
import { createHash, timingSafeEqual } from "node:crypto";
import { Hono, type Context } from "hono";
import { z } from "zod";
import { Kofa, Refusal } from "./core.ts";
import type { EventRow, PayoutRow } from "./db.ts";
import type { DemoWallet } from "./demo.ts";
import { HUB_MIN_CKB, hubAddress, peerIdOf, type HopHint } from "./hub.ts";
import { log } from "./log.ts";
import { ticketCheck } from "../shared/ticket.ts";

const CKB = 100_000_000;
const Key = z.string().regex(/^[\w-]{32,128}$/).optional();
const NewEvent = z.object({
  adminKey: Key,
  title: z.string().trim().min(3, "Give the event a name (3 letters or more).").max(80),
  description: z.string().trim().max(1200).default(""),
  venue: z.string().trim().min(2, "Say where it is.").max(120),
  organizer: z.string().trim().min(2, "Say who is organizing.").max(60),
  startsAt: z.number().int().positive(),
  endsAt: z.number().int().positive(),
  /** The price in whole coins of `asset` (CKB unless it says RUSD). */
  priceCkb: z.number().min(0.01, "The lowest price is 0.01.").max(100_000),
  asset: z.enum(ASSETS, "Choose CKB or RUSD.").default("CKB"),
  capacity: z.number().int().min(1).max(10_000),
  perDevice: z.number().int().min(1).max(10).default(2),
  mode: z.enum(["door", "now"]).default("door"),
  listed: z.boolean().default(true),
  drawAt: z.number().int().positive().optional(),
});
const NewOrder = z.object({
  pubkey: z.string().regex(/^[0-9a-f]{64}$/),
  hash: z.string().regex(/^0x[0-9a-f]{64}$/).optional(),
  device: z.string().min(16).max(80),
});

async function body<T>(c: Context, schema: z.ZodType<T>): Promise<T> {
  const r = schema.safeParse(await c.req.json().catch(() => null));
  if (!r.success) throw new Refusal("invalid", r.error.issues[0]?.message ?? "Please check the form.", 400);
  return r.data;
}

const digest = (s: string) => createHash("sha256").update(s).digest();
/**
 * Who is asking, for the limits on tries. `x-real-ip` is the address our own host saw (Railway sets it itself; its
 * `x-forwarded-for` is different on every request). When the website on Vercel passes a request on, that address is
 * Vercel's, so its private key lets it name the real visitor instead. Vercel overwrites whatever visitors send.
 */
function visitor(c: Context, opts: { trustProxy?: boolean; proxyKey?: string }) {
  const key = c.req.header("x-kofa-proxy");
  if (opts.proxyKey && key && timingSafeEqual(digest(key), digest(opts.proxyKey))) {
    const named = (c.req.header("x-vercel-forwarded-for") ?? c.req.header("x-forwarded-for"))?.split(",")[0]?.trim();
    if (named) return named;
  }
  return (opts.trustProxy && c.req.header("x-real-ip")) || (c.env as { incoming?: { socket?: { remoteAddress?: string } } })?.incoming?.socket?.remoteAddress || "local";
}

export function buildApi(app: Kofa, opts: { demo?: DemoWallet | null; trustProxy?: boolean; proxyKey?: string; hub?: { pubkey: () => Promise<string>; host?: string; hint?: () => Promise<HopHint | null> } | null } = {}) {
  const api = new Hono().basePath("/api");
  // Anyone may open the public record, so its two costly parts are shared between visitors: adding up every ticket,
  // and asking the node for its channels (which hardly ever change). A node that is down gets a rest before the next try.
  let sums: { until: number; view: ReturnType<Kofa["record"]> } | null = null;
  const record = () => (sums && app.now() < sums.until ? sums : (sums = { until: app.now() + 5000, view: app.record() })).view;
  const channels = { until: 0, txs: [] as string[], asking: null as Promise<void> | null };
  const channelTxs = async () => {
    if (opts.demo && app.now() >= channels.until)
      await (channels.asking ??= opts.demo.channelTxs().then(
        (txs) => void Object.assign(channels, { txs, until: app.now() + 60_000 }),
        (e) => { log.error("node_unreachable", e, { doing: "record" }); channels.until = app.now() + 20_000; },
      ).finally(() => (channels.asking = null)));
    return channels.txs;
  };
  const hits = new Map<string, number[]>();
  const limit = (c: Context, what: string, max: number) => {
    const key = `${what}:${visitor(c, opts)}`, now = Date.now(), recent = (hits.get(key) ?? []).filter((t) => now - t < 60_000);
    if (recent.length >= max) throw new Refusal("slow_down", "Too many tries. Wait a minute and try again.", 429);
    hits.set(key, [...recent, now]);
    if (hits.size > 5000) for (const [k, v] of hits) if (now - v.at(-1)! > 60_000) hits.delete(k);
  };
  const view = (e: EventRow) => ({
    slug: e.slug, title: e.title, description: e.description, venue: e.venue, organizer: e.organizer, startsAt: e.starts_at, endsAt: e.ends_at,
    priceCkb: e.price / CKB, capacity: e.capacity, left: Math.max(0, e.capacity - app.seatsTaken(e.id)), perDevice: e.per_device, mode: e.mode, status: e.status, listed: e.listed === 1, asset: e.asset,
    drawAt: e.draw_at, ...(e.draw_at ? { draw: app.drawInfo(e.id) } : {}),
  });
  const orderView = (orderId: string) => {
    const o = app.order(orderId);
    const usable = o.status === "waiting";
    return { id: o.id, status: o.status, amountCkb: o.amount / CKB, invoice: usable ? o.invoice : null, payBy: o.pay_by, ticketId: app.ticketForOrder(o.id)?.id ?? null, demoWallet: Boolean(opts.demo), event: view(app.eventOf(o)), now: app.now() };
  };

  api.get("/health", async (c) => {
    const ok = (p: Promise<unknown>) => p.then(() => true, (e) => (log.error("health", e), false));
    return c.json({ ok: true, organizerNode: await ok(app.fiber.balances()), demoWallet: opts.demo ? await ok(opts.demo.balances()) : null });
  });
  // Where a Fiber node in the guest's browser connects. The hub settles locks with the organizer while the guest is away.
  api.get("/hub", async (c) => {
    if (!opts.hub) throw new Refusal("no_hub", "Paying from this browser isn't switched on here.", 404);
    limit(c, "hub", 30);
    const pubkey = await opts.hub.pubkey();
    const hint = opts.hub.hint ? await opts.hub.hint().catch((e) => (log.error("hub_hint", e), null)) : null;
    return c.json({ pubkey, address: hubAddress(opts.hub.host ?? c.req.header("host") ?? "127.0.0.1:8787", peerIdOf(pubkey)), minCkb: HUB_MIN_CKB, hint });
  });
  api.get("/events", (c) => c.json({ events: app.events().map(view) }));
  api.post("/events", async (c) => {
    limit(c, "event", 10);
    const { priceCkb, ...d } = await body(c, NewEvent);
    const { event, adminKey } = app.createEvent({ ...d, price: Math.round(priceCkb * CKB) });
    return c.json({ event: view(event), adminKey }, 201);
  });
  api.get("/record", async (c) => {
    const txs = await channelTxs();
    return c.json({ ...record(), channels: txs });
  });
  api.get("/events/:slug", (c) => c.json(view(app.event(c.req.param("slug")))));

  api.post("/events/:slug/orders", async (c) => {
    limit(c, "order", 20);
    const o = await app.createOrder(c.req.param("slug"), await body(c, NewOrder));
    return c.json(orderView(o.id), 201);
  });
  api.get("/orders/:id", (c) => c.json(orderView(c.req.param("id"))));
  api.post("/orders/:id/demo-pay", async (c) => {
    limit(c, "demo", 10);
    if (!opts.demo) throw new Refusal("no_demo", "The demo wallet is switched off.", 404);
    const o = app.order(c.req.param("id"));
    await opts.demo.pay(o, app.eventOf(o).asset);
    return c.json({ sent: true });
  });

  // Public status only. The QR can't be made from this: it needs the seed on the guest's phone.
  const ticketView = (id: string) => {
    const { ticket: t, event, order } = app.ticket(id);
    return { id: t.id, check: ticketCheck(t.pubkey), status: t.status, usedAt: t.used_at, payment: order.status, amountCkb: order.amount / CKB, event: view(event), now: app.now() };
  };
  api.get("/tickets/:id", (c) => c.json(ticketView(c.req.param("id"))));
  // Passing a ticket on: the holder signs an offer, the new holder claims it with the code from the link.
  api.post("/tickets/:id/offer", async (c) => {
    limit(c, "return", 20);
    await app.offerTicket(c.req.param("id"), await body(c, z.object({ window: z.number().int().nonnegative(), offer: z.string().regex(/^[0-9a-f]{64}$/), sig: z.string().regex(/^[\w-]{86}$/) })));
    return c.json({ ok: true });
  });
  api.post("/tickets/:id/claim", async (c) => {
    limit(c, "return", 20);
    const { token, pubkey } = await body(c, z.object({ token: z.string().min(20).max(100), pubkey: z.string().regex(/^[0-9a-f]{64}$/, "Please reload the page and try again.") }));
    await app.claimTicket(c.req.param("id"), token, pubkey);
    return c.json(ticketView(c.req.param("id")));
  });

  api.post("/tickets/:id/return", async (c) => {
    limit(c, "return", 20);
    await app.giveBack(c.req.param("id"), await body(c, z.object({ window: z.number().int().nonnegative(), sig: z.string().regex(/^[\w-]{86}$/) })));
    return c.json({ ok: true });
  });

  // Organizer
  const admin = (c: Context) => app.asAdmin(c.req.param("slug")!, c.req.header("x-admin-key"));
  api.get("/events/:slug/admin", async (c) => {
    const e = admin(c);
    const node = await app.fiber.balances().catch((e) => (log.error("node_unreachable", e, { doing: "dashboard" }), null));
    return c.json({ event: view(e), hidden: e.listed < 0, ...app.summary(e), node, payable: app.payable(e.id), payouts: app.payouts(e.id).map(payoutView), payoutsOn: Boolean(app.payer) });
  });
  const payoutView = (p: PayoutRow) => ({ id: p.id, status: p.status, amountCkb: p.amount / CKB, feeCkb: p.fee === null ? null : p.fee / CKB, error: p.error, createdAt: p.created_at });
  api.post("/events/:slug/payouts", async (c) => {
    const e = admin(c);
    const { invoice } = await body(c, z.object({ invoice: z.string().trim().min(10, "Paste an invoice from your wallet.").max(4000) }));
    return c.json(payoutView(await app.withdraw(e.id, invoice)), 201);
  });
  api.post("/events/:slug/cancel", async (c) => {
    const e = admin(c);
    return c.json({ released: await app.cancelEvent(e.id) });
  });
  api.post("/events/:slug/listed", async (c) => {
    app.setListed(admin(c).id, (await body(c, z.object({ listed: z.boolean() }))).listed);
    return c.json({ ok: true });
  });
  api.post("/events/:slug/gates", async (c) => {
    const e = admin(c);
    const { label, key } = await body(c, z.object({ label: z.string().trim().min(1).max(40), key: Key }));
    return c.json(app.addGateKey(e.id, label, key), 201);
  });
  api.delete("/events/:slug/gates/:id", (c) => {
    app.revokeGateKey(admin(c).id, c.req.param("id"));
    return c.json({ ok: true });
  });

  // Gate staff: this key can check people in and nothing else.
  api.get("/gate", (c) => {
    const { gate, event } = app.asGate(c.req.header("x-gate-key"));
    return c.json({ label: gate.label, event: view(event), now: app.now() });
  });
  // The list an offline gate checks against. Only what checking needs: no names, amounts or ticket ids.
  api.get("/gate/pack", (c) => c.json(app.gatePack(c.req.header("x-gate-key"))));
  api.post("/gate/scan", async (c) => {
    const { code, attempt, scannedAt } = await body(c, z.object({ code: z.string().max(400), attempt: z.string().regex(/^[\w-]{16,64}$/).optional(), scannedAt: z.number().int().positive().optional() }));
    return c.json(await app.scan(c.req.header("x-gate-key"), code, attempt, scannedAt));
  });

  // The two balances side by side, for the demo. Only exists when the demo wallet does.
  api.get("/demo/balances", async (c) => {
    if (!opts.demo) throw new Refusal("no_demo", "The demo wallet is switched off.", 404);
    const [org, guest, channelTxs] = await Promise.all([app.fiber.balances(), opts.demo.balances(), opts.demo.channelTxs()]);
    return c.json({ organizerCkb: org.spendable / CKB, guestCkb: guest.spendable / CKB, lockedCkb: org.held / CKB, channelTxs });
  });

  api.notFound((c) => c.json({ error: "not_found", message: "Nothing here." }, 404));
  api.onError((err, c) => {
    if (err instanceof Refusal) return c.json({ error: err.code, message: err.message }, err.status as 400);
    log.error("request", err, { method: c.req.method, path: c.req.path, stack: err.stack });
    return c.json({ error: "server_error", message: "Something went wrong on our side. Please try again." }, 500);
  });
  return api;
}
