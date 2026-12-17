import { useEffect, useRef, useState } from "react";
import { api, ApiError, ckb, deviceId, errorText, go, usePoll, useNow, wallet, when, type EventView, type OrderView } from "./lib.ts";
import { orderKeys, outcome } from "./wallet.ts";
import { seatsText } from "./home.tsx";
import { Copy, Link, Loading, Notice, PageHead, Problem, Qr, Share } from "./ui.tsx";

export const modeWords = (m: "door" | "now") =>
  m === "door"
    ? { name: "Pay at the door", short: "Your payment is locked when you buy. The organizer gets it when your ticket is scanned. If the event doesn't happen, or you don't come, it comes back to you." }
    : { name: "Pay now", short: "The organizer gets your payment as soon as your ticket is made. If the event is cancelled, they must refund you themself." };

export function EventPage({ slug }: { slug: string }) {
  const { data: e, error, reload } = usePoll(() => api<EventView>(`/events/${slug}`), 15_000, [slug]);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  if (!e && error) return error.status === 404 ? <Problem title="No such event" text="This link may be mistyped, or the event was removed." /> : <Problem title="This page didn't load" text={error.message} onRetry={reload} />;
  if (!e) return <main className="wrap page"><Loading what="the event" /></main>;
  const mine = wallet.all().filter((h) => h.slug === slug && h.ticketId);
  const over = e.endsAt < Date.now(), open = e.status === "live" && !over && e.left > 0;
  const m = modeWords(e.mode);

  const buy = async () => {
    setBusy(true);
    setProblem("");
    let h;
    try { h = wallet.start(e); } catch {
      setBusy(false);
      return setProblem("This browser won't save your ticket, so we stopped before you paid. Private windows often do this. Try a normal window.");
    }
    try {
      const o = await api<OrderView>(`/events/${slug}/orders`, { body: { ...orderKeys(h), device: deviceId() } });
      wallet.update(h.seed, { orderId: o.id });
      go(`/pay/${o.id}`);
    } catch (err) {
      // A clear "no" means nothing was made. Anything else may have worked, so the ticket key stays and the next try reuses it.
      const sure = err instanceof ApiError && outcome(err.status, err.code) === "no";
      if (sure) wallet.drop(h.seed);
      setProblem(sure ? errorText(err) : `${errorText(err)} Press Get a ticket again: it picks up the same seat, never a second one.`);
      setBusy(false);
    }
  };
  const story: [string, string][] = e.mode === "door"
    ? [["You buy", `${ckb(e.priceCkb)} is locked. It is still yours.`], ["You walk in", "The gate scans your phone and the organizer is paid."], ["Plans change", "Hand the ticket back, or the event is cancelled, and it returns to you."]]
    : [["You buy", `${ckb(e.priceCkb)} goes to the organizer when your ticket is made.`], ["You walk in", "The gate scans your phone."], ["Plans change", "If the event is cancelled, the organizer must refund you themself."]];
  return (
    <main>
      <PageHead eyebrow={e.organizer} title={e.title} lead={`${when(e)} · ${e.venue}`}>
        <p className="tag-row"><span className={`tag m-${e.mode}`}>{m.name}</span>{e.status === "cancelled" && <span className="tag bad">Cancelled</span>}</p>
      </PageHead>
      <div className="wrap page event">
        <div className="event-main">
          <section className="panel">
            <h2>Details</h2>
            <dl className="facts">
              <div><dt>When</dt><dd>{when(e)}</dd></div>
              <div><dt>Where</dt><dd>{e.venue}</dd></div>
              <div><dt>Organizer</dt><dd>{e.organizer}</dd></div>
            </dl>
            {e.description && <p className="about">{e.description}</p>}
            {open && <Share title={e.title} url={`${location.origin}/e/${slug}`} />}
          </section>
          <section className="panel">
            <h2>What happens to your money</h2>
            <ol className="story">{story.map(([t, x]) => <li key={t}><strong>{t}</strong><span>{x}</span></li>)}</ol>
          </section>
        </div>
        <aside className="buybox">
          <p className="price">{ckb(e.priceCkb)}</p>
          <p className="muted">{e.status === "cancelled" ? "This event was cancelled." : over ? "This event is over." : seatsText(e)}</p>
          {!over && e.status === "live" && <div className="meter" role="img" aria-label={`${e.capacity - e.left} of ${e.capacity} seats taken`}><i style={{ width: `${Math.round(((e.capacity - e.left) / e.capacity) * 100)}%` }} /></div>}
          <div className="howpay"><strong>{m.name}</strong><p>{m.short}</p></div>
          {problem && <Notice kind="bad">{problem}</Notice>}
          {open && <button className="btn go wide big" disabled={busy} onClick={buy}>{busy ? "Holding your seat…" : "Get a ticket"}</button>}
          <p className="fine">We hold your seat for 10 minutes while you pay. Testnet: no real money.</p>
          {mine.length > 0 && <p className="yours-link"><Link href={`/t/${mine[0].ticketId}`}>{mine.length === 1 ? "Open your ticket" : `You have ${mine.length} tickets here`}</Link></p>}
        </aside>
      </div>
    </main>
  );
}

export function PayPage({ id }: { id: string }) {
  const { data: o, error, reload } = usePoll(() => api<OrderView>(`/orders/${id}`), 2000, [id]);
  const now = useNow(o?.now);
  const [demo, setDemo] = useState<"" | "sending" | "sent" | string>("");
  const moved = useRef(false);
  useEffect(() => {
    if (!o?.ticketId || moved.current) return;
    moved.current = true;
    const h = wallet.byOrder(id);
    try {
      if (h) wallet.update(h.seed, { ticketId: o.ticketId });
    } catch {
      // The order id is already saved, so My tickets still finds this ticket through its payment page.
    }
    go(`/t/${o.ticketId}?o=${id}`, true);
  }, [o?.ticketId, id]);
  if (!o && error) return error.status === 404 ? <Problem title="No such order" text="Start again from the event page." /> : <Problem title="This page didn't load" text={error.message} onRetry={reload} />;
  if (!o) return <main className="wrap page"><Loading what="your order" /></main>;
  const left = Math.max(0, Math.floor((o.payBy - now) / 1000));
  const payDemo = async () => {
    setDemo("sending");
    try { await api(`/orders/${id}/demo-pay`, { body: {} }); setDemo("sent"); } catch (e) { setDemo(errorText(e)); }
  };
  const mine = Boolean(wallet.byOrder(id));
  const gone = ["expired", "released", "releasing"].includes(o.status);
  return (
    <main>
      <PageHead eyebrow={o.event.title} title={o.status === "creating" ? "Getting your invoice" : gone ? "This order closed" : o.ticketId ? "Paid" : "Pay for your ticket"} lead={<Link className="back" href={`/e/${o.event.slug}`}>← Back to the event</Link>}>
        {!gone && <ol className="stepper" aria-label="Progress"><li className="done">Seat held</li><li className={o.ticketId ? "done" : "now"}>Pay</li><li className={o.ticketId ? "now" : ""}>Ticket</li></ol>}
      </PageHead>
      <div className="wrap page pay">
      {!mine && <Notice kind="bad" title="This isn't the phone that started this order">The ticket will only open on the browser you started from.</Notice>}
      {o.status === "creating" && <Loading what="the invoice from the organizer's node" />}
      {gone && <Notice title="Nothing more will be charged">It wasn't paid in time, or its invoice was cancelled, so the seat went back on sale. If your wallet did send money, it is returned automatically. <Link href={`/e/${o.event.slug}`}>Try again</Link></Notice>}
      {o.status === "waiting" && o.invoice && (
        <div className="paygrid">
          <div className="payqr">
            <Qr text={o.invoice} label="Fiber invoice" level="L" />
            <p className="muted">Scan with a Fiber wallet, or copy the invoice.</p>
            <Copy text={o.invoice}>Copy invoice</Copy>
          </div>
          <div className="paysteps">
            <p className="price">{ckb(o.amountCkb)}</p>
            <p className={`timer ${left < 60 ? "late" : ""}`}>{left > 0 ? `Seat held for ${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}` : "Time's up. Checking one last time…"}</p>
            <div className="howpay"><strong>{modeWords(o.event.mode).name}</strong><p>{o.event.mode === "door" ? "When you pay, the money is locked, not sent. Your ticket appears here the moment it's locked." : "Your ticket appears here when the payment arrives."}</p></div>
            {o.demoWallet && (
              <div className="demopay">
                <strong>No Fiber wallet?</strong>
                <p>Our test wallet can pay this one for you. It's a second Fiber node we run, so you see the real flow.</p>
                <button className="btn go wide" disabled={demo === "sending" || demo === "sent"} onClick={payDemo}>{demo === "sending" ? "Sending…" : demo === "sent" ? "Sent. Waiting for the lock…" : "Pay with the test wallet"}</button>
                {demo && !["sending", "sent"].includes(demo) && <Notice kind="bad">{demo}</Notice>}
              </div>
            )}
          </div>
        </div>
      )}
      {error && <p className="fine">Reconnecting… ({error.message})</p>}
      </div>
    </main>
  );
}
