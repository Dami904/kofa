import { DatabaseSync } from "node:sqlite";
import type { Asset } from "../shared/asset.ts";

export type PayMode = "door" | "now";
export interface EventRow {
  id: string; slug: string; title: string; description: string; venue: string; organizer: string;
  starts_at: number; ends_at: number; price: number; capacity: number; per_device: number;
  mode: PayMode; status: "live" | "cancelled"; admin_hash: string; created_at: number;
  /** 1 = on the home page. 0 = only people with the link. -1 = taken off by whoever runs the site; the organizer can't undo that. */
  listed: number;
  /** What the ticket is priced and paid in. */
  asset: Asset;
  /** Fair draw: when entries close. The seed stays private until the draw; `draw_block` is the CKB block mixed in. */
  draw_at: number | null; draw_seed: string | null; draw_block: string | null; draw_entries: string | null; drawn_at: number | null;
}
/**
 * creating   saved here, invoice not confirmed on the node yet
 * waiting    invoice open, guest has not paid
 * ticketed   money locked on the organizer's node, ticket issued
 * collecting we want the money: keep settling until the node says Paid
 * releasing  we want it returned: keep cancelling until the node says Cancelled
 * paid / released / expired are final. "lost" is final and needs a person.
 */
export type OrderStatus = "creating" | "waiting" | "ticketed" | "collecting" | "releasing" | "paid" | "released" | "expired" | "lost";
export interface OrderRow {
  id: string; event_id: string; hash: string; pubkey: string; device: string; mode: PayMode; amount: number;
  secret: string | null; invoice: string | null; status: OrderStatus; pay_by: number; lock_ms: number; created_at: number; updated_at: number;
}
/** entry: in a draw that hasn't run yet. not_picked: lost the draw, money returned. */
export type TicketStatus = "valid" | "used" | "returned" | "refund_owed" | "ended" | "given_back" | "entry" | "not_picked";
export interface TicketRow { id: string; event_id: string; order_id: string; pubkey: string; status: TicketStatus; used_at: number | null; gate: string | null; created_at: number }
export interface GateKeyRow { id: string; event_id: string; label: string; key_hash: string; revoked: number; created_at: number }

/** sending: saved, maybe sent, not confirmed. paid and failed are final; failed money is available again. */
export type PayoutStatus = "sending" | "paid" | "failed";
export interface PayoutRow { id: string; event_id: string; hash: string; invoice: string; amount: number; max_fee: number; fee: number | null; status: PayoutStatus; error: string | null; expires_at: number; created_at: number; updated_at: number }

export type Db = DatabaseSync;
export function openDb(file: string): Db {
  const db = new DatabaseSync(file);
  db.exec(`
    pragma busy_timeout = 5000; pragma journal_mode = wal; pragma synchronous = full; pragma foreign_keys = on;
    create table if not exists events (
      id text primary key, slug text unique not null, title text not null, description text not null, venue text not null, organizer text not null,
      starts_at integer not null, ends_at integer not null, price integer not null check (price > 0), capacity integer not null, per_device integer not null,
      mode text not null, status text not null, admin_hash text not null, created_at integer not null) strict;
    create table if not exists orders (
      id text primary key, event_id text not null references events(id), hash text unique not null, pubkey text unique not null, device text not null,
      mode text not null, amount integer not null, secret text, invoice text, status text not null, pay_by integer not null, lock_ms integer not null,
      created_at integer not null, updated_at integer not null) strict;
    create index if not exists orders_event on orders(event_id, status);
    create index if not exists orders_status on orders(status);
    create table if not exists tickets (
      id text primary key, event_id text not null references events(id), order_id text unique not null references orders(id), pubkey text not null,
      status text not null, used_at integer, gate text, created_at integer not null) strict;
    create index if not exists tickets_event on tickets(event_id);
    -- One open offer per ticket: the fingerprint of the code in the link that passes it on. Never the code itself.
    create table if not exists ticket_offers (ticket_id text primary key references tickets(id), offer text not null, created_at integer not null) strict;
    create table if not exists gate_keys (
      id text primary key, event_id text not null references events(id), label text not null, key_hash text unique not null, revoked integer not null, created_at integer not null) strict;
    create table if not exists scan_attempts (id text primary key, ticket_id text not null, gate_id text not null, at integer not null) strict;
    create table if not exists rejections (id integer primary key, event_id text not null, gate text not null, reason text not null, at integer not null) strict;
    create table if not exists payouts (
      id text primary key, event_id text not null references events(id), hash text unique not null, invoice text not null, amount integer not null check (amount > 0),
      max_fee integer not null, fee integer, status text not null, error text, expires_at integer not null, created_at integer not null, updated_at integer not null) strict;
    create index if not exists payouts_status on payouts(status);
    create table if not exists history (id integer primary key, order_id text not null, status text not null, note text not null, at integer not null) strict;
  `);
  // Added later: databases made before this keep their events, all public.
  // Checked inside one locked step: the server and `deploy:hide` may open an old database at the same moment.
  tx(db, () => {
    if (!db.prepare("select 1 from pragma_table_info('events') where name = 'listed'").get()) db.exec("alter table events add column listed integer not null default 1");
    if (!db.prepare("select 1 from pragma_table_info('events') where name = 'asset'").get()) db.exec("alter table events add column asset text not null default 'CKB' check (asset in ('CKB','RUSD'))");
    if (!db.prepare("select 1 from pragma_table_info('events') where name = 'draw_at'").get())
      db.exec("alter table events add column draw_at integer; alter table events add column draw_seed text; alter table events add column draw_block text; alter table events add column draw_entries text; alter table events add column drawn_at integer;");
  });
  return db;
}

/** All or nothing. The work inside must be synchronous, which also means nothing else can run between its steps. */
export function tx<T>(db: Db, fn: () => T): T {
  db.exec("begin immediate");
  try {
    const r = fn();
    db.exec("commit");
    return r;
  } catch (e) {
    db.exec("rollback");
    throw e;
  }
}
