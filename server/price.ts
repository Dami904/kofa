// The price of mainnet CKB in a few currencies, for showing estimates. See docs/API_NOTES.md (CoinGecko).
import { CURRENCIES } from "../shared/money.ts";
import { log } from "./log.ts";

const URL_ = `https://api.coingecko.com/api/v3/simple/price?ids=nervos-network&vs_currencies=${CURRENCIES.join(",")}&include_last_updated_at=true`;
const FRESH_MS = 10 * 60_000;
export interface Price { perCkb: Record<string, number>; at: number; source: string }

export class Prices {
  private last: Price | null = null;
  private askedAt = -Infinity;
  private asking: Promise<void> | null = null;
  private fetcher: typeof fetch;
  private now: () => number;
  constructor(fetcher: typeof fetch = fetch, now: () => number = Date.now) {
    this.fetcher = fetcher;
    this.now = now;
  }
  /** The latest good price, or null if there has never been one. Asks the source at most once every 10 minutes. */
  async get(): Promise<Price | null> {
    if (this.now() - this.askedAt >= FRESH_MS) {
      this.askedAt = this.now();
      this.asking ??= this.ask().finally(() => { this.asking = null; });
    }
    if (this.asking) await this.asking;
    return this.last;
  }
  private async ask() {
    try {
      const r = await this.fetcher(URL_, { signal: AbortSignal.timeout(5_000), headers: { accept: "application/json" } });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const j = ((await r.json()) as Record<string, Record<string, unknown>>)["nervos-network"] ?? {};
      const perCkb = Object.fromEntries(CURRENCIES.flatMap((c) => (typeof j[c] === "number" && Number.isFinite(j[c]) && (j[c] as number) > 0 ? [[c, j[c] as number]] : [])));
      if (!Object.keys(perCkb).length) throw new Error("no usable prices in the answer");
      const at = typeof j.last_updated_at === "number" ? j.last_updated_at * 1000 : this.now();
      this.last = { perCkb, at, source: "CoinGecko" };
    } catch (e) {
      log.error("price_unavailable", e, { kept: this.last ? "last good price" : "none" });
    }
  }
}
