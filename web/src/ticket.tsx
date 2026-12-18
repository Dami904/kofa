import { useEffect, useState } from "react";
import { api, ApiError, ckb, day, errorText, explorer, timeSec, usePoll, useNow, wallet, when, plural, type TicketView } from "./lib.ts";
import { liveCode, seedMatches, type Held } from "./wallet.ts";
import { modeWords } from "./buy.tsx";
import { Copy, Door, Link, Loading, Notice, PageHead, Problem, Qr } from "./ui.tsx";
import { fromB64, passCode, returnCode, ticketCheck, ticketKeys, toB64, WINDOW_MS } from "../../shared/ticket.ts";

/** Keeps the screen on while the QR is up, where the phone allows it. */
function useAwake(on: boolean) {
  useEffect(() => {
    if (!on || !("wakeLock" in navigator)) return;
    let lock: WakeLockSentinel | null = null;
    const get = () => navigator.wakeLock.request("screen").then((l) => (lock = l), () => {});
    void get();
    const back = () => document.visibilityState === "visible" && void get();
    document.addEventListener("visibilitychange", back);
    return () => { document.removeEventListener("visibilitychange", back); void lock?.release(); };
  }, [on]);
}

function Balances() {
  const { data } = usePoll(() => api<{ organizerCkb: number; guestCkb: number; lockedCkb: number; channelTxs: string[] }>("/demo/balances"), 4000, []);
  if (!data) return null;
  return (
    <div className="ledger" aria-label="Live balances">
      <p><span>Test wallet</span><b>{ckb(Math.round(data.guestCkb * 100) / 100)}</b></p>
      <p className="lk"><span>Locked</span><b>{ckb(Math.round(data.lockedCkb * 100) / 100)}</b></p>
      <p><span>Organizer</span><b>{ckb(Math.round(data.organizerCkb * 100) / 100)}</b></p>
      <small>Live from the two Fiber nodes, for every ticket bought with the test wallet.{data.channelTxs.length > 0 && <> Opened on CKB: {data.channelTxs.map((tx, i) => <a key={tx} href={explorer(tx)} target="_blank" rel="noreferrer">{i ? `, channel ${i + 1}` : data.channelTxs.length > 1 ? "channel 1" : "see the channel"}</a>)}</>}</small>
    </div>
  );
}

/**
 * Give the ticket to someone else. Their phone takes it over with its own key; the QR on this phone stops working.
 * The link carries a one-time code, and for pay at the door the payment secret, after the "#": never sent to us.
 */
function PassOn({ t, held, now }: { t: TicketView; held: Held; now: () => number }) {
  const [link, setLink] = useState(""), [busy, setBusy] = useState(false), [problem, setProblem] = useState("");
  const make = async () => {
    setBusy(true);
    setProblem("");
    try {
      const token = toB64(crypto.getRandomValues(new Uint8Array(32)));
      await api(`/tickets/${t.id}/offer`, { body: passCode(t.id, ticketKeys(fromB64(held.seed)).signKey, token, now()) });
      const secret = held.mode === "door" ? (held.secret ?? toB64(ticketKeys(fromB64(held.seed)).secret)) : "";
      setLink(`${location.origin}/claim/${t.id}#${token}${secret ? `~${secret}` : ""}`);
    } catch (e) {
      setProblem(errorText(e)); // making a new link is always safe: it replaces the last one
    } finally { setBusy(false); }
  };
  return (
    <details className="more">
      <summary>Give this ticket to someone</summary>
      <p>Send them a link. When they open it, the ticket moves to their phone and stops working on this one. Only send it to the person you choose: whoever opens it first gets the ticket.</p>
      {problem && <Notice kind="bad" title="No link yet">{problem}</Notice>}
      {link ? <div className="newgate"><Qr text={link} label="Link to pass this ticket on" /><div><p>Let them scan this, or send the link. Making a new link cancels this one.</p><p className="row"><Copy text={link}>Copy link</Copy><button className="btn line" disabled={busy} onClick={() => void make()}>New link</button></p></div></div>
        : <button className="btn line" disabled={busy} onClick={() => void make()}>{busy ? "Making a link…" : "Make a link to pass it on"}</button>}
    </details>
  );
}

/** Opened from a pass-on link: this phone makes its own key and takes the ticket over. */
export function ClaimPage({ id }: { id: string }) {
  const [state, setState] = useState<"" | "busy" | "done" | "bad" | "retry">("");
  const [problem, setProblem] = useState("");
  const [token, secret] = location.hash.slice(1).split("~");
  const { data: t, error } = usePoll(() => api<TicketView>(`/tickets/${id}`), 0, [id]);
  const take = async () => {
    if (!t || !token) return;
    setState("busy");
    // Saved before asking, so a lost answer can't leave the ticket with a key nobody kept. Kept per link for retries.
    let h = wallet.all().find((x) => x.ticketId === id && x.claim === token);
    if (!h) {
      h = { seed: toB64(crypto.getRandomValues(new Uint8Array(32))), ...(secret ? { secret } : {}), slug: t.event.slug, title: t.event.title, mode: t.event.mode, at: Date.now(), ticketId: id, claim: token };
      try { wallet.add(h); } catch { setState("retry"); return setProblem("This browser won't save tickets (private mode?). Open the link in a normal window."); }
    }
    try {
      const v = await api<TicketView>(`/tickets/${id}/claim`, { body: { token, pubkey: ticketKeys(fromB64(h.seed)).pubkey } });
      if (v.check !== ticketCheck(ticketKeys(fromB64(h.seed)).pubkey)) throw new Error("The ticket didn't move. Try again.");
      wallet.update(h.seed, { claim: undefined });
      history.replaceState(null, "", location.pathname);
      setState("done");
    } catch (e) {
      const sure = e instanceof ApiError && e.status >= 400 && e.status < 500;
      if (sure) wallet.drop(h.seed);
      setProblem(errorText(e));
      setState(sure ? "bad" : "retry");
    }
  };
  if (!token) return <Problem title="This link is incomplete" text="Ask for the link again, and open all of it." />;
  if (!t && error) return <Problem title="No such ticket" text={error.message} />;
  if (!t) return <main className="wrap page"><Loading what="the ticket" /></main>;
  return (
    <main>
      <PageHead eyebrow="A ticket for you" title={t.event.title} lead={`${when(t.event)} · ${t.event.venue}`} />
      <div className="wrap page narrow">
        {state === "done" ? <Notice kind="good" title="It's yours" action={<Link className="btn go" href={`/t/${id}`}>Open my ticket</Link>}>The ticket is on this phone now. Show its QR at the gate.</Notice> : <>
          <p>Someone is giving you their ticket{t.event.mode === "door" ? `. Its ${ckb(t.amountCkb, t.event.asset)} stays locked and goes to the organizer when you're scanned in` : ""}. Take it on the phone you'll bring to the event.</p>
          {problem && <Notice kind="bad" title={state === "retry" ? "Not sure it moved" : "Couldn't take it"}>{problem}{state === "retry" ? " Trying again is safe." : ""}</Notice>}
          {t.status === "valid" && state !== "bad" && <button className="btn go big" disabled={state === "busy"} onClick={() => void take()}>{state === "busy" ? "Taking it…" : "Take this ticket"}</button>}
          {t.status !== "valid" && <Notice kind="bad">This ticket can't be passed on any more.</Notice>}
        </>}
      </div>
    </main>
  );
}

/** "I can't go": two taps, so nobody gives up a seat by accident. */
function GiveBack({ t, seed, now, done }: { t: TicketView; seed: string; now: () => number; done: () => void }) {
  const [sure, setSure] = useState(false), [busy, setBusy] = useState(false), [problem, setProblem] = useState("");
  const send = async () => {
    setBusy(true);
    setProblem("");
    try {
      await api(`/tickets/${t.id}/return`, { body: returnCode(t.id, ticketKeys(fromB64(seed)).signKey, now()) });
      done();
    } catch (e) {
      // Asking twice is safe, so an unclear answer just means: try again.
      setProblem(errorText(e));
      setSure(false);
    } finally { setBusy(false); }
  };
  return (
    <details className="more">
      <summary>Can't go? Hand it back</summary>
      <p>Your {ckb(t.amountCkb, t.event.asset)} comes back to you now, and the seat goes to someone else. You can't undo this.</p>
      {problem && <Notice kind="bad" title="Not handed back yet">{problem}</Notice>}
      {sure ? <p className="row"><button className="btn" disabled={busy} onClick={() => void send()}>{busy ? "Handing back…" : "Yes, hand it back"}</button><button className="btn line" disabled={busy} onClick={() => setSure(false)}>Keep my ticket</button></p>
        : <button className="btn line" onClick={() => setSure(true)}>Hand back my ticket</button>}
    </details>
  );
}

export function TicketPage({ id }: { id: string }) {
  const [held, setHeld] = useState<Held | undefined>(() => {
    const h = wallet.byTicket(id);
    if (h) return h;
    // Came from the payment page, but saving the ticket id failed there: find it by its order instead.
    const o = new URLSearchParams(location.search).get("o"), byOrder = o ? wallet.byOrder(o) : undefined;
    if (!byOrder) return undefined;
    try { wallet.update(byOrder.seed, { ticketId: id }); } catch { /* still usable for this visit */ }
    return { ...byOrder, ticketId: id };
  });
  const [imported, setImported] = useState<"" | "done" | "bad" | "retry">("");
  useEffect(() => {
    // Opened from a private ticket link. The key is cleared from the address only once it's dealt with.
    // "#seed", or "#seed~secret" for a ticket that was passed to its holder.
    const [seed, secret] = location.hash.slice(1).split("~");
    if (!seed) return;
    const clear = () => history.replaceState(null, "", location.pathname);
    api<TicketView>(`/tickets/${id}`).then((v) => {
      const h = { seed, ...(secret ? { secret } : {}), slug: v.event.slug, title: v.event.title, mode: v.event.mode, at: Date.now(), ticketId: id };
      let ok = false;
      try { ok = wallet.import(h, v.check); } catch { return setImported("retry"); }
      clear();
      const here = wallet.byTicket(id);
      if (ok) { setHeld(h); setImported("done"); } else if (!here || !seedMatches(here.seed, v.check)) setImported("bad");
    }, (e) => (e instanceof ApiError && e.status === 404 ? (clear(), setImported("bad")) : setImported("retry")));
  }, [id]);
  const { data: t, error, reload } = usePoll(() => api<TicketView>(`/tickets/${id}`), 3000, [id]);
  const now = useNow(t?.now);
  const live = t?.status === "valid" && t.event.status === "live";
  const entered = t?.status === "entry" && t.event.status === "live";
  useAwake(Boolean(live && held));
  if (!t && error) return error.status === 404 ? <Problem title="No such ticket" text="Check the link, or look in My tickets." /> : <Problem title="Your ticket didn't load" text={error.message} onRetry={reload} />;
  if (!t) return <main className="wrap page"><Loading what="your ticket" /></main>;
  const m = modeWords(t.event.mode);
  const paid = t.payment === "paid" || t.payment === "collecting";
  const back = t.payment === "released" || t.payment === "releasing";
  const sign = t.status === "used" ? <><b>You're in</b><span>{timeSec(t.usedAt!)}</span></> : back ? <><b>{ckb(t.amountCkb, t.event.asset)}</b><span>{t.payment === "released" ? "yours" : "on its way"}</span></> : t.event.mode === "door" ? <><b>{ckb(t.amountCkb, t.event.asset)}</b><span>locked</span></> : <><b>{ckb(t.amountCkb, t.event.asset)}</b><span>paid</span></>;
  const secs = Math.ceil((WINDOW_MS - (now % WINDOW_MS)) / 1000);
  const code = live && held ? liveCode(held, Math.floor(now / WINDOW_MS) * WINDOW_MS) : null;
  const backup = held && `${location.origin}/t/${id}#${held.seed}${held.secret ? `~${held.secret}` : ""}`;
  return (
    <main className="wrap page ticket">
      {imported === "done" && <Notice kind="good" title="Ticket moved to this phone">Open it here at the gate.</Notice>}
      {imported === "bad" && <Notice kind="bad" title="This ticket link doesn't work">It doesn't match this ticket. Ask whoever sent it to copy it again.</Notice>}
      {imported === "retry" && <Notice kind="bad" title="Ticket not moved yet" action={<button className="btn small" onClick={() => location.reload()}>Try again</button>}>We couldn't reach Kofa, or this browser won't save tickets. Keep this page open and try again.</Notice>}
      <div className="ticket-grid">
        <section className={`pass ${t.status}`}>
          <header>
            <p className="tag-row"><span className={`tag m-${t.event.mode}`}>{m.name}</span></p>
            <h1>{t.event.title}</h1>
            <p>{when(t.event)} · {t.event.venue}</p>
          </header>
          <div className="pass-body">
            {code && <><Qr text={code} label="Your entry code. Show it at the gate." /><p className="refresh"><span className="ring" style={{ ["--p" as string]: secs / 30 }} />New code in {secs}s. Screenshots stop working.</p></>}
            {live && !held && <Notice kind="bad" title="This ticket lives on another phone">Only the phone that bought it can show the entry code. Open it there, or use its private ticket link.</Notice>}
            {t.status === "used" && <div className="big-ok"><b>You're in</b><span>Scanned at {timeSec(t.usedAt!)}. Enjoy it.</span></div>}
            {t.status === "returned" && <div className="big-back"><b>Event cancelled</b><span>{t.payment === "released" ? `Your ${ckb(t.amountCkb, t.event.asset)} is back in your wallet.` : `Returning your ${ckb(t.amountCkb, t.event.asset)} now.`}</span></div>}
            {t.status === "given_back" && <div className="big-back"><b>You handed this back</b><span>{t.payment === "released" ? `Your ${ckb(t.amountCkb, t.event.asset)} is back in your wallet.` : `Returning your ${ckb(t.amountCkb, t.event.asset)} now.`}</span></div>}
            {t.status === "ended" && <div className="big-back"><b>You didn't come in</b><span>{t.payment === "released" ? `Your ${ckb(t.amountCkb, t.event.asset)} is back in your wallet.` : `Returning your ${ckb(t.amountCkb, t.event.asset)} now.`}</span></div>}
            {t.status === "entry" && <div className="big-back"><b>You're in the draw</b><span>{t.event.drawAt ? `Picked or not on ${day(t.event.drawAt)}. ` : ""}If you're not picked, your {ckb(t.amountCkb, t.event.asset)} comes straight back.</span></div>}
            {t.status === "not_picked" && <div className="big-back"><b>Not picked this time</b><span>{t.payment === "released" ? `Your ${ckb(t.amountCkb, t.event.asset)} is back in your wallet.` : `Returning your ${ckb(t.amountCkb, t.event.asset)} now.`}</span></div>}
            {t.status === "refund_owed" && <div className="big-back bad"><b>Event cancelled</b><span>You paid up front. The organizer owes you {ckb(t.amountCkb, t.event.asset)} and must send it back themself.</span></div>}
            {t.event.status === "cancelled" && t.status === "valid" && <div className="big-back"><b>Event cancelled</b><span>Releasing your payment.</span></div>}
          </div>
        </section>
        <aside className="ticket-side">
          <Door open={t.status === "used"} sign={sign} />
          <p className="where-money">
            {t.payment === "lost" ? `The organizer's node couldn't collect your ${ckb(t.amountCkb, t.event.asset)}. A payment that isn't collected goes back to the wallet that sent it.` : t.status === "used" ? (paid ? `The organizer has your ${ckb(t.amountCkb, t.event.asset)}.` : "") : back ? "The lock is open. The money is yours again." : t.event.mode === "door" ? `Your ${ckb(t.amountCkb, t.event.asset)} is locked, not spent. It goes to the organizer when this is scanned, or back to you if the event doesn't happen.` : `The organizer has your ${ckb(t.amountCkb, t.event.asset)}.`}
          </p>
          <Balances />
        </aside>
      </div>
      {live && held && (
        <details className="more">
          <summary>Move this ticket to another phone</summary>
          <p>Open this private link on the other phone. Anyone with it can use the ticket, so don't post it. Keep the same ticket open on one phone only.</p>
          <Copy text={backup!}>Copy private ticket link</Copy>
        </details>
      )}
      {live && held && <PassOn t={t} held={held} now={() => now} />}
      {(live || entered) && held && t.event.mode === "door" && <GiveBack t={t} seed={held.seed} now={() => now} done={reload} />}
      {live && held && (
        <details className="more">
          <summary>Testing without a camera?</summary>
          <p>Copy the current entry code and paste it into the gate page. It works for about a minute.</p>
          <Copy text={() => liveCode(held, now)}>Copy entry code</Copy>
        </details>
      )}
      {error && <p className="fine">Reconnecting…</p>}
    </main>
  );
}

export function TicketsPage() {
  const list = wallet.all();
  const tickets = list.filter((h) => h.ticketId), unpaid = list.filter((h) => h.orderId && !h.ticketId), unanswered = list.filter((h) => !h.orderId && !h.ticketId);
  return (
    <main>
      <PageHead eyebrow="Your pocket" title="My tickets" lead={`Tickets live in this browser on this phone. ${tickets.length ? plural(tickets.length, "ticket") + " here." : ""}`} />
      <div className="wrap page narrow">
      {!tickets.length && <Notice title="No tickets on this phone yet" action={<Link className="btn small" href="/#events">Find an event</Link>}>Bought one somewhere else? Open its private ticket link on this phone.</Notice>}
      <div className="stubs">{tickets.map((h) => <Link key={h.ticketId} className="stub" href={`/t/${h.ticketId}`}><span className="stub-main"><strong>{h.title}</strong><span>{modeWords(h.mode).name}</span></span><span className="stub-price"><b>Open</b></span></Link>)}</div>
      {unpaid.length > 0 && <><h2 className="sub">Waiting for payment</h2><div className="stubs">{unpaid.map((h) => <Link key={h.orderId} className="stub" href={`/pay/${h.orderId}`}><span className="stub-main"><strong>{h.title}</strong><span>Open to pay, or to see your ticket if you already paid</span></span></Link>)}</div></>}
      {unanswered.length > 0 && <><h2 className="sub">Unfinished</h2><div className="stubs">{unanswered.map((h) => <Link key={h.seed} className="stub" href={`/e/${h.slug}`}><span className="stub-main"><strong>{h.title}</strong><span>The connection dropped while holding your seat. Tap, then Get a ticket to carry on. Nothing was charged.</span></span></Link>)}</div></>}
      </div>
    </main>
  );
}
