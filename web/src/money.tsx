// Earnings in the organizer's own money: an estimate at today's mainnet CKB price, clearly labelled.
import { useEffect, useState } from "react";
import { CURRENCIES, currencyFor, localEstimate } from "../../shared/money.ts";
import { api } from "./lib.ts";

interface Price { perCkb: Record<string, number>; at: number; source: string }
let shared: Promise<Price | null> | null = null;
const loadPrice = () => (shared ??= api<{ price: Price | null }>("/price").then((r) => r.price, () => null));
const KEY = "kofa.currency";

export function useLocalMoney() {
  const [price, setPrice] = useState<Price | null>(null);
  const [cur, setCur] = useState(() => { try { return localStorage.getItem(KEY) ?? currencyFor(navigator.language); } catch { return currencyFor(navigator.language); } });
  useEffect(() => { void loadPrice().then(setPrice); }, []);
  const choose = (c: string) => { setCur(c); try { localStorage.setItem(KEY, c); } catch { /* private mode: just not remembered */ } };
  const rate = price?.perCkb[cur];
  return { price, cur, choose, show: (ckb: number) => (rate ? localEstimate(ckb, rate, cur) : null) };
}

/** "≈ ₦9.40" after a price, for guests. Shows nothing when there's no price. */
export function LocalPrice({ ckb }: { ckb: number }) {
  const m = useLocalMoney(), v = m.show(ckb);
  return v ? <span className="localprice" title="At today's mainnet CKB price. Testnet CKB has no value."> ≈ {v} est.</span> : null;
}

/** The organizer's earnings, in their money, with what it means and how to really get it. */
export function LocalEarnings({ collectedCkb, lockedCkb }: { collectedCkb: number; lockedCkb: number }) {
  const m = useLocalMoney();
  if (!m.price) return null;
  const when = new Date(m.price.at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
  return (
    <div className="localmoney">
      <div className="localmoney-head">
        <strong>In your money (estimate)</strong>
        <label className="sr-only" htmlFor="local-cur">Currency</label>
        <select id="local-cur" value={m.cur} onChange={(e) => m.choose(e.target.value)}>
          {CURRENCIES.filter((c) => m.price!.perCkb[c]).map((c) => <option key={c} value={c}>{c.toUpperCase()}</option>)}
        </select>
      </div>
      <p>Collected: <b>{m.show(collectedCkb) ?? "-"}</b> · Still locked for guests: <b>{m.show(lockedCkb) ?? "-"}</b></p>
      <p className="fine">At the mainnet CKB price from {m.price.source}, {when}. This event uses testnet CKB, which has no cash value. On mainnet you'd turn CKB into {m.cur.toUpperCase()} by withdrawing to your own wallet and selling on an exchange that offers it; Kofa doesn't do that step.</p>
    </div>
  );
}
