// Every money move on every ticket, signed and chained. This page checks each signature in your own browser.
import { useMemo, useState } from "react";
import { checkReceipts, type Receipt } from "../../shared/receipt.ts";
import { api, day, shannons, timeSec, usePoll } from "./lib.ts";
import { Copy, Loading, Notice, PageHead, Problem } from "./ui.tsx";

interface ReceiptsView { key: string; pqKey: string; after: number; receipts: Receipt[]; head: string }
const PAGE = 200;
/** Every receipt, page by page. A key that changes partway is reported, not mixed in. */
async function loadAll(): Promise<ReceiptsView> {
  const first = await api<ReceiptsView>("/receipts");
  const all = [...first.receipts];
  for (let last = first.receipts; last.length >= PAGE; ) {
    const next = await api<ReceiptsView>(`/receipts?after=${last.at(-1)!.seq}`);
    if (next.key !== first.key || next.pqKey !== first.pqKey) throw new Error("Kofa's receipt keys changed while loading. Reload the page.");
    all.push(...next.receipts);
    last = next.receipts;
  }
  return { ...first, receipts: all };
}
const WHAT: Record<Receipt["kind"], string> = { locked: "Payment locked, ticket made", let_in: "Guest let in", paid: "Organizer paid", returned: "Returned to the guest", lost: "Lock ran out (needs a person)" };

export function ProofPage() {
  const { data: d, error, reload } = usePoll(loadAll, 60_000, []);
  const [find, setFind] = useState(() => location.hash.slice(1));
  const check = useMemo(() => (d ? checkReceipts(d, d.receipts) : null), [d]);
  if (!d && error) return <Problem title="The receipts didn't load" text={error.message} onRetry={reload} />;
  if (!d || !check) return <main className="wrap page"><Loading what="the receipts" /></main>;
  const q = find.trim().toLowerCase();
  const shown = (q ? d.receipts.filter((r) => r.payment.includes(q)) : d.receipts).slice().reverse().slice(0, 200);
  return (
    <main className="wrap page proof">
      <PageHead eyebrow="Public proof" title="Every ticket's money, signed" lead="Fiber payments are private, so there's no public transaction to point to. Instead, Kofa signs a receipt every time ticket money moves, and links each to the one before. Your browser just checked them all." />
      {check.ok
        ? <Notice kind="good" title={`${d.receipts.length === 1 ? "1 receipt" : `${d.receipts.length} receipts`} checked in your browser`}>Each receipt carries two signatures from Kofa, ed25519 and the post-quantum ML-DSA-65, and none is missing, changed or out of order. Save the latest digest: if Kofa ever rewrote history, it would no longer match.</Notice>
        : <Notice kind="bad" title="These receipts don't check out">Receipt {check.seq}: {check.why}. Please tell the people who run this site.</Notice>}
      <section className="panel">
        <dl className="facts">
          <div><dt>Receipt key (ed25519)</dt><dd><code className="mono wrapall">{d.key}</code></dd></div>
          <div><dt>Post-quantum key (ML-DSA-65)</dt><dd><code className="mono">{d.pqKey.slice(0, 24)}…{d.pqKey.slice(-12)}</code> <Copy text={d.pqKey}>Copy</Copy></dd></div>
          <div><dt>Latest digest</dt><dd><code className="mono wrapall">{d.head}</code> <Copy text={d.head}>Copy</Copy></dd></div>
        </dl>
        <p className="fine">Check it yourself without this page: <code>pnpm verify:receipts https://kofa-tickets.vercel.app</code>. Both signatures must hold, so a receipt stays trustworthy even against future quantum computers. Buyers stay anonymous: a receipt names the payment's fingerprint, which only the payer's own wallet can match.</p>
      </section>
      <section className="panel">
        <label className="field">Find my payment (its hash, from your wallet)<input value={find} placeholder="0x…" onChange={(x) => setFind(x.target.value)} /></label>
        {shown.length ? <div className="tablewrap"><table className="table">
          <thead><tr><th>#</th><th>What happened</th><th>Amount</th><th>Payment</th><th>Time</th></tr></thead>
          <tbody>{shown.map((r) => <tr key={r.seq}><td>{r.seq}</td><td>{WHAT[r.kind] ?? r.kind}</td><td>{shannons(r.amount, r.asset as "CKB")}</td><td className="mono">{r.payment.slice(0, 10)}…{r.payment.slice(-6)}</td><td>{day(r.at)}, {timeSec(r.at)}</td></tr>)}</tbody>
        </table></div> : <p className="muted">{q ? "No receipt for that payment." : "No ticket money has moved yet."}</p>}
      </section>
    </main>
  );
}
