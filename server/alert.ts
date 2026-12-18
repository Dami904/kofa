// Tells a person when something needs them: posts a short line to a chat webhook (Discord or Slack).
// Only fixed wording and counts go out: never keys, secrets, invoices or anything about one guest.
import type { Kofa } from "./core.ts";
import { log } from "./log.ts";

export type Send = (text: string) => Promise<void>;
const QUIET_MS = 15 * 60_000;

/** Posts to a Discord or Slack incoming webhook. Both read their own field and ignore the other. */
export function webhook(url: string): Send {
  return async (text) => {
    const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ content: text, text }), signal: AbortSignal.timeout(5000) });
    if (!r.ok) throw new Error(`webhook answered ${r.status}`);
  };
}

export class Watchdog {
  private app: Pick<Kofa, "db" | "fiber" | "alerts" | "now">;
  private send: Send;
  private site: string;
  /** When each problem was last reported, so one problem doesn't flood the chat. */
  private told = new Map<string, number>();
  private nodeDownSince: number | null = null;
  constructor(app: Pick<Kofa, "db" | "fiber" | "alerts" | "now">, send: Send, site = "Kofa") {
    this.app = app;
    this.send = send;
    this.site = site;
  }
  private async tell(key: string, text: string) {
    const now = this.app.now(), last = this.told.get(key);
    if (last !== undefined && now - last < QUIET_MS) return;
    this.told.set(key, now);
    try {
      await this.send(`⚠️ ${this.site}: ${text}`);
      log.info("alert_sent", { key });
    } catch (e) {
      this.told.delete(key); // try again next round
      log.error("alert_failed", e, { key });
    }
  }
  /** Run once a minute. Problems that clear up are reported once more as fixed. */
  async check() {
    const now = this.app.now();
    const up = await this.app.fiber.balances().then(() => true, () => false);
    if (up) {
      if (this.nodeDownSince !== null && this.told.has("node_down")) await this.tellFixed("node_down", "the payment node answers again.");
      this.nodeDownSince = null;
    } else {
      this.nodeDownSince ??= now;
      if (now - this.nodeDownSince >= 2 * 60_000) await this.tell("node_down", `the payment node hasn't answered for ${Math.round((now - this.nodeDownSince) / 60_000)} minutes. Ticket sales are paused; scans still work.`);
    }
    const events = this.app.db.prepare("select id, title from events where ends_at > ? - 15 * 86400000").all(now) as { id: string; title: string }[];
    const words = { refund_stuck: "refunds not through", collect_stuck: "payments not collected", payment_lost: "payments lost", payout_stuck: "payouts not through" } as const;
    for (const e of events)
      for (const a of this.app.alerts(e.id))
        await this.tell(`${a.kind}:${e.id}`, `${a.count} ${words[a.kind]} for "${e.title}". Open its dashboard.`);
  }
  private async tellFixed(key: string, text: string) {
    this.told.delete(key);
    try { await this.send(`✅ ${this.site}: ${text}`); } catch (e) { log.error("alert_failed", e, { key }); }
  }
}
