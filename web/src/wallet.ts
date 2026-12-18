// The tickets this phone holds. Each ticket's seed is made here and saved before we order,
// so a lost connection or a closed tab can never leave a payment without its ticket.
import { fromB64, gateCode, ticketCheck, ticketKeys, toB64 } from "../../shared/ticket.ts";

/**
 * `seed` makes this phone's signing key, and the payment secret too, unless the ticket was passed to us:
 * then `secret` is the one that came in the link (pay at the door only).
 */
export interface Held { seed: string; secret?: string; claim?: string; slug: string; title: string; mode: "door" | "now"; at: number; orderId?: string; ticketId?: string }
type Store = Pick<Storage, "getItem" | "setItem">;
const KEY = "kofa.tickets";

export class Wallet {
  store: Store;
  constructor(store: Store) { this.store = store; }
  all(): Held[] {
    try {
      const v = JSON.parse(this.store.getItem(KEY) ?? "[]");
      return Array.isArray(v) ? v : [];
    } catch {
      return [];
    }
  }
  /** Throws if this browser refuses to save (private mode, storage full): better no sale than a lost ticket. */
  private save(list: Held[]) {
    const text = JSON.stringify(list);
    this.store.setItem(KEY, text);
    if (this.store.getItem(KEY) !== text) throw new Error("not saved");
  }
  /** Picks up an order we never got an answer for, instead of starting a second one. */
  start(e: { slug: string; title: string; mode: "door" | "now" }): Held {
    const open = this.all().find((h) => h.slug === e.slug && !h.orderId && !h.ticketId);
    if (open) return open;
    const h: Held = { seed: toB64(crypto.getRandomValues(new Uint8Array(32))), slug: e.slug, title: e.title, mode: e.mode, at: Date.now() };
    this.save([h, ...this.all()]);
    return h;
  }
  /** A ticket passed to this phone, saved before we claim it. */
  add(h: Held) { this.save([h, ...this.all()]); }
  update(seed: string, change: Partial<Held>) {
    this.save(this.all().map((h) => (h.seed === seed ? { ...h, ...change } : h)));
  }
  drop(seed: string) { this.save(this.all().filter((h) => h.seed !== seed)); }
  byOrder = (id: string) => this.all().find((h) => h.orderId === id);
  byTicket = (id: string) => this.all().find((h) => h.ticketId === id);
  /**
   * From a private ticket link. `check` comes from the server, so a mistyped or forged link is refused.
   * A ticket already here is kept, unless it is the one that doesn't match.
   */
  import(h: Held, check: string): boolean {
    if (!h.ticketId || !seedMatches(h.seed, check)) return false;
    const had = this.byTicket(h.ticketId);
    if (had && seedMatches(had.seed, check)) return false;
    this.save([h, ...this.all().filter((x) => !had || x.seed !== had.seed)]);
    return true;
  }
}

export function seedMatches(seed: string, check: string) {
  try {
    const raw = fromB64(seed);
    return raw.length === 32 && ticketCheck(ticketKeys(raw).pubkey) === check;
  } catch {
    return false;
  }
}

/** A long random key made in this browser, so a form sent twice after a lost answer makes one thing. */
export const newKey = () => toB64(crypto.getRandomValues(new Uint8Array(32)));

/**
 * What a failed request means. "no": the server clearly refused, nothing was made.
 * "unknown": it may have gone through (no answer, or the server broke partway).
 */
export function outcome(status: number, code: string): "no" | "unknown" {
  // 408, 425 and 499 come from proxies giving up: the request may still have been done.
  if (status >= 400 && status < 500 && ![408, 425, 499].includes(status)) return "no";
  // These two are raised before anything is saved.
  if (status === 503 && (code === "node_offline" || code === "no_room")) return "no";
  return "unknown";
}

export const orderKeys = (h: Held) => {
  const k = ticketKeys(fromB64(h.seed));
  return { pubkey: k.pubkey, hash: h.mode === "door" ? k.hash : undefined };
};
export const liveCode = (h: Held, now: number) => {
  const k = ticketKeys(fromB64(h.seed));
  return gateCode(h.ticketId!, k.signKey, h.mode === "door" ? (h.secret ? fromB64(h.secret) : k.secret) : null, now);
};
