import { useCallback, useEffect, useRef, useState } from "react";
import { toHex } from "../../shared/ticket.ts";
import type { Asset } from "../../shared/asset.ts";
export type { Asset };
import type { DrawProof } from "../../shared/draw.ts";
import type { Cover } from "../../shared/covers.ts";
import { Wallet } from "./wallet.ts";

export interface EventView { slug: string; title: string; description: string; venue: string; organizer: string; startsAt: number; endsAt: number; priceCkb: number; capacity: number; left: number; perDevice: number; mode: "door" | "now"; status: "live" | "cancelled"; listed: boolean; asset?: Asset; drawAt?: number | null; draw?: { commit: string } | DrawProof; inviteOnly?: boolean; depositCkb?: number; ownNode?: boolean; cover?: Cover }
export type Payment = "creating" | "waiting" | "ticketed" | "collecting" | "releasing" | "paid" | "released" | "expired" | "lost";
export interface OrderView { id: string; status: Payment; amountCkb: number; invoice: string | null; deposit?: { amountCkb: number; status: Payment; invoice: string | null } | null; payBy: number; ticketId: string | null; demoWallet: boolean; event: EventView; now: number }
export interface TicketView { id: string; check: string; status: "valid" | "used" | "returned" | "refund_owed" | "ended" | "given_back" | "entry" | "not_picked"; usedAt: number | null; payment: Payment; amountCkb: number; event: EventView; now: number }
export interface AdminView { ownNodeHost?: string | null; invites?: { total: number; used: number };
  event: EventView; hidden: boolean; sold: number; checkedIn: number; unpaidHolds: number; locked: number; collecting: number; paid: number; returned: number; lost: number; refundsOwed: number;
  alerts: { kind: "refund_stuck" | "collect_stuck" | "payment_lost" | "payout_stuck"; count: number; amount: number; since: number; endsBy: number }[];
  tickets: { id: string; status: TicketView["status"]; used_at: number | null; gate: string | null; created_at: number; payment: Payment }[];
  rejections: { gate: string; reason: string; at: number }[];
  gates: { id: string; label: string; revoked: number; created_at: number }[];
  node: { canReceive: number; held: number; spendable: number } | null;
  payable?: number; payoutsOn?: boolean;
  payouts?: PayoutView[];
}
export interface PayoutView { id: string; status: "sending" | "paid" | "failed"; amountCkb: number; feeCkb: number | null; error: string | null; createdAt: number }

export interface Sums { sold: number; letIn: number; locked: number; pending: number; paid: number; returned: number; lost: number; refundsOwed: number }
export interface RecordView { totalsByAsset?: Record<Asset, Sums>; events: (Sums & { slug: string; title: string; asset?: Asset; mode: "door" | "now"; status: "live" | "cancelled"; startsAt: number })[]; totals: Sums; channels: string[] }

/** `status` 0 means we got no clear answer: the request may or may not have gone through. */
export class ApiError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) { super(message); this.status = status; this.code = code; }
}
export async function api<T>(path: string, opts: { method?: string; body?: unknown; headers?: Record<string, string> } = {}): Promise<T> {
  let r: Response;
  try {
    r = await fetch(`/api${path}`, {
      method: opts.method ?? (opts.body === undefined ? "GET" : "POST"), headers: { "content-type": "application/json", ...opts.headers },
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body), signal: AbortSignal.timeout(20_000),
    });
  } catch {
    throw new ApiError(0, "offline", "We couldn't reach Kofa. Check your connection and try again.");
  }
  const d = await r.json().catch(() => null);
  if (d === null) throw new ApiError(0, "offline", "We couldn't reach Kofa. Please try again in a moment.");
  if (!r.ok) throw new ApiError(r.status, d.error ?? "error", d.message ?? "Something went wrong. Please try again.");
  return d as T;
}
export const errorText = (e: unknown) => (e instanceof ApiError ? e.message : "Something went wrong. Please try again.");

/** Loads, then keeps checking. Old data stays on screen if a later check fails. */
export function usePoll<T>(load: (() => Promise<T>) | null, every: number, deps: unknown[]) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const again = useRef<() => void>(() => {});
  useEffect(() => {
    setData(null);
    setError(null);
    if (!load) return;
    let live = true, timer = 0, running = false;
    const go = async () => {
      if (running) return;
      running = true;
      clearTimeout(timer);
      try {
        const d = await load();
        if (live) { setData(d); setError(null); }
      } catch (e) {
        if (live) setError(e instanceof ApiError ? e : new ApiError(0, "error", errorText(e)));
      }
      running = false;
      if (live && every) timer = window.setTimeout(go, every);
    };
    again.current = () => void go();
    const wake = () => document.visibilityState === "visible" && void go();
    document.addEventListener("visibilitychange", wake);
    void go();
    return () => { live = false; clearTimeout(timer); document.removeEventListener("visibilitychange", wake); };
  }, deps);
  return { data, error, reload: useCallback(() => again.current(), []) };
}
/** Ticks every second, using the server's clock when we know it. */
export function useNow(serverNow?: number) {
  const offset = useRef(0);
  useEffect(() => { if (serverNow) offset.current = serverNow - Date.now(); }, [serverNow]);
  const [now, setNow] = useState(() => (serverNow ?? Date.now()));
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now() + offset.current), 1000);
    return () => clearInterval(t);
  }, []);
  return now;
}

// ---------- addresses ----------
export function go(to: string, replace = false) {
  history[replace ? "replaceState" : "pushState"](null, "", to);
  dispatchEvent(new PopStateEvent("popstate"));
  if (!to.includes("#")) scrollTo(0, 0);
}
/** Reads a key from the part of the address after #, which browsers never send to a server, then hides it. */
export function takeHash(): string {
  const h = location.hash.slice(1);
  if (h) history.replaceState(null, "", location.pathname + location.search);
  return h;
}

// ---------- saved in this browser ----------
export const wallet = new Wallet({
  getItem: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  setItem: (k, v) => localStorage.setItem(k, v),
});
const read = <T,>(k: string, or: T): T => { try { return (JSON.parse(localStorage.getItem(k) ?? "null") as T) ?? or; } catch { return or; } };
const write = (k: string, v: unknown) => { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } };
export function deviceId(): string {
  const had = read<string>("kofa.device", "");
  if (had) return had;
  const id = toHex(crypto.getRandomValues(new Uint8Array(16)));
  write("kofa.device", id);
  return id;
}
export interface Run { slug: string; title: string; key: string }
export const myEvents = () => read<Run[]>("kofa.events", []);
export const saveEvent = (r: Run) => write("kofa.events", [r, ...myEvents().filter((x) => x.slug !== r.slug)]);
export const gateKey = () => read<string>("kofa.gate", "");
export const saveGateKey = (k: string) => write("kofa.gate", k);

// ---------- words ----------
/** An amount in whole coins: "5 CKB", "2.5 RUSD". Older servers don't say the coin, so CKB is the default. */
export const ckb = (n: number, asset: Asset = "CKB") => `${n.toLocaleString("en", { maximumFractionDigits: 8 })} ${asset}`;
/** An amount in base units (8 decimals for both coins). */
export const shannons = (n: number, asset: Asset = "CKB") => ckb(n / 100_000_000, asset);
const f = (o: Intl.DateTimeFormatOptions) => (t: number) => new Intl.DateTimeFormat(undefined, o).format(t);
export const day = f({ weekday: "short", day: "numeric", month: "short" });
export const time = f({ hour: "numeric", minute: "2-digit" });
export const timeSec = f({ hour: "numeric", minute: "2-digit", second: "2-digit" });
export const when = (e: { startsAt: number; endsAt: number }) =>
  day(e.startsAt) === day(e.endsAt) ? `${day(e.startsAt)}, ${time(e.startsAt)} to ${time(e.endsAt)}` : `${day(e.startsAt)}, ${time(e.startsAt)} to ${day(e.endsAt)}, ${time(e.endsAt)}`;
export const explorer = (tx: string) => `https://testnet.explorer.nervos.org/transaction/${tx}`;
export const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en")} ${n === 1 ? one : many}`;
