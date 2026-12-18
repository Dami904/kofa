import { api, day, explorer, shannons, usePoll, type RecordView } from "./lib.ts";
import { Link, Loading, Notice, PageHead, Problem } from "./ui.tsx";

/** Where the money from every public event is now. Totals only, nothing about any one guest. */
export function RecordPage() {
  const { data: d, error, reload } = usePoll(() => api<RecordView>("/record"), 10_000, []);
  if (!d && error) return <Problem title="The record didn't load" text={error.message} onRetry={reload} />;
  if (!d) return <main className="wrap page"><Loading what="the record" /></main>;
  const t = d.totals, r = d.totalsByAsset?.RUSD;
  return (
    <main>
      <PageHead eyebrow="Public record" title="Where the money is" lead="Every public event on Kofa, and what happened to its ticket money. With pay at the door, organizers are paid only for guests who were let in." />
      <p className="proof-link"><Link href="/proof">Every money move as a signed receipt you can check →</Link></p>
      <div className="wrap page">
      {error && <Notice kind="bad">Couldn't refresh: {error.message}</Notice>}
      <div className="tiles four">
        <div className="tile"><span>Tickets</span><b>{t.sold}</b><em>{t.letIn} let in</em></div>
        <div className="tile lk"><span>Locked now</span><b>{shannons(t.locked)}</b><em>{t.pending ? `${shannons(t.pending)} more on its way` : "Guests' money, waiting"}</em></div>
        <div className="tile ok"><span>Paid</span><b>{shannons(t.paid)}</b><em>{t.refundsOwed ? `${shannons(t.refundsOwed)} owed back to guests` : "Guest let in, or pay now"}</em></div>
        <div className="tile"><span>Returned to guests</span><b>{shannons(t.returned)}</b><em>{t.lost ? `${shannons(t.lost)} lost by organizers` : "Cancelled, handed back or no-show"}</em></div>
      </div>
      {r && (r.sold > 0) && <div className="tiles four">
        <div className="tile"><span>RUSD tickets</span><b>{r.sold}</b><em>{r.letIn} let in</em></div>
        <div className="tile lk"><span>RUSD locked now</span><b>{shannons(r.locked, "RUSD")}</b><em>{r.pending ? `${shannons(r.pending, "RUSD")} more on its way` : "Priced in US dollars"}</em></div>
        <div className="tile ok"><span>RUSD paid</span><b>{shannons(r.paid, "RUSD")}</b><em>{r.refundsOwed ? `${shannons(r.refundsOwed, "RUSD")} owed back` : "Guest let in, or pay now"}</em></div>
        <div className="tile"><span>RUSD returned</span><b>{shannons(r.returned, "RUSD")}</b><em>{r.lost ? `${shannons(r.lost, "RUSD")} lost` : "Cancelled, handed back or no-show"}</em></div>
      </div>}
      <section className="panel">
        <h2>By event</h2>
        {d.events.length ? (
          <table className="table stack"><thead><tr><th>Event</th><th>Tickets</th><th>Let in</th><th>Locked</th><th>On its way</th><th>Paid</th><th>Returned</th></tr></thead>
            <tbody>{d.events.map((e) => <tr key={e.slug}><td className="wide" data-label="Event"><Link href={`/e/${e.slug}`}>{e.title}</Link><small>{day(e.startsAt)} · {e.mode === "door" ? "Pay at the door" : "Pay now"}{e.status === "cancelled" ? " · Cancelled" : ""}</small></td><td data-label="Tickets">{e.sold}</td><td data-label="Let in">{e.letIn}</td><td data-label="Locked">{shannons(e.locked, e.asset)}</td><td data-label="On its way">{shannons(e.pending, e.asset)}</td><td data-label="Paid">{shannons(e.paid, e.asset)}{e.refundsOwed > 0 && <small>{shannons(e.refundsOwed)} to refund</small>}</td><td data-label="Returned">{shannons(e.returned, e.asset)}{e.lost > 0 && <small>{shannons(e.lost)} lost by the organizer</small>}</td></tr>)}</tbody></table>
        ) : <p className="muted">No tickets sold yet. The first one shows up here.</p>}
      </section>
      <section className="panel">
        <h2>Can I check this myself?</h2>
        <p>Partly. Fiber payments are private: they pass between two nodes and never appear on the CKB chain one by one. So these numbers come from Kofa, which counts money as paid or returned only after the organizer's node confirms it.</p>
        <p>{d.channels.length ? <>What is on the chain is the channel the money moves through, from the test wallet to the organizer: {d.channels.map((tx, i) => <span key={tx}>{i > 0 && ", "}<a href={explorer(tx)} target="_blank" rel="noreferrer">{d.channels.length > 1 ? `channel ${i + 1}` : "see it on CKB"}</a></span>)}.</> : "You can also watch one payment yourself: buy a ticket and follow the balances under it."}</p>
      </section>
      </div>
    </main>
  );
}
