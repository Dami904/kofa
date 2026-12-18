import { ASSETS, type Asset } from "../shared/asset.ts";
import { createHash, timingSafeEqual } from "node:crypto";
import { Hono, type Context } from "hono";
import { z } from "zod";
import { Kofa, MAX_INVITES, Refusal } from "./core.ts";
import type { EventRow, PayoutRow } from "./db.ts";
import type { DemoWallet } from "./demo.ts";
import { HUB_MIN_CKB, HUB_MIN_RUSD, hubAddress, peerIdOf, type HopHint } from "./hub.ts";
import { log } from "./log.ts";
import { Prices } from "./price.ts";
import { ticketCheck } from "../shared/ticket.ts";
import { COVERS, coverFor } from "../shared/covers.ts";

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
  inviteOnly: z.boolean().default(false),
  /** Part of the price the organizer gets at once (pay at the door only), in whole coins. 0 = none. */
  depositCkb: z.number().min(0).max(100_000).default(0),
  cover: z.enum(COVERS).optional(),
  /** The organizer's own Fiber node and a limited token for it (see `pnpm token:own-node`). */
  node: z.object({ url: z.string().max(300), token: z.string().min(10).max(4000) }).optional(),
});
const NewOrder = z.object({
  pubkey: z.string().regex(/^[0-9a-f]{64}$/),
  hash: z.string().regex(/^0x[0-9a-f]{64}$/).optional(),
  device: z.string().min(16).max(80),
  invite: z.string().trim().max(40).optional(),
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

export function buildApi(app: Kofa, opts: { demo?: DemoWallet | null; trustProxy?: boolean; proxyKey?: string; prices?: Prices; hub?: { pubkey: () => Promise<string>; host?: string; hint?: (asset?: Asset) => Promise<HopHint | null> } | null } = {}) {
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
    drawAt: e.draw_at, ...(e.draw_at ? { draw: app.drawInfo(e.id) } : {}), inviteOnly: e.invite_only === 1, depositCkb: e.deposit / CKB, ownNode: Boolean(e.node_url), cover: coverFor(e),
  });
  const orderView = (orderId: string) => {
    const o = app.order(orderId);
    const usable = o.status === "waiting";
    const dep = o.pair ? app.order(o.pair) : null;
    return { id: o.id, status: o.status, amountCkb: o.amount / CKB, invoice: usable ? o.invoice : null, payBy: o.pay_by,
      deposit: dep && { amountCkb: dep.amount / CKB, status: dep.status, invoice: dep.status === "waiting" ? dep.invoice : null }, ticketId: app.ticketForOrder(o.id)?.id ?? null, demoWallet: Boolean(opts.demo), event: view(app.eventOf(o)), now: app.now() };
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
    const hintIn = (a: Asset) => (opts.hub?.hint ? opts.hub.hint(a).catch((e) => (log.error("hub_hint", e, { asset: a }), null)) : Promise.resolve(null));
    const [ckbHint, rusdHint] = await Promise.all([hintIn("CKB"), hintIn("RUSD")]);
    // `hint` is the CKB route, kept for wallets already open; `hints` has one per coin.
    return c.json({ pubkey, address: hubAddress(opts.hub.host ?? c.req.header("host") ?? "127.0.0.1:8787", peerIdOf(pubkey)), minCkb: HUB_MIN_CKB, minRusd: HUB_MIN_RUSD, hint: ckbHint, hints: { CKB: ckbHint, RUSD: rusdHint } });
  });
  api.get("/events", (c) => c.json({ events: app.events().map(view) }));
  api.post("/events", async (c) => {
    limit(c, "event", 10);
    const { priceCkb, depositCkb, ...d } = await body(c, NewEvent);
    if (d.node && !app.madeWith(d.adminKey)) await app.checkOwnNode(d.node.url, d.node.token);
    const { event, adminKey } = app.createEvent({ ...d, price: Math.round(priceCkb * CKB), deposit: Math.round(depositCkb * CKB) });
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
  // For AI agents buying for their person: the same order as a phone, answered the x402 way. The first call says
  // "402: pay this Fiber invoice"; the same call after paying returns the ticket. The agent makes the ticket key
  // itself, so Kofa never sees the secret, and pay at the door still pays the organizer only at the gate.
  // Public receipts: anyone can read and check them (shared/receipt.ts). Buyers stay anonymous.
  api.get("/receipts", (c) => {
    const after = Math.max(0, Number(c.req.query("after") ?? 0) || 0);
    // 200 at a time: each post-quantum signature is about 3.3 KB.
    const list = app.receipts(after, 200);
    return c.json({ ...app.receiptKeys(), after, receipts: list, head: app.receiptHead(), signatures: ["ed25519", "ML-DSA-65 (FIPS 204)"] });
  });
  // Mainnet CKB in a few currencies, for showing estimates only. Null when the source has never answered.
  const prices = opts.prices ?? new Prices();
  api.get("/price", async (c) => c.json({ price: await prices.get(), note: "Mainnet CKB price, for an estimate only. Testnet CKB has no value." }));
  api.get("/agents", (c) => c.json({
    about: "Buy tickets for events on Kofa, paid over Fiber Network (CKB testnet).",
    skill: "/skill.md", events: "GET /api/events", event: "GET /api/events/{slug}", buy: "POST /api/events/{slug}/buy",
    payment: { scheme: "fiber-hold-invoice", network: "fiber-testnet" },
  }));
  api.post("/events/:slug/buy", async (c) => {
    limit(c, "order", 20);
    const slug = c.req.param("slug");
    const o0 = await app.createOrder(slug, await body(c, NewOrder));
    // Paid since the last call? Ask the organizer's node now rather than wait for the watcher.
    if (o0.status === "waiting") await app.advance(o0.id).catch((e) => log.warn("agent_check", { orderId: o0.id, error: String(e) }));
    const o = app.order(o0.id), t = app.ticketForOrder(o.id);
    if (t) return c.json({ order: o.id, ticket: { id: t.id, url: `/t/${t.id}`, status: t.status } });
    // A deposit event needs a second invoice paid too (the deposit, collected at once). Both, or no ticket.
    const depositOf = (m: typeof o) => {
      const d = m.pair ? app.order(m.pair) : null;
      return d ? { deposit: { invoice: d.status === "waiting" ? d.invoice : null, amount: String(d.amount), paymentHash: d.hash, status: d.status } } : {};
    };
    if (o.status === "waiting" && o.invoice) {
      const e = app.eventOf(o);
      const req = {
        x402Version: 1, error: "payment_required",
        accepts: [{
          scheme: "fiber-hold-invoice", network: "fiber-testnet", asset: e.asset, maxAmountRequired: String(o.amount + (o.pair ? app.order(o.pair).amount : 0)),
          resource: `/api/events/${e.slug}/buy`, description: `One ticket for ${e.title}`, mimeType: "application/json",
          maxTimeoutSeconds: Math.max(0, Math.round((o.pay_by - app.now()) / 1000)),
          extra: { invoice: o.invoice, paymentHash: o.hash, order: o.id, payBy: o.pay_by, mode: o.mode, ...depositOf(o) },
        }],
      };
      return c.json(req, 402, { "payment-required": Buffer.from(JSON.stringify({ x402Version: 1, accepts: req.accepts })).toString("base64") });
    }
    if (["expired", "released"].includes(o.status)) return c.json({ error: "order_ended", message: "This order ended without payment. Start again with a new ticket key." }, 410);
    // Still being set up with the organizer's node: ask again shortly.
    return c.json({ order: o.id, status: o.status, retryAfterSeconds: 2 }, 202);
  });
  api.get("/orders/:id", (c) => c.json(orderView(c.req.param("id"))));
  api.post("/orders/:id/demo-pay", async (c) => {
    limit(c, "demo", 10);
    if (!opts.demo) throw new Refusal("no_demo", "The demo wallet is switched off.", 404);
    const o = app.order(c.req.param("id"));
    await opts.demo.pay(o, app.eventOf(o).asset);
    if (o.pair) await opts.demo.pay(app.order(o.pair), app.eventOf(o).asset);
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
    const node = await app.nodeOf(e.id).balances().catch((e) => (log.error("node_unreachable", e, { doing: "dashboard" }), null));
    return c.json({ event: view(e), hidden: e.listed < 0, invites: app.invites(e.id), ownNodeHost: e.node_url ? new URL(e.node_url).host : null, ...app.summary(e), node, payable: app.payable(e.id), payouts: app.payouts(e.id).map(payoutView), payoutsOn: Boolean(app.payer) });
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
  api.post("/events/:slug/invites", async (c) => {
    const e = admin(c);
    const { count } = await body(c, z.object({ count: z.number().int().min(1, "Make at least 1 code.").max(MAX_INVITES, `Make at most ${MAX_INVITES} codes at a time.`) }));
    return c.json({ codes: app.addInvites(e.id, count), invites: app.invites(e.id) });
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
