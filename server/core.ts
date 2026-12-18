import crypto from "node:crypto";
import { fromB64, fromHex, hashSecret, offerOf, parseGateCode, toHex, verifyGateCode, verifyPass, verifyReturn, type PassCode, type ReturnCode } from "../shared/ticket.ts";
import { tx, type Db, type EventRow, type GateKeyRow, type InviteRow, type OrderRow, type OrderStatus, type PayMode, type PayoutRow, type TicketRow } from "./db.ts";
import { FiberNode, FiberRefused, FiberUnknown, type Fiber, type Payer } from "./fiber.ts";
import { checkNodeUrl, fencedFetch, openToken, probeNode, sealToken } from "./ownnode.ts";
import { assetOf, type Asset } from "../shared/asset.ts";
import { drawCommit, entryOf, pickWinners, type DrawProof, type Block } from "../shared/draw.ts";
import { packKey, type GatePack } from "../shared/offline.ts";
import { log } from "./log.ts";
import { GENESIS, pqSign, receiptKeys, signReceipt, type Receipt, type ReceiptKind, type ReceiptKeys } from "../shared/receipt.ts";
import type { Cover } from "../shared/covers.ts";

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
export const PAY_WINDOW_MS = 10 * MIN;
/** Unused locks are handed back this long after the event ends. */
export const RELEASE_AFTER_MS = 2 * HOUR;
/** Locks outlast the event by this much. The node itself gives up 2h40 before a lock runs out, so keep clear of that. */
const LOCK_AFTER_END_MS = 12 * HOUR;
/** Fiber's limit is 14 days for the whole route; leave room for hops. */
const MAX_LOCK_MS = 12.5 * DAY;
const NOW_LOCK_MS = 6 * HOUR;
/** We ask for a lock length, but the payer's node adds random extra time, up to Fiber's own limit. */
const LONGEST_LOCK_MS = 14 * DAY;
/** Fiber allows 125 locked payments per channel; stay under it. */
const MAX_LOCKS = 120;
/** How long past its deadline an order may sit before we stop waiting for the node to say so. */
const GRACE_MS = MIN;
/** Collecting and returning normally take a second or two. After this long, tell the organizer. */
const STUCK_MS = 5 * MIN;
/** A gate that lost an answer may ask again with the same attempt for this long. */
const REPLAY_MS = 2 * MIN;
/** Keys a browser makes itself: long and random, or refused. */
const STRONG_KEY = /^[\w-]{32,128}$/;
/** Random keys of this length always use many different characters; "aaaa…" doesn't. */
const strong = (k: string) => STRONG_KEY.test(k) && new Set(k).size >= 16;
/** How long after an offline scan its check-in is still accepted. */
const OFFLINE_MAX_MS = 6 * 3_600_000;
/** A draw takes up to this many entries per seat. */
const DRAW_ENTRIES_PER_SEAT = 10;
/** The most a payout may spend on network fees: 0.5% (Fiber's default), and never less than 0.01 CKB. */
export const payoutFeeLimit = (amount: number) => Math.max(Math.ceil(amount * 0.005), 1_000_000);
/** An invoice that runs out sooner than this could expire before the payment arrives. */
const PAYOUT_MIN_LIFE_MS = MIN;

/** A refusal that is safe to show to the person using the site. */
/** A node we can't use right now: every call is an unclear answer, never a refusal. */
// `then` is left out so the stand-in is never mistaken for a promise.
const unreachable = (why: string): Fiber => new Proxy({} as Fiber, { get: (_, p) => (p === "then" ? undefined : async () => { throw new FiberUnknown(why); }) });

export class Refusal extends Error {
  code: string;
  status: number;
  constructor(code: string, message: string, status = 409) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

const id = (p: string) => `${p}_${crypto.randomBytes(12).toString("base64url")}`;
const newKey = () => crypto.randomBytes(24).toString("base64url");
/** Invite codes are typed by people: KOFA-XXXX-XXXX from a 32-letter alphabet with no 0/O or 1/I (40 bits). */
const INVITE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const newInvite = () => { const b = crypto.randomBytes(8); const s = Array.from(b, (x) => INVITE_ALPHABET[x & 31]).join(""); return `KOFA-${s.slice(0, 4)}-${s.slice(4)}`; };
/** People type codes in lowercase, with spaces or without dashes: all mean the same code. */
const normalInvite = (code: string) => { const s = code.toUpperCase().replace(/[^A-Z0-9]/g, "").replace(/^KOFA/, ""); return `KOFA-${s.slice(0, 4)}-${s.slice(4)}`; };
export const MAX_INVITES = 500;
/** Which receipt a move writes, if any. Unpaid orders that simply end move no money, so they get none. */
export function receiptKind(from: OrderStatus[], to: OrderStatus, hadTicket: () => boolean): ReceiptKind | null {
  if ((to === "ticketed" || to === "collecting") && from.includes("waiting")) return "locked";
  if (to === "collecting") return "let_in";
  if (to === "paid") return "paid";
  if (to === "lost") return "lost";
  if (to === "released" && hadTicket()) return "returned";
  return null;
}
export const hashKey = (k: string) => crypto.createHash("sha256").update(k).digest("hex");

export interface NewEvent { adminKey?: string; title: string; description: string; venue: string; organizer: string; startsAt: number; endsAt: number; price: number; capacity: number; perDevice: number; mode: PayMode; listed?: boolean; asset?: Asset; drawAt?: number; inviteOnly?: boolean; deposit?: number; cover?: Cover; node?: { url: string; token: string } }
export interface RecordRow { slug: string; title: string; asset: Asset; mode: PayMode; status: EventRow["status"]; startsAt: number; sold: number; letIn: number; locked: number; pending: number; paid: number; returned: number; lost: number; refundsOwed: number }
export interface ScanResult { result: "ok" | "used" | "invalid"; message: string; usedAt?: number; payment?: "paid" | "collecting"; replay?: boolean }

/** A seat is free again only once its payment is confirmed cancelled. */
const HOLDING = "('creating','waiting','ticketed','collecting','releasing','paid','lost')";

/** `endsBy`: when the last of these locks must have ended by itself. */
export interface Alert { kind: "refund_stuck" | "collect_stuck" | "payment_lost" | "payout_stuck"; count: number; amount: number; since: number; endsBy: number }

export class Kofa {
  db: Db;
  fiber: Fiber;
  /** Sends payouts. Without it, organizers can't withdraw. */
  payer: Payer | null;
  now: () => number;
  private busy = new Set<string>();
  private ticking = false;
  private lastError = new Map<string, { text: string; at: number }>();
  /** Seals organizers' node tokens. Without it, organizers can't use their own node. */
  ownNodeKey: Buffer | null = null;
  /** Lets an organizer's node be on this computer. For local testing only. */
  ownNodeLocal = false;
  connect: (url: string, token: string) => Fiber = (url, token) => new FiberNode(url, token, fencedFetch(this.ownNodeLocal));
  private nodes = new Map<string, Fiber>();

  constructor(db: Db, fiber: Fiber, now: () => number = Date.now, payer: Payer | null = null) {
    this.db = db;
    this.fiber = fiber;
    this.payer = payer;
    this.now = now;
    this.signOldReceipts();
  }

  // ---------- the organizer's own node ----------
  private ownNodeUrl(url: string): string {
    if (!this.ownNodeKey) throw new Refusal("own_node_off", "Using your own node is switched off on this site.", 503);
    return checkNodeUrl(url, this.ownNodeLocal);
  }
  /** Before an event is saved with their node: it answers, and its token can do what Kofa needs and can't send money. */
  async checkOwnNode(url: string, token: string): Promise<void> {
    const node = this.connect(this.ownNodeUrl(url), token);
    if (!(node instanceof FiberNode)) return; // tests hand in a fake node
    const r = await probeNode((m, p) => node.call(m, p));
    log.info("own_node_checked", { result: r });
    const say = {
      unreachable: "Kofa couldn't reach your node at that address. Check it's online and the address is right.",
      too_powerful: "That token could send money from your node. Make a limited one with `pnpm token:own-node`, so Kofa can only handle invoices.",
      needs_invoices: "That token can't make or read invoices. Make one with `pnpm token:own-node`.",
      needs_channels: "That token can't read channels, which Kofa uses to check your node can take payments. Make one with `pnpm token:own-node`.",
    } as const;
    if (r !== "ok") throw new Refusal("bad_node", say[r], 400);
  }
  /** The node that holds this event's ticket money: the organizer's own, or Kofa's. */
  nodeOf(eventId: string): Fiber {
    const had = this.nodes.get(eventId);
    if (had) return had;
    const e = this.eventById(eventId);
    if (!e.node_url || !e.node_token) return this.fiber;
    let token: string;
    try {
      if (!this.ownNodeKey) throw new Error("this server has no OWN_NODE_KEY");
      token = openToken(e.node_token, this.ownNodeKey);
    } catch (err) {
      // Treated like a node that can't be reached: nothing is decided from it, the gate still lets signed tickets in,
      // and the watcher keeps trying. Fixing the server's setting brings it back.
      // Once per event per hour, not on every pass of the watcher.
      const said = this.lastError.get(`own_node:${eventId}`);
      if (!said || this.now() - said.at > 3_600_000) {
        this.lastError.set(`own_node:${eventId}`, { text: (err as Error).message, at: this.now() });
        log.error("own_node_locked", err, { eventId });
      }
      return unreachable(`the organizer's node token can't be opened: ${(err as Error).message}`);
    }
    const node = this.connect(e.node_url, token);
    this.nodes.set(eventId, node);
    return node;
  }
  /** Events whose money goes to an organizer's node: the server needs OWN_NODE_KEY to reach them. */
  ownNodeEvents(): number {
    return Number((this.db.prepare("select count(*) n from events where node_url is not null").get() as { n: number }).n);
  }
  /** True if an event was already made with this admin key (so a repeated create needn't test the node again). */
  madeWith(adminKey: string | undefined): boolean {
    return Boolean(adminKey && strong(adminKey) && this.db.prepare("select 1 from events where admin_hash = ?").get(hashKey(adminKey)));
  }

  // ---------- events ----------
  createEvent(e: NewEvent) {
    // The browser may pick the key, so that sending the same form twice after a lost answer makes one event.
    if (e.adminKey !== undefined && !strong(e.adminKey)) throw new Refusal("weak_key", "Please reload the page and try again.", 400);
    const had = e.adminKey && (this.db.prepare("select * from events where admin_hash = ?").get(hashKey(e.adminKey)) as unknown as EventRow | undefined);
    if (had) return { event: had, adminKey: e.adminKey! };
    const now = this.now();
    if (e.endsAt <= e.startsAt) throw new Refusal("bad_times", "The event must end after it starts.", 400);
    if (e.endsAt <= now) throw new Refusal("bad_times", "The event must be in the future.", 400);
    if (e.mode === "door" && e.endsAt + LOCK_AFTER_END_MS - now > MAX_LOCK_MS)
      throw new Refusal("too_far", "Pay at the door works for events ending within 12 days. Choose Pay now, or create the event closer to the date.", 400);
    if (e.drawAt !== undefined) {
      if (e.mode !== "door") throw new Refusal("bad_draw", "A draw needs pay at the door, so people who aren't picked get their money straight back.", 400);
      if (e.drawAt <= now) throw new Refusal("bad_draw", "The draw must be in the future.", 400);
      if (e.drawAt >= e.startsAt) throw new Refusal("bad_draw", "The draw must be before the event starts.", 400);
    }
    const nodeUrl = e.node && this.ownNodeUrl(e.node.url);
    if (e.deposit) {
      if (e.mode !== "door") throw new Refusal("bad_deposit", "A deposit works with pay at the door: the deposit now, the rest at the gate.", 400);
      if (e.drawAt !== undefined) throw new Refusal("bad_deposit", "A deposit can't be used with a draw: people who aren't picked must get everything back.", 400);
      if (!Number.isInteger(e.deposit) || e.deposit < 0 || e.deposit >= e.price) throw new Refusal("bad_deposit", "The deposit must be less than the price.", 400);
    }
    const adminKey = e.adminKey ?? newKey();
    const base = e.title.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "event";
    const row: EventRow = {
      id: id("evt"), slug: `${base}-${crypto.randomBytes(e.listed === false ? 12 : 3).toString("hex")}`, title: e.title, description: e.description, venue: e.venue, organizer: e.organizer,
      starts_at: e.startsAt, ends_at: e.endsAt, price: e.price, capacity: e.capacity, per_device: e.perDevice, mode: e.mode, status: "live", admin_hash: hashKey(adminKey), created_at: now, listed: e.listed === false ? 0 : 1,
      asset: e.asset ?? "CKB",
      draw_at: e.drawAt ?? null, draw_seed: e.drawAt ? crypto.randomBytes(32).toString("hex") : null, draw_block: null, draw_entries: null, drawn_at: null,
      invite_only: e.inviteOnly ? 1 : 0, deposit: e.deposit ?? 0, cover: e.cover ?? null,
      node_url: nodeUrl || null, node_token: e.node && nodeUrl ? sealToken(e.node.token, this.ownNodeKey!) : null,
    };
    const cols = Object.keys(row);
    this.db.prepare(`insert into events (${cols.join(",")}) values (${cols.map((k) => ":" + k).join(",")})`).run({ ...row });
    return { event: row, adminKey };
  }
  events() {
    return this.db.prepare("select * from events where status = 'live' and listed = 1 and ends_at > ? order by starts_at limit 100").all(this.now()) as unknown as EventRow[];
  }
  setListed(eventId: string, listed: boolean) {
    this.db.prepare("update events set listed = ? where id = ? and listed >= 0").run(listed ? 1 : 0, eventId);
  }
  /** For whoever runs the site: take a bad event off the public pages for good. Tickets already sold still work. */
  hide(slug: string) {
    this.db.prepare("update events set listed = -1 where id = ?").run(this.event(slug).id);
  }
  /**
   * The public record: for every public event, what was sold and where that money is now. Only totals, so it
   * says nothing about any one guest. Money counts as paid or returned only once the node has confirmed it.
   */
  record(show = 50) {
    const rows = this.db.prepare(`
      select e.slug, e.title, e.asset, e.mode, e.status, e.starts_at startsAt, count(*) sold, sum(t.status = 'used') letIn,
        sum(iif(o.status = 'ticketed', o.amount, 0)) locked, sum(iif(o.status in ('collecting','releasing'), o.amount, 0) + iif(d.status = 'collecting', d.amount, 0)) pending,
        sum(iif(o.status = 'paid', o.amount, 0) + iif(d.status = 'paid', d.amount, 0)) paid, sum(iif(o.status = 'released', o.amount, 0)) returned, sum(iif(o.status = 'lost', o.amount, 0) + iif(d.status = 'lost', d.amount, 0)) lost,
        sum(iif(t.status = 'refund_owed', ifnull(d.amount, o.amount), 0)) refundsOwed
      from tickets t join orders o on o.id = t.order_id left join orders d on d.id = o.pair join events e on e.id = t.event_id where e.listed = 1
      group by e.id order by max(t.created_at) desc`).all() as unknown as RecordRow[];
    // Each coin is added up on its own: 1 CKB and 1 RUSD aren't the same amount.
    const zero = () => ({ sold: 0, letIn: 0, locked: 0, pending: 0, paid: 0, returned: 0, lost: 0, refundsOwed: 0 });
    const totalsByAsset: Record<Asset, ReturnType<typeof zero>> = { CKB: zero(), RUSD: zero() };
    for (const r of rows) for (const k of Object.keys(zero()) as (keyof ReturnType<typeof zero>)[]) totalsByAsset[r.asset][k] += r[k];
    return { events: rows.slice(0, show), totals: totalsByAsset.CKB, totalsByAsset };
  }
  event(slug: string): EventRow {
    const e = this.db.prepare("select * from events where slug = ?").get(slug) as unknown as EventRow | undefined;
    if (!e) throw new Refusal("not_found", "We couldn't find that event.", 404);
    return e;
  }
  private eventById = (i: string) => this.db.prepare("select * from events where id = ?").get(i) as unknown as EventRow;
  eventOf = (o: OrderRow) => this.eventById(o.event_id);
  seatsTaken(eventId: string): number {
    return Number((this.db.prepare(`select count(*) n from orders where event_id = ? and part is null and status in ${HOLDING}`).get(eventId) as { n: number }).n);
  }
  asAdmin(slug: string, key: string | undefined): EventRow {
    const e = this.event(slug);
    if (!key || !crypto.timingSafeEqual(Buffer.from(hashKey(key), "hex"), Buffer.from(e.admin_hash, "hex"))) throw new Refusal("forbidden", "This private link isn't valid for this event.", 403);
    return e;
  }

  // ---------- buying ----------
  /**
   * Holds a seat and asks the organizer's node for an invoice. Calling it again with the same
   * ticket key returns the same order, so a retry can never hold two seats.
   */
  async createOrder(slug: string, p: { pubkey: string; hash?: string; device: string; invite?: string }): Promise<OrderRow> {
    const e = this.event(slug);
    const prior = this.db.prepare("select * from orders where pubkey = ?").get(p.pubkey) as unknown as OrderRow | undefined;
    if (prior) {
      if (prior.event_id !== e.id) throw new Refusal("key_reused", "Please start again from the event page.");
      return prior;
    }
    if (e.mode === "door" && !p.hash) throw new Refusal("hash_needed", "This event needs a payment lock from your phone.", 400);
    if (e.invite_only && !p.invite) throw new Refusal("invite_needed", "This event is invite only. Enter the code the organizer gave you.", 403);
    const room = (await this.nodeOf(e.id).balances(e.asset).catch((err) => {
      log.error("node_unreachable", err, { doing: "create_order" });
      throw new Refusal("node_offline", "Ticket sales are paused because the organizer's payment node is offline. Nothing was charged.", 503);
    })).canReceive;

    const now = this.now();
    const secret = e.mode === "now" ? crypto.randomBytes(32) : null;
    const o: OrderRow = {
      id: id("ord"), event_id: e.id, hash: secret ? hashSecret(secret) : p.hash!.toLowerCase(), pubkey: p.pubkey, device: hashKey(p.device), mode: e.mode, amount: e.price - e.deposit,
      secret: secret && `0x${toHex(secret)}`, invoice: null, status: "creating", pay_by: now + PAY_WINDOW_MS,
      lock_ms: e.mode === "door" ? Math.max(e.ends_at + LOCK_AFTER_END_MS - now, NOW_LOCK_MS) : NOW_LOCK_MS, created_at: now, updated_at: now,
      part: null, pair: null,
    };
    // With a deposit, a second lock that Kofa holds the secret for, collected as soon as the ticket exists.
    const depSecret = e.deposit ? crypto.randomBytes(32) : null;
    const dep: OrderRow | null = depSecret && {
      ...o, id: id("ord"), hash: hashSecret(depSecret), pubkey: `deposit:${o.pubkey}`, mode: "now", amount: e.deposit, secret: `0x${toHex(depSecret)}`,
      lock_ms: NOW_LOCK_MS, part: "deposit", pair: o.id,
    };
    if (dep) o.pair = dep.id;
    const count = (sql: string, ...a: (string | number)[]) => Number((this.db.prepare(sql).get(...a) as { n: number }).n ?? 0);
    // Saved before the node is called. If that call times out, the watcher finds this row and checks.
    const twin = tx(this.db, () => {
      // The same request may have arrived twice while we were asking the node.
      const same = this.db.prepare("select * from orders where pubkey = ?").get(o.pubkey) as unknown as OrderRow | undefined;
      if (same && same.event_id !== e.id) throw new Refusal("key_reused", "Please start again from the event page.");
      if (same) return same;
      const live = this.eventById(e.id);
      if (live.status !== "live" || live.ends_at <= now) throw new Refusal("closed", "Ticket sales for this event have closed.");
      if (live.draw_at && !live.drawn_at && live.draw_at <= now) throw new Refusal("closed", "Entries for the draw have closed. Results are coming.");
      if (this.seatsTaken(e.id) >= (live.draw_at && !live.drawn_at ? e.capacity * DRAW_ENTRIES_PER_SEAT : e.capacity)) throw new Refusal("sold_out", "Every seat is taken right now. Unpaid seats free up after 10 minutes.");
      if (count(`select count(*) n from orders where event_id = ? and device = ? and part is null and status in ${HOLDING}`, e.id, o.device) >= e.per_device)
        throw new Refusal("limit", `You already have your limit of ${e.per_device} for this event.`);
      if (count("select count(*) n from orders where hash = ?", o.hash)) throw new Refusal("hash_reused", "Please start again from the event page.");
      if (live.invite_only) this.takeInvite(e.id, p.invite ?? "", o.id);
      // Each coin has its own channels, so only orders in this event's coin use up this room.
      const waiting = count("select sum(o.amount) n from orders o join events v on v.id = o.event_id where o.status in ('creating','waiting') and v.asset = ?", e.asset);
      if (waiting + e.price > room || count("select count(*) n from orders where status in ('creating','waiting','ticketed','collecting','releasing')") >= MAX_LOCKS)
        throw new Refusal("no_room", `The organizer's payment channel can't take more ${e.asset} right now. Please try again later. Nothing was charged.`, 503);
      for (const row of dep ? [o, dep] : [o]) {
        const cols = Object.keys(row);
        this.db.prepare(`insert into orders (${cols.join(",")}) values (${cols.map((k) => ":" + k).join(",")})`).run({ ...row });
      }
      if (live.invite_only) this.db.prepare("update invites set order_id = ? where code_hash = ?").run(o.id, hashKey(normalInvite(p.invite ?? "")));
      this.note(o.id, "creating", "seat held");
    });
    if (twin) return twin;
    await this.advance(o.id);
    if (dep) await this.advance(dep.id);
    return this.order(o.id);
  }
  /** Checks a code inside the order's locked step: it must be this event's, and not held by a live order. */
  private takeInvite(eventId: string, code: string, orderId: string) {
    const row = this.db.prepare("select * from invites where code_hash = ? and event_id = ?").get(hashKey(normalInvite(code)), eventId) as unknown as InviteRow | undefined;
    if (!row) throw new Refusal("invite_bad", "That invite code isn't right for this event. Check it and try again.", 403);
    if (row.order_id && row.order_id !== orderId) {
      const held = this.db.prepare(`select 1 from orders where id = ? and status in ${HOLDING}`).get(row.order_id);
      if (held) throw new Refusal("invite_used", "That invite code has already been used.", 409);
    }
  }
  /** New invite codes for an event. Returned once; only their fingerprints are kept. */
  addInvites(eventId: string, n: number): string[] {
    if (!Number.isInteger(n) || n < 1 || n > MAX_INVITES) throw new Refusal("invalid", `Make between 1 and ${MAX_INVITES} codes at a time.`, 400);
    const codes = Array.from({ length: n }, newInvite);
    tx(this.db, () => { for (const code of codes) this.db.prepare("insert into invites values (?,?,null,?)").run(hashKey(code), eventId, this.now()); });
    return codes;
  }
  /** How many codes exist and how many hold a live order. */
  invites(eventId: string) {
    const r = this.db.prepare(`select count(*) total, sum(case when o.status in ${HOLDING} then 1 else 0 end) used from invites i left join orders o on o.id = i.order_id where i.event_id = ?`).get(eventId) as { total: number; used: number | null };
    return { total: Number(r.total), used: Number(r.used ?? 0) };
  }
  order(orderId: string): OrderRow {
    const o = this.db.prepare("select * from orders where id = ?").get(orderId) as unknown as OrderRow | undefined;
    if (!o) throw new Refusal("not_found", "We couldn't find that order.", 404);
    return o;
  }
  ticketForOrder = (orderId: string) => this.db.prepare("select * from tickets where order_id = ?").get(orderId) as unknown as TicketRow | undefined;
  ticket(ticketId: string) {
    const t = this.db.prepare("select * from tickets where id = ?").get(ticketId) as unknown as TicketRow | undefined;
    if (!t) throw new Refusal("not_found", "We couldn't find that ticket.", 404);
    return { ticket: t, event: this.eventById(t.event_id), order: this.order(t.order_id) };
  }

  private note(orderId: string, status: string, text: string) {
    this.db.prepare("insert into history (order_id, status, note, at) values (?,?,?,?)").run(orderId, status, text, this.now());
    log.info("order", { orderId, status, note: text });
  }
  /** Moves an order on only if it is still where we think it is. */
  private move(o: OrderRow, from: OrderStatus[], to: OrderStatus, note: string): boolean {
    // The move and its receipt are saved together or not at all.
    this.db.exec("savepoint move");
    try {
      const r = this.db.prepare(`update orders set status = ?, updated_at = ? where id = ? and status in (${from.map(() => "?").join(",")})`).run(to, this.now(), o.id, ...from);
      if (r.changes) {
        this.note(o.id, to, note);
        const kind = receiptKind(from, to, () => Boolean(this.ticketForOrder(o.id)));
        if (kind) this.addReceipt(o, kind);
      }
      this.db.exec("release move");
      return r.changes === 1;
    } catch (e) {
      this.db.exec("rollback to move");
      this.db.exec("release move");
      throw e;
    }
  }

  // ---------- public receipts ----------
  /** The receipt signing key: made once and kept with the data. It can sign receipts and nothing else. */
  private receiptSecret(): Uint8Array {
    const had = this.db.prepare("select v from meta where k = 'receipt_key'").get() as { v: string } | undefined;
    if (had) return fromHex(had.v);
    const key = crypto.randomBytes(32);
    this.db.prepare("insert into meta values ('receipt_key', ?) on conflict (k) do nothing").run(toHex(key));
    return fromHex((this.db.prepare("select v from meta where k = 'receipt_key'").get() as { v: string }).v);
  }
  /** The public half, for anyone checking receipts. */
  receiptKeys(): ReceiptKeys { return receiptKeys(this.receiptSecret()); }
  /** Receipts written before post-quantum signing get their second signature. It covers the same contents. */
  private signOldReceipts() {
    const old = this.db.prepare("select seq, at, kind, event, amount, asset, payment, prev from receipts where pq is null order by seq").all() as unknown as Receipt[];
    if (!old.length) return;
    const key = this.receiptSecret(), set = this.db.prepare("update receipts set pq = ? where seq = ? and pq is null");
    tx(this.db, () => { for (const r of old) set.run(pqSign(r, key), r.seq); });
    log.info("receipts_pq_signed", { count: old.length });
  }
  private addReceipt(o: OrderRow, kind: ReceiptKind) {
    // Once per order and kind: a repeated move can't write it twice (the table also refuses it).
    if (this.db.prepare("select 1 from receipts where order_id = ? and kind = ?").get(o.id, kind)) return;
    const last = this.db.prepare("select seq, digest from receipts order by seq desc limit 1").get() as { seq: number; digest: string } | undefined;
    const e = this.eventById(o.event_id);
    const r = signReceipt({ seq: (last?.seq ?? 0) + 1, at: this.now(), kind, event: e.id, amount: o.amount, asset: e.asset, payment: o.hash, prev: last?.digest ?? GENESIS }, this.receiptSecret());
    this.db.prepare("insert into receipts (seq, at, kind, event, amount, asset, payment, prev, digest, sig, order_id, pq) values (?,?,?,?,?,?,?,?,?,?,?,?)").run(r.seq, r.at, r.kind, r.event, r.amount, r.asset, r.payment, r.prev, r.digest, r.sig, o.id, r.pq);
  }
  /** The latest receipt's digest: what a reader saves to check later that nothing before it changed. */
  receiptHead(): string { return (this.db.prepare("select digest from receipts order by seq desc limit 1").get() as { digest: string } | undefined)?.digest ?? GENESIS; }
  /** Receipts in order, from `after` on. */
  receipts(after = 0, limit = 1000): Receipt[] {
    return this.db.prepare("select seq, at, kind, event, amount, asset, payment, prev, digest, sig, pq from receipts where seq > ? order by seq limit ?").all(after, limit) as unknown as Receipt[];
  }

  // ---------- the watcher ----------
  /** Compares every unfinished order with the organizer's node and takes the next step. Also what repairs a crash. */
  async tick() {
    if (this.ticking) return;
    this.ticking = true;
    try {
      try {
        this.closeFinishedEvents();
      } catch (err) {
        log.error("close_finished_events", err);
      }
      try {
        this.db.prepare("delete from scan_attempts where at < ?").run(this.now() - REPLAY_MS);
      } catch (err) {
        log.error("prune_scan_attempts", err);
      }
      await this.runDraws().catch((err) => log.error("draw", err));
      const open = this.db.prepare("select id from orders where status in ('creating','waiting','collecting','releasing') order by status <> 'collecting', updated_at limit 200").all() as { id: string }[];
      for (const { id } of open) await this.advance(id);
      const sending = this.db.prepare("select id from payouts where status = 'sending' order by updated_at limit 50").all() as { id: string }[];
      for (const { id } of sending) await this.advancePayout(id);
    } finally {
      this.ticking = false;
    }
  }
  // ---------- fair draws ----------
  /** Reads CKB blocks, mixed into draws so nobody can know the result before entries close. Set by the server. */
  beacon: { tip(): Promise<Block>; at(n: number): Promise<Block> } | null = null;
  /** The first block made at or after `t`, and its parent (made before). Null until the chain has passed `t`. */
  private async firstBlockAfter(t: number): Promise<{ block: Block; prev: Block } | null> {
    const b = this.beacon!, tip = await b.tip();
    if (tip.timestamp < t) return null;
    // Find a block made before `t`, then narrow down. Block times only go up (closely enough: CKB checks them).
    let hi = tip.number, step = 4096, lo = Math.max(0, hi - step);
    while (lo > 0 && (await b.at(lo)).timestamp >= t) { hi = lo; step *= 2; lo = Math.max(0, lo - step); }
    if ((await b.at(lo)).timestamp >= t) return null; // can't happen on a real chain
    while (hi - lo > 1) { const mid = Math.floor((lo + hi) / 2); if ((await b.at(mid)).timestamp >= t) hi = mid; else lo = mid; }
    return { block: await b.at(hi), prev: await b.at(lo) };
  }
  private async runDraws() {
    const due = this.db.prepare("select * from events where draw_at is not null and drawn_at is null and draw_at <= ? and status = 'live'").all(this.now()) as unknown as EventRow[];
    for (const e of due) {
      if (!this.beacon) { log.warn("draw_waiting", { eventId: e.id, why: "no CKB block source" }); continue; }
      const pinned = await this.firstBlockAfter(e.draw_at!);
      if (!pinned) continue; // the chain hasn't reached the draw time yet
      const { block, prev } = pinned;
      const losers = tx(this.db, () => {
        if ((this.eventById(e.id)).drawn_at) return [];
        const entries = this.db.prepare("select * from tickets where event_id = ? and status = 'entry'").all(e.id) as unknown as TicketRow[];
        const ids = entries.map((t) => entryOf(t.id)), won = new Set(pickWinners(e.draw_seed!, block.hash, ids, e.capacity));
        const lost: OrderRow[] = [];
        for (const t of entries) {
          const win = won.has(entryOf(t.id));
          this.db.prepare("update tickets set status = ? where id = ? and status = 'entry'").run(win ? "valid" : "not_picked", t.id);
          const o = this.order(t.order_id);
          if (!win && this.move(o, ["ticketed"], "releasing", "not picked in the draw")) lost.push(o);
        }
        this.db.prepare("update events set drawn_at = ?, draw_block = ?, draw_entries = ? where id = ?").run(this.now(), JSON.stringify({ ...block, prev }), JSON.stringify(ids), e.id);
        log.info("draw", { eventId: e.id, entries: ids.length, seats: e.capacity, block: block.number });
        return lost;
      });
      for (const o of losers) await this.advance(o.id);
    }
  }
  /** Before the draw only the commitment; after it, everything needed to repeat it. */
  drawInfo(eventId: string): { commit: string } | DrawProof {
    const e = this.eventById(eventId);
    if (!e.draw_seed) return { commit: "" };
    const commit = drawCommit(e.draw_seed);
    if (!e.drawn_at) return { commit };
    const { prev, ...block } = JSON.parse(e.draw_block!) as Block & { prev: Block }, entries = JSON.parse(e.draw_entries!) as string[];
    return { commit, seed: e.draw_seed, block, prev, seats: e.capacity, entries, winners: pickWinners(e.draw_seed, block.hash, entries, e.capacity) };
  }

  private closeFinishedEvents() {
    const due = this.db.prepare("select o.* from orders o join events e on e.id = o.event_id where o.status = 'ticketed' and e.ends_at + ? <= ?").all(RELEASE_AFTER_MS, this.now()) as unknown as OrderRow[];
    for (const o of due) tx(this.db, () => {
      if (this.db.prepare("update tickets set status = 'ended' where order_id = ? and status in ('valid','entry')").run(o.id).changes) this.move(o, ["ticketed"], "releasing", "event over, guest never scanned");
    });
  }

  async advance(orderId: string): Promise<void> {
    if (this.busy.has(orderId)) return;
    this.busy.add(orderId);
    try {
      // Several steps can follow straight on from each other (paid -> ticketed -> collected).
      for (let i = 0; i < 4; i++) {
        const o = this.order(orderId);
        await this.step(o);
        if (this.order(orderId).status === o.status) return;
      }
    } catch (err) {
      // Not proof of failure: the row stays as it is and the next tick checks again.
      const o = this.order(orderId), text = (err as Error).message, last = this.lastError.get(orderId);
      if (last?.text !== text || this.now() - last.at > MIN) {
        this.lastError.set(orderId, { text, at: this.now() });
        log.error("order_step", err, { orderId, status: o.status, hash: o.hash, ageSeconds: Math.round((this.now() - o.updated_at) / 1000) });
      }
    } finally {
      this.busy.delete(orderId);
    }
  }

  private async step(o: OrderRow): Promise<void> {
    const now = this.now();
    switch (o.status) {
      case "creating": {
        // Through "releasing", so an invoice that was made late still gets cancelled.
        if (now > o.pay_by - 30_000) return void this.move(o, ["creating"], "releasing", "invoice was never confirmed in time");
        let inv = await this.nodeOf(o.event_id).getInvoice(o.hash);
        if (!inv) {
          const e = this.eventById(o.event_id);
          const left = Math.floor((o.pay_by - now) / 1000);
          await this.nodeOf(o.event_id).newInvoice({ amount: o.amount, hash: o.hash, description: `${o.part === "deposit" ? "Deposit" : "Ticket"}: ${e.title}`.slice(0, 100), expirySeconds: left, lockMs: o.lock_ms, asset: e.asset });
          inv = await this.nodeOf(o.event_id).getInvoice(o.hash);
        }
        if (!inv) return;
        // The guest picks the hash, so make sure it isn't some older, cheaper invoice on this node.
        if (inv.amount !== o.amount) return void this.move(o, ["creating"], "expired", "hash belongs to a different invoice");
        this.db.prepare("update orders set invoice = ? where id = ?").run(inv.invoice, o.id);
        this.move(o, ["creating"], "waiting", "invoice ready");
        return;
      }
      case "waiting": {
        const inv = await this.nodeOf(o.event_id).getInvoice(o.hash);
        const late = now > o.pay_by + GRACE_MS;
        if (!inv) {
          if (late) this.move(o, ["waiting"], "expired", "node does not know this invoice");
          return;
        }
        if (inv.status === "Received") {
          if (!o.pair) return this.issue(o);
          // Two-part order: the ticket waits for both locks. If the other half has failed, or time is up, return both.
          const p = this.order(o.pair);
          if (p.status === "waiting" && (await this.nodeOf(p.event_id).getInvoice(p.hash))?.status === "Received") return this.issueBoth(o.part === "deposit" ? p : o, o.part === "deposit" ? o : p);
          if (late || !["creating", "waiting"].includes(p.status)) return this.releaseBoth(o, "the other part wasn't paid in time");
          return;
        }
        if (inv.status === "Cancelled") return void this.move(o, ["waiting"], "expired", "invoice cancelled on the node");
        // Cancel before freeing the seat, so a late payment can't arrive for a seat someone else now has.
        if (inv.status === "Expired" || late) return o.pair ? this.releaseBoth(o, "not paid in time") : void this.move(o, ["waiting"], "releasing", "not paid in time");
        return;
      }
      case "collecting": {
        const inv = await this.nodeOf(o.event_id).getInvoice(o.hash);
        if (inv?.status === "Paid") return this.collected(o);
        // The node keeps saying "Received" even after it has dropped a lock, so Fiber's longest possible lock decides too.
        if (inv?.status !== "Received" || now > o.pay_by + LONGEST_LOCK_MS) {
          log.error("payment_lost", "guest let in but the payment can no longer be collected", { orderId: o.id, hash: o.hash, amount: o.amount, node: inv?.status ?? "missing" });
          return void this.move(o, ["collecting"], "lost", "lock was gone before it could be collected");
        }
        await this.nodeOf(o.event_id).settle(o.hash, o.secret!);
        if ((await this.nodeOf(o.event_id).getInvoice(o.hash))?.status === "Paid") this.collected(o);
        return;
      }
      case "releasing": {
        const inv = await this.nodeOf(o.event_id).getInvoice(o.hash);
        if (inv && inv.status !== "Cancelled") {
          if (inv.status === "Paid") throw new Error("asked to return money that was already collected");
          await this.nodeOf(o.event_id).cancel(o.hash);
          if ((await this.nodeOf(o.event_id).getInvoice(o.hash))?.status !== "Cancelled") return;
        }
        this.move(o, ["releasing"], "released", "lock cancelled, money is the guest's again");
      }
    }
  }
  private collected(o: OrderRow) {
    tx(this.db, () => {
      if (this.move(o, ["collecting"], "paid", "organizer has the money")) this.db.prepare("update orders set secret = null where id = ?").run(o.id);
    });
  }

  /** The money is locked on the organizer's node: write the ticket first, collect (if "pay now") only after. */
  private issue(o: OrderRow) {
    tx(this.db, () => {
      if (!this.move(o, ["waiting"], o.mode === "now" ? "collecting" : "ticketed", "payment locked, ticket issued")) return;
      // In a draw, a ticket is an entry until the draw. Paid after the draw with every seat gone: straight back.
      const e = this.eventById(o.event_id);
      const full = () => Number((this.db.prepare("select count(*) n from tickets where event_id = ? and status in ('valid','used')").get(e.id) as { n: number }).n) >= e.capacity;
      const status = !e.draw_at ? "valid" : !e.drawn_at ? "entry" : full() ? "not_picked" : "valid";
      this.db.prepare("insert into tickets values (?,?,?,?,?,null,null,?)").run(id("tkt"), o.event_id, o.id, o.pubkey, status, this.now());
      if (status === "not_picked") this.move(o, ["ticketed"], "releasing", "paid after the draw, no seat left");
    });
  }

  /** Both locks of a two-part order are in: the ticket, and the deposit's collection, in one step. */
  private issueBoth(main: OrderRow, dep: OrderRow) {
    tx(this.db, () => {
      if (!this.move(main, ["waiting"], "ticketed", "both parts locked, ticket issued")) return;
      if (!this.move(dep, ["waiting"], "collecting", "deposit locked, collecting it now")) throw new Error("deposit half moved under us");
      this.db.prepare("insert into tickets values (?,?,?,?,?,null,null,?)").run(id("tkt"), main.event_id, main.id, main.pubkey, "valid", this.now());
    });
    void this.advance(dep.id);
  }
  /** One part failed or ran out: return both, so a guest never pays for half a ticket. */
  private releaseBoth(o: OrderRow, why: string) {
    tx(this.db, () => {
      this.move(o, ["creating", "waiting"], "releasing", why);
      if (o.pair) { const p = this.order(o.pair); this.move(p, ["creating", "waiting"], "releasing", why); }
    });
  }

  // ---------- the gate ----------
  addGateKey(eventId: string, label: string, chosen?: string) {
    if (chosen !== undefined && !strong(chosen)) throw new Refusal("weak_key", "Please reload the page and try again.", 400);
    const key = chosen ?? newKey();
    const had = this.db.prepare("select * from gate_keys where key_hash = ?").get(hashKey(key)) as unknown as GateKeyRow | undefined;
    if (had) {
      if (had.event_id !== eventId || had.revoked) throw new Refusal("key_reused", "Please reload the page and try again.", 400);
      return { id: had.id, label: had.label, key };
    }
    const row: GateKeyRow = { id: id("gate"), event_id: eventId, label, key_hash: hashKey(key), revoked: 0, created_at: this.now() };
    this.db.prepare("insert into gate_keys values (:id,:event_id,:label,:key_hash,:revoked,:created_at)").run({ ...row });
    return { id: row.id, label, key };
  }
  revokeGateKey(eventId: string, gateId: string) {
    this.db.prepare("update gate_keys set revoked = 1 where id = ? and event_id = ?").run(gateId, eventId);
  }
  asGate(key: string | undefined) {
    const g = key && (this.db.prepare("select * from gate_keys where key_hash = ? and revoked = 0").get(hashKey(key)) as unknown as GateKeyRow | undefined);
    if (!g) throw new Refusal("forbidden", "This scanner link is not active. Ask the organizer for a new one.", 403);
    return { gate: g, event: this.eventById(g.event_id) };
  }

  private whyNot = (status: string) =>
    status === "refund_owed" ? "This event was cancelled. The organizer still owes this guest a refund." : status === "ended" ? "This event is over." : status === "given_back" ? "The guest handed this ticket back and has their money." : status === "entry" ? "This is a draw entry. The draw hasn't happened yet." : status === "not_picked" ? "This ticket wasn't picked in the draw. The guest has their money back." : "This ticket was cancelled and the payment was released.";

  /** The same gate asking again about the check-in it just made, because the first answer never arrived. */
  private replay(attempt: string | undefined, ticketId: string, gateId: string): ScanResult | null {
    if (!attempt) return null;
    const a = this.db.prepare("select * from scan_attempts where id = ?").get(attempt) as { ticket_id: string; gate_id: string; at: number } | undefined;
    if (!a || a.ticket_id !== ticketId || a.gate_id !== gateId || this.now() - a.at > REPLAY_MS) return null;
    const t = this.ticket(ticketId);
    log.info("scan_replay", { ticketId, gate: gateId });
    return { result: "ok", message: "Let them in", replay: true, payment: t.order.status === "paid" ? "paid" : "collecting" };
  }

  /** The offline gate's list: every ticket's key and payment fingerprint, keyed by a fingerprint of its id. */
  gatePack(gateKey: string | undefined): GatePack {
    const { event } = this.asGate(gateKey);
    const rows = this.db.prepare("select t.id, t.pubkey, t.status, o.mode, o.hash from tickets t join orders o on o.id = t.order_id where t.event_id = ? and t.status in ('valid','used')").all(event.id) as { id: string; pubkey: string; status: string; mode: PayMode; hash: string }[];
    return { eventId: event.id, at: this.now(), tickets: Object.fromEntries(rows.map((r) => [packKey(r.id), { pubkey: r.pubkey, hash: r.mode === "door" ? r.hash : null, used: r.status === "used" }])) };
  }

  /** `scannedAt`: when an offline gate let the guest in; it sends the check-in once it's back online. */
  async scan(gateKey: string | undefined, code: string, attempt?: string, scannedAt?: number): Promise<ScanResult> {
    const { gate, event } = this.asGate(gateKey);
    // Offline check-ins are believed for a few hours: the QR is checked against the time it was scanned.
    if (scannedAt !== undefined && (scannedAt > this.now() + 60_000 || scannedAt < this.now() - OFFLINE_MAX_MS))
      return { result: "invalid", message: "This offline check-in is too old to accept." };
    const when = scannedAt ?? this.now();
    const no = (reason: string, message: string): ScanResult => {
      this.db.prepare("insert into rejections (event_id, gate, reason, at) values (?,?,?,?)").run(event.id, gate.label, reason, this.now());
      return { result: "invalid", message };
    };
    const c = parseGateCode(code);
    if (!c) return no("not_a_ticket", "This is not a Kofa ticket.");
    const t = this.db.prepare("select * from tickets where id = ?").get(c.ticketId) as unknown as TicketRow | undefined;
    if (!t) return no("unknown_ticket", "This ticket does not exist.");
    if (t.event_id !== event.id) return no("other_event", "This ticket is for a different event.");
    // Signature first: until it passes, we don't know this is the guest's phone.
    const sig = verifyGateCode(c, t.pubkey, when);
    if (sig === "bad_signature") return no("bad_signature", "This QR was not made by the ticket owner's phone.");
    if (t.status === "used") {
      const replayed = this.replay(attempt, t.id, gate.id);
      if (replayed) return replayed;
      no("already_used", "");
      return { result: "used", message: "This ticket was already used.", usedAt: t.used_at! };
    }
    if (sig === "stale") return no("stale", "This QR is out of date. It may be a screenshot. Ask the guest to open their ticket.");
    if (t.status !== "valid") return no(t.status, this.whyNot(t.status));

    const o = this.order(t.order_id);
    let secret = o.secret;
    if (o.mode === "door") {
      if (c.secret === "-") return no("no_secret", "This QR is missing its payment. Ask the guest to open their ticket again.");
      const raw = fromB64(c.secret);
      if (raw.length !== 32 || hashSecret(raw) !== o.hash) return no("wrong_secret", "The payment in this QR doesn't match the ticket.");
      secret = `0x${toHex(raw)}`;
      // If the node can't be reached we still let a correctly signed ticket in: the guest can't take
      // the lock back, and the watcher collects as soon as the node answers.
      const inv = await this.nodeOf(o.event_id).getInvoice(o.hash).catch((err) => (log.error("node_unreachable", err, { doing: "scan", orderId: o.id }), undefined));
      if (inv === null || (inv && inv.status !== "Received" && inv.status !== "Paid")) return no("lock_gone", "The payment for this ticket is no longer there.");
    }

    const at = when;
    const first = tx(this.db, () => {
      this.asGate(gateKey); // checked again: the link may have been switched off while we asked the node
      if (!this.db.prepare("update tickets set status = 'used', used_at = ?, gate = ? where id = ? and status = 'valid'").run(at, gate.label, t.id).changes) return false;
      if (attempt) this.db.prepare("insert or ignore into scan_attempts values (?,?,?,?)").run(attempt, t.id, gate.id, at);
      // The secret is saved with the check-in, so a crash right here can't lose the payment.
      if (o.mode === "door") {
        this.db.prepare("update orders set secret = ? where id = ?").run(secret, o.id);
        if (!this.move(o, ["ticketed"], "collecting", `scanned at ${gate.label}`)) throw new Error("valid ticket on an order that isn't ticketed"); // undoes the check-in
      }
      return true;
    });
    if (!first) {
      const again = this.ticket(t.id).ticket;
      if (again.status !== "used") return no(again.status, this.whyNot(again.status));
      const replayed = this.replay(attempt, t.id, gate.id);
      if (replayed) return replayed;
      no("already_used", "");
      return { result: "used", message: "This ticket was already used.", usedAt: again.used_at! };
    }
    await this.advance(o.id);
    return { result: "ok", message: "Let them in", payment: this.order(o.id).status === "paid" ? "paid" : "collecting" };
  }

  // ---------- handing a ticket back ----------
  /** A guest who can't come gets their money back now, not after the event, and the seat goes back on sale. Asking twice is safe. */
  async giveBack(ticketId: string, r: ReturnCode): Promise<void> {
    const { ticket: t, order: o } = this.ticket(ticketId);
    const sig = verifyReturn(r, t.id, t.pubkey, this.now());
    if (sig === "bad_signature") throw new Refusal("forbidden", "Only the phone holding this ticket can hand it back.", 403);
    if (t.status === "given_back") return;
    if (sig === "stale") throw new Refusal("stale", "That request is out of date. Please try again.", 400);
    if (o.mode !== "door") throw new Refusal("not_returnable", "This ticket was paid up front, so only the organizer can refund it.");
    tx(this.db, () => {
      // Only a ticket nobody has scanned. A scan landing at the same moment gets here first or not at all.
      if (!this.db.prepare("update tickets set status = 'given_back' where id = ? and status in ('valid','entry')").run(t.id).changes) throw new Refusal("not_returnable", "This ticket can't be handed back any more.");
      if (!this.move(o, ["ticketed"], "releasing", "guest handed the ticket back")) throw new Error("valid ticket on an order that isn't ticketed"); // undoes it
    });
    await this.advance(o.id);
  }

  // ---------- passing a ticket on ----------
  private passable(t: TicketRow, o: OrderRow) {
    const e = this.eventOf(o);
    if (t.status !== "valid" || e.status !== "live" || e.ends_at <= this.now() || !["ticketed", "paid"].includes(o.status))
      throw new Refusal("not_passable", "This ticket can't be passed on any more.");
  }
  /** The holder's phone offers the ticket to whoever gets the link. A new offer replaces the old one. */
  async offerTicket(ticketId: string, p: PassCode): Promise<void> {
    const { ticket: t, order: o } = this.ticket(ticketId);
    if (!/^[0-9a-f]{64}$/.test(p.offer)) throw new Refusal("bad_request", "Please try again.", 400);
    const sig = verifyPass(p, t.id, t.pubkey, this.now());
    if (sig === "bad_signature") throw new Refusal("bad_signature", "Only the phone holding this ticket can pass it on.", 403);
    if (sig === "stale") throw new Refusal("stale", "That request is out of date. Please try again.", 400);
    this.passable(t, o);
    this.db.prepare("insert into ticket_offers values (?,?,?) on conflict(ticket_id) do update set offer = excluded.offer, created_at = excluded.created_at").run(t.id, p.offer, this.now());
    log.info("ticket_offered", { ticketId: t.id });
  }
  /** The new holder's phone takes the ticket with the code from the link and its own key. The old phone's QR stops working. */
  async claimTicket(ticketId: string, token: string, pubkey: string): Promise<TicketRow> {
    if (!/^[0-9a-f]{64}$/.test(pubkey)) throw new Refusal("bad_key", "Please reload the page and try again.", 400);
    return tx(this.db, () => {
      const { ticket: t, order: o } = this.ticket(ticketId);
      if (t.pubkey === pubkey && t.pubkey !== o.pubkey) return t; // our own claim, answered before but the answer was lost
      const offer = this.db.prepare("select offer from ticket_offers where ticket_id = ?").get(t.id) as { offer: string } | undefined;
      if (!offer || !crypto.timingSafeEqual(Buffer.from(offerOf(token)), Buffer.from(offer.offer))) throw new Refusal("bad_link", "This link has already been used, or a newer one replaced it. Ask for a new link.", 403);
      this.passable(t, o);
      if (this.db.prepare("select 1 from tickets where pubkey = ? union select 1 from orders where pubkey = ?").get(pubkey, pubkey)) throw new Refusal("bad_key", "Please reload the page and try again.", 400);
      this.db.prepare("update tickets set pubkey = ? where id = ? and status = 'valid'").run(pubkey, t.id);
      this.db.prepare("delete from ticket_offers where ticket_id = ?").run(t.id);
      log.info("ticket_passed", { ticketId: t.id });
      return { ...t, pubkey };
    });
  }

  // ---------- cancelling ----------
  /** Every guest who hasn't been scanned gets their lock cancelled. Pay-now guests are marked as owed a refund. */
  async cancelEvent(eventId: string) {
    const toRelease = tx(this.db, () => {
      this.db.prepare("update events set status = 'cancelled' where id = ?").run(eventId);
      const orders = this.db.prepare("select * from orders where event_id = ? and status in ('creating','waiting','ticketed')").all(eventId) as unknown as OrderRow[];
      for (const o of orders) {
        if (!this.move(o, [o.status], "releasing", "event cancelled")) continue;
        // The locked part returns by itself. A deposit already collected is the organizer's to refund, like pay now.
        const owed = o.pair && o.part === null && ["collecting", "paid"].includes(this.order(o.pair).status);
        this.db.prepare(`update tickets set status = '${owed ? "refund_owed" : "returned"}' where order_id = ? and status in ('valid','entry')`).run(o.id);
      }
      this.db.prepare("update tickets set status = 'refund_owed' where event_id = ? and status = 'valid'").run(eventId);
      return orders;
    });
    for (const o of toRelease) await this.advance(o.id);
    return toRelease.length;
  }

  // ---------- paying organizers ----------
  /**
   * What the organizer of this event can withdraw: money collected for it, less payouts that went out or may still
   * go out (with room for their largest possible fee). Money still locked for guests isn't theirs yet.
   */
  payable(eventId: string): number {
    if (this.eventById(eventId).node_url) return 0; // the money is already on the organizer's own node
    const n = (sql: string) => Number((this.db.prepare(sql).get(eventId) as { n: number | null }).n ?? 0);
    return n("select sum(amount) n from orders where event_id = ? and status = 'paid'")
      - n("select sum(amount + iif(status = 'paid', fee, max_fee)) n from payouts where event_id = ? and status in ('sending','paid')");
  }
  payouts(eventId: string) {
    return this.db.prepare("select * from payouts where event_id = ? order by created_at desc limit 100").all(eventId) as unknown as PayoutRow[];
  }
  /** Pays an invoice from the organizer's own wallet out of this event's money. Asking twice with one invoice pays once. */
  async withdraw(eventId: string, invoice: string): Promise<PayoutRow> {
    if (this.eventById(eventId).node_url) throw new Refusal("own_node", "This event's money goes straight to your own node, so there's nothing to withdraw from Kofa.", 400);
    if (!this.payer) throw new Refusal("payouts_off", "Payouts are switched off on this site.", 503);
    const i = await this.fiber.parseInvoice(invoice).catch((e) => {
      if (e instanceof FiberRefused) throw new Refusal("bad_invoice", "That isn't a Fiber invoice. Copy it again from your wallet.", 400);
      log.error("node_unreachable", e, { doing: "parse_invoice" });
      throw new Refusal("node_offline", "Kofa's payment node is offline. Nothing was sent. Try again soon.", 503);
    });
    if (i.currency !== "Fibt") throw new Refusal("bad_invoice", "This site only pays testnet invoices.", 400);
    const asset = this.eventById(eventId).asset;
    if (assetOf(i.udt) !== asset) throw new Refusal("bad_invoice", `This event was paid in ${asset}. Make an invoice for ${asset}.`, 400);
    if (!(i.amount > 0)) throw new Refusal("bad_invoice", "Make an invoice with an amount in it.", 400);
    if (i.expiresAt - this.now() < PAYOUT_MIN_LIFE_MS) throw new Refusal("bad_invoice", "This invoice runs out in less than a minute. Make a new one.", 400);
    const now = this.now(), maxFee = payoutFeeLimit(i.amount);
    const row: PayoutRow = { id: id("pay"), event_id: eventId, hash: i.hash, invoice, amount: i.amount, max_fee: maxFee, fee: null, status: "sending", error: null, expires_at: i.expiresAt, created_at: now, updated_at: now };
    // Saved before the node is asked to pay, so a lost answer is checked later and never paid twice.
    const p = tx(this.db, () => {
      const same = this.db.prepare("select * from payouts where hash = ?").get(i.hash) as unknown as PayoutRow | undefined;
      if (same) {
        if (same.event_id !== eventId) throw new Refusal("bad_invoice", "This invoice was already used. Make a new one.", 400);
        return same;
      }
      if (this.db.prepare("select 1 from orders where hash = ?").get(i.hash)) throw new Refusal("bad_invoice", "This is an invoice for a ticket, not from your wallet.", 400);
      const left = this.payable(eventId);
      if (i.amount + maxFee > left) throw new Refusal("too_much", `That's more than this event has for you: ${left / 1e8} ${asset}, and up to ${maxFee / 1e8} ${asset} goes to network fees.`, 400);
      this.db.prepare("insert into payouts values (:id,:event_id,:hash,:invoice,:amount,:max_fee,:fee,:status,:error,:expires_at,:created_at,:updated_at)").run({ ...row });
      log.info("payout", { payoutId: row.id, eventId, amount: row.amount, status: "sending" });
      return row;
    });
    await this.advancePayout(p.id);
    return this.db.prepare("select * from payouts where id = ?").get(p.id) as unknown as PayoutRow;
  }
  private endPayout(p: PayoutRow, status: "paid" | "failed", fee: number | null, error: string | null) {
    if (this.db.prepare("update payouts set status = ?, fee = ?, error = ?, updated_at = ? where id = ? and status = 'sending'").run(status, fee, error, this.now(), p.id).changes)
      log.info("payout", { payoutId: p.id, eventId: p.event_id, amount: p.amount, status, fee, error });
  }
  async advancePayout(payoutId: string): Promise<void> {
    const key = `payout:${payoutId}`;
    if (this.busy.has(key) || !this.payer) return;
    this.busy.add(key);
    try {
      const p = this.db.prepare("select * from payouts where id = ?").get(payoutId) as unknown as PayoutRow;
      if (p.status !== "sending") return;
      let seen = await this.payer.payment(p.hash);
      if (!seen) {
        // The node has never started it, so it is safe to (re)send. Past its time the node refuses it ("invoice is expired").
        try {
          await this.payer.pay(p.invoice, p.max_fee);
        } catch (e) {
          if (!(e instanceof FiberRefused)) throw e; // unknown: check again next time
          // "already exists": it was sent after all (by us a moment ago, or another copy of the server). Read it below.
          // Any other refusal is a failure only if the node really has no payment for it: then nothing can arrive.
          if (!/already exists/i.test(e.message) && !(await this.payer.payment(p.hash))) return this.endPayout(p, "failed", null, e.message.replace(/^[\w_]+: /, ""));
        }
        seen = await this.payer.payment(p.hash);
      }
      if (seen?.status === "Success") this.endPayout(p, "paid", seen.fee, null);
      else if (seen?.status === "Failed") this.endPayout(p, "failed", null, seen.error ?? "The payment didn't go through.");
    } catch (err) {
      log.error("payout_step", err, { payoutId });
    } finally {
      this.busy.delete(key);
    }
  }

  // ---------- dashboard ----------
  /** Money that isn't moving as it should. The watcher keeps trying the first two by itself. */
  alerts(eventId: string): Alert[] {
    const rows = this.db.prepare(`select status, count(*) count, sum(amount) amount, min(updated_at) since, max(pay_by) + ${LONGEST_LOCK_MS} endsBy from orders
      where event_id = ? and (status = 'lost' or (status in ('releasing','collecting') and updated_at < ?)) group by status order by status desc`).all(eventId, this.now() - STUCK_MS) as unknown as (Omit<Alert, "kind"> & { status: "releasing" | "collecting" | "lost" })[];
    const kind = { releasing: "refund_stuck", collecting: "collect_stuck", lost: "payment_lost" } as const;
    const out: Alert[] = rows.map(({ status, ...r }) => ({ kind: kind[status], ...r }));
    const slow = this.db.prepare("select count(*) count, sum(amount) amount, min(created_at) since, max(expires_at) endsBy from payouts where event_id = ? and status = 'sending' and created_at < ?").get(eventId, this.now() - STUCK_MS) as unknown as Omit<Alert, "kind">;
    if (slow.count) out.push({ kind: "payout_stuck", ...slow });
    return out;
  }
  summary(e: EventRow) {
    // Money counts both halves of a deposit order; the number of orders counts each guest once.
    const rows = this.db.prepare("select status, sum(iif(part is null, 1, 0)) n, sum(amount) total from orders where event_id = ? group by status").all(e.id) as { status: OrderStatus; n: number; total: number }[];
    const sum = (...s: OrderStatus[]) => rows.filter((r) => s.includes(r.status)).reduce((a, r) => a + r.total, 0);
    const n = (...s: OrderStatus[]) => rows.filter((r) => s.includes(r.status)).reduce((a, r) => a + r.n, 0);
    const tickets = this.db.prepare("select t.id, t.status, t.used_at, t.gate, t.created_at, o.status payment from tickets t join orders o on o.id = t.order_id where t.event_id = ? order by t.created_at desc limit 500").all(e.id) as unknown as { id: string; status: string; used_at: number | null; gate: string | null; created_at: number; payment: OrderStatus }[];
    return {
      sold: tickets.length, checkedIn: tickets.filter((t) => t.status === "used").length, unpaidHolds: n("creating", "waiting"),
      locked: sum("ticketed"), collecting: sum("collecting"), paid: sum("paid"), returned: tickets.filter((t) => ["returned", "ended", "given_back"].includes(t.status)).length, lost: n("lost"),
      alerts: this.alerts(e.id), refundsOwed: tickets.filter((t) => t.status === "refund_owed").length, tickets,
      rejections: this.db.prepare("select gate, reason, at from rejections where event_id = ? order by id desc limit 50").all(e.id),
      gates: this.db.prepare("select id, label, revoked, created_at from gate_keys where event_id = ? order by created_at").all(e.id),
    };
  }
}
