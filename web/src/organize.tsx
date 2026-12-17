import { useState, type FormEvent } from "react";
import { api, ApiError, ckb, errorText, go, myEvents, plural, saveEvent, shannons, takeHash, timeSec, usePoll, when, day, type AdminView, type EventView } from "./lib.ts";
import { modeWords } from "./buy.tsx";
import { newKey, outcome } from "./wallet.ts";

import { Copy, Link, Loading, Notice, PageHead, Problem, Qr } from "./ui.tsx";

const DAY = 86_400_000;
const local = (t: number) => { const d = new Date(t - new Date(t).getTimezoneOffset() * 60_000); return d.toISOString().slice(0, 16); };
const tomorrowAt = (h: number) => { const d = new Date(Date.now() + DAY); d.setHours(h, 0, 0, 0); return d.getTime(); };

export function NewEventPage() {
  const [f, setF] = useState({ title: "", organizer: "", venue: "", description: "", startsAt: local(tomorrowAt(18)), endsAt: local(tomorrowAt(22)), priceCkb: "5", capacity: "50", perDevice: "2", mode: "door" as "door" | "now", listed: true });
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  // Made once per visit to this form: pressing Create again after a lost answer finds the same event.
  const [adminKey] = useState(newKey);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const start = Date.parse(f.startsAt), end = Date.parse(f.endsAt);
  const tooFar = f.mode === "door" && end - Date.now() > 12 * DAY;
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setProblem("");
    if (!(end > start)) return setProblem("The event must end after it starts.");
    setBusy(true);
    try {
      const r = await api<{ event: EventView; adminKey: string }>("/events", { body: { ...f, adminKey, startsAt: start, endsAt: end, priceCkb: Number(f.priceCkb), capacity: Number(f.capacity), perDevice: Number(f.perDevice) } });
      saveEvent({ slug: r.event.slug, title: r.event.title, key: r.adminKey });
      go(`/manage/${r.event.slug}?new=1#${r.adminKey}`);
    } catch (err) {
      const sure = err instanceof ApiError && outcome(err.status, err.code) === "no";
      setProblem(sure ? errorText(err) : `${errorText(err)} Your event may already exist. Press Create event again: it finds it rather than making a second one.`);
      setBusy(false);
    }
  };
  const runs = myEvents().filter((r) => r.slug);
  return (
    <main>
      <PageHead eyebrow="Organizers" title="Sell tickets" lead="No account. You get a private link to run the event." />
      <div className="wrap page create">
      <form className="form" onSubmit={submit}>
        <fieldset><legend>The event</legend>
          <label>Name<input required minLength={3} maxLength={80} value={f.title} onChange={set("title")} placeholder="Rooftop Jazz, Friday" /></label>
          <label>Organizer<input required minLength={2} maxLength={60} value={f.organizer} onChange={set("organizer")} placeholder="Your name or group" /></label>
          <label>Where<input required minLength={2} maxLength={120} value={f.venue} onChange={set("venue")} placeholder="Venue and city" /></label>
          <div className="two"><label>Starts<input type="datetime-local" required value={f.startsAt} onChange={set("startsAt")} /></label><label>Ends<input type="datetime-local" required value={f.endsAt} onChange={set("endsAt")} /></label></div>
          <label><span>About <span className="opt">(optional)</span></span><textarea maxLength={1200} rows={3} value={f.description} onChange={set("description")} /></label>
        </fieldset>
        <fieldset><legend>Tickets</legend>
          <div className="three">
            <label>Price, CKB<input type="number" required min="0.01" step="0.01" max="100000" value={f.priceCkb} onChange={set("priceCkb")} /></label>
            <label>How many<input type="number" required min="1" max="10000" value={f.capacity} onChange={set("capacity")} /></label>
            <label>Most per phone<input type="number" required min="1" max="10" value={f.perDevice} onChange={set("perDevice")} /></label>
          </div>
        </fieldset>
        <fieldset><legend>When do you get paid?</legend>
          <div className="choices">
            {(["door", "now"] as const).map((m) => (
              <label key={m} className={`choice ${f.mode === m ? "on" : ""}`}><input type="radio" name="mode" checked={f.mode === m} onChange={() => setF({ ...f, mode: m })} /><b>{modeWords(m).name}{m === "door" && <span className="tag m-door">Recommended</span>}</b><span>{m === "door" ? "Paid as each guest is scanned in. Guests trust it more. No-shows and cancellations cost you nothing to refund. Events must end within 12 days." : "Paid the moment each ticket is bought. Cancelling means refunding guests yourself."}</span></label>
            ))}
          </div>
          {tooFar && <Notice kind="bad">Pay at the door works for events ending within 12 days. Choose Pay now, or come back closer to the date.</Notice>}
        </fieldset>
        <fieldset><legend>Who can find it?</legend>
          <label className="tick"><input type="checkbox" checked={f.listed} onChange={(e) => setF({ ...f, listed: e.target.checked })} /><span>Show it on Kofa's home page<small>Untick for a private event. Anyone with the link can still buy.</small></span></label>
        </fieldset>
        <Notice title="Where your ticket money goes">This is a testnet site, so every event is paid into one Fiber node that Kofa runs, not your own wallet. To be paid directly, run your own copy of Kofa.</Notice>
        {problem && <Notice kind="bad">{problem}</Notice>}
        <button className="btn go big" disabled={busy || tooFar}>{busy ? "Creating…" : "Create event"}</button>
      </form>
      <aside className="preview" aria-label="Preview">
        <p className="fine">How guests will see it</p>
        <div className="stub big"><span className="stub-date"><b>{isNaN(start) ? "–" : new Date(start).getDate()}</b>{isNaN(start) ? "" : new Date(start).toLocaleDateString(undefined, { month: "short" })}</span><span className="stub-main"><strong>{f.title || "Your event"}</strong><span>{f.venue || "Venue"}</span><span>{isNaN(start) ? "" : day(start)}</span></span><span className="stub-price"><b>{ckb(Number(f.priceCkb) || 0)}</b><span>{f.capacity} left</span></span></div>
        <p className="howpay"><strong>{modeWords(f.mode).name}</strong>{modeWords(f.mode).short}</p>
        {runs.length > 0 && <div className="runs"><p className="fine">Events you run from this browser</p>{runs.map((r) => <Link key={r.slug} href={`/manage/${r.slug}#${r.key}`}>{r.title}</Link>)}</div>}
      </aside>
      </div>
    </main>
  );
}

const ALERT: Record<AdminView["alerts"][number]["kind"], (a: AdminView["alerts"][number]) => [string, string]> = {
  refund_stuck: (a) => [`${plural(a.count, "refund")} not through yet`, `${shannons(a.amount)} should be back with guests, but the payment node hasn't confirmed it. We keep trying. At the latest it returns by itself on ${day(a.endsBy)}.`],
  collect_stuck: (a) => [`${plural(a.count, "payment")} not collected yet`, `${shannons(a.amount)} from guests already let in. We keep trying while the payment node is unreachable.`],
  payment_lost: (a) => [`${plural(a.count, "payment")} lost`, `${shannons(a.amount)} from guests who were let in can no longer be collected. Their lock ran out while the payment node was unreachable.`],
};
const TICKET: Record<string, string> = { valid: "Not here yet", used: "Checked in", returned: "Returned", ended: "No-show, returned", given_back: "Handed back", refund_owed: "Refund owed" };
const REASON: Record<string, string> = { not_a_ticket: "Not a Kofa code", unknown_ticket: "Unknown ticket", other_event: "Other event", bad_signature: "Fake or copied QR", already_used: "Already used", stale: "Old screenshot", no_secret: "Missing payment", wrong_secret: "Wrong payment", lock_gone: "Payment gone", returned: "Cancelled ticket", ended: "Event over", refund_owed: "Cancelled ticket" };

export function ManagePage({ slug }: { slug: string }) {
  const [key] = useState(() => {
    const k = takeHash() || myEvents().find((r) => r.slug === slug)?.key || "";
    return k;
  });
  const fresh = new URLSearchParams(location.search).has("new");
  const h = { "x-admin-key": key };
  const { data: d, error, reload } = usePoll(key ? () => api<AdminView>(`/events/${slug}/admin`, { headers: h }) : null, 4000, [slug, key]);
  const [label, setLabel] = useState("Main gate");
  // Kept until the link is shown, so pressing Add again after a lost answer gives back the same link.
  const [gateKeyNext, setGateKeyNext] = useState(newKey);
  const [newGate, setNewGate] = useState<{ label: string; url: string } | null>(null);
  const [problem, setProblem] = useState("");
  const [confirm, setConfirm] = useState(false);
  if (!key || error?.status === 403) return <Problem title="Private link needed" text="Open this page with the private link you got when you created the event." />;
  if (!d && error) return <Problem title="Dashboard didn't load" text={error.message} onRetry={reload} />;
  if (!d) return <main className="wrap page"><Loading what="your dashboard" /></main>;
  if (fresh && !myEvents().some((r) => r.slug === slug)) saveEvent({ slug, title: d.event.title, key });
  const e = d.event, link = `${location.origin}/manage/${slug}#${key}`, open = e.status === "live" && e.endsAt > Date.now();
  const act = async (fn: () => Promise<unknown>) => {
    setProblem("");
    try { await fn(); } catch (err) {
      const sure = err instanceof ApiError && outcome(err.status, err.code) === "no";
      setProblem(sure ? errorText(err) : `${errorText(err)} It may have gone through: check below before trying again. Trying again is safe.`);
    }
    reload();
  };
  return (
    <main>
      <PageHead eyebrow="Dashboard" title={e.title} lead={`${when(e)} · ${e.venue}`}>
        <div className="head-side">
          <p className="tag-row"><span className={`tag m-${e.mode}`}>{modeWords(e.mode).name}</span>{e.status === "cancelled" && <span className="tag bad">Cancelled</span>}</p>
          <p className="row"><Link className="btn ghost" href={`/e/${slug}`}>Event page</Link><Copy className="btn go" text={`${location.origin}/e/${slug}`}>Copy event link</Copy></p>
        </div>
      </PageHead>
      <div className="wrap page manage">
      {fresh && <Notice kind="good" title="Your event is live. Save this private link." action={<Copy text={link}>Copy private link</Copy>}>It is the only way back to this page. Anyone with it can cancel the event, so keep it to yourself.</Notice>}
      {error && <Notice kind="bad">Couldn't refresh: {error.message}</Notice>}
      {problem && <Notice kind="bad">{problem}</Notice>}
      {d.alerts.map((a) => { const [t, x] = ALERT[a.kind](a); return <Notice key={a.kind} kind="bad" title={t}>{x}</Notice>; })}
      {!d.node && <Notice kind="bad" title="The payment node isn't answering">Ticket sales are paused. Guests can still come in, and their payments are collected once it's back.</Notice>}

      <div className="tiles">
        <div className="tile"><span>Sold</span><b>{d.sold}<small> / {e.capacity}</small></b><em>{d.unpaidHolds ? `${d.unpaidHolds} paying now` : " "}</em></div>
        <div className="tile"><span>Checked in</span><b>{d.checkedIn}</b><em>{d.sold ? Math.round((d.checkedIn / d.sold) * 100) : 0}% of sold</em></div>
        <div className="tile lk"><span>Locked, guests' money</span><b>{shannons(d.locked)}</b><em>Yours when they're scanned</em></div>
        <div className="tile ok"><span>Paid</span><b>{shannons(d.paid + d.collecting)}</b><em>{d.collecting ? `${shannons(d.collecting)} arriving` : e.mode === "door" ? "From guests let in" : "As tickets sell"}</em></div>
        <div className="tile"><span>Returned</span><b>{d.returned}</b><em>{d.refundsOwed ? `${d.refundsOwed} refunds you owe` : "tickets"}</em></div>
      </div>

      <div className="cols">
        <section className="panel">
          <h2>Gate links</h2>
          <p className="muted">Give one to each person scanning. It can check people in and nothing else.</p>
          {newGate && <div className="newgate"><Qr text={newGate.url} label={`Gate link for ${newGate.label}`} /><div><strong>{newGate.label}</strong><p>Scan this with the staff phone, or send them the link. It's shown only once.</p><p className="row"><Copy text={newGate.url}>Copy gate link</Copy><a className="btn line" href={newGate.url} target="_blank" rel="noreferrer">Scan on this phone</a></p></div></div>}
          <ul className="list">{d.gates.map((g) => <li key={g.id}><span>{g.label}</span>{g.revoked ? <s>Off</s> : <button className="btn small line" onClick={() => act(() => api(`/events/${slug}/gates/${g.id}`, { method: "DELETE", headers: h }))}>Switch off</button>}</li>)}</ul>
          {open && <form className="row" onSubmit={(x) => { x.preventDefault(); void act(async () => { try { const g = await api<{ label: string; key: string }>(`/events/${slug}/gates`, { body: { label, key: gateKeyNext }, headers: h }); setNewGate({ label: g.label, url: `${location.origin}/gate#${g.key}` }); setGateKeyNext(newKey()); } catch (e) { if (e instanceof ApiError && e.code === "key_reused") setGateKeyNext(newKey()); throw e; } }); }}><input aria-label="Gate name" required maxLength={40} value={label} onChange={(x) => setLabel(x.target.value)} /><button className="btn">Add gate link</button></form>}
        </section>
        <section className="panel">
          <h2>Refused at the gate</h2>
          {d.rejections.length ? <ul className="list">{d.rejections.slice(0, 12).map((r, i) => <li key={i}><span>{REASON[r.reason] ?? r.reason}</span><small>{r.gate} · {timeSec(r.at)}</small></li>)}</ul> : <p className="muted">Nobody yet.</p>}
        </section>
      </div>

      <section className="panel">
        <h2>Tickets</h2>
        {d.tickets.length ? <table className="table"><thead><tr><th>Ticket</th><th>Status</th><th>Money</th><th>Time</th></tr></thead><tbody>{d.tickets.map((t) => <tr key={t.id}><td className="mono">{t.id.slice(4, 12)}</td><td>{TICKET[t.status] ?? t.status}{t.gate ? ` · ${t.gate}` : ""}</td><td><span className={`pill ${t.payment}`}>{{ ticketed: "Locked", collecting: "Arriving", paid: "Paid", releasing: "Returning", released: "Returned", lost: "Lost" }[t.payment as string] ?? t.payment}</span></td><td>{timeSec(t.used_at ?? t.created_at)}</td></tr>)}</tbody></table> : <p className="muted">No tickets sold yet. Share the event link.</p>}
      </section>

      <section className="panel">
        <h2>Who can find it</h2>
        {d.hidden ? <p>The people who run this site took this event off the home page. The link still works.</p> : <>
          <p>{e.listed ? "Your event is on Kofa's home page and in the public record." : "Your event isn't shown anywhere on Kofa. Anyone with the link can still open it."}</p>
          <button className="btn line" onClick={() => act(() => api(`/events/${slug}/listed`, { body: { listed: !e.listed }, headers: h }))}>{e.listed ? "Hide it from the home page" : "Show it on the home page"}</button>
        </>}
      </section>

      {e.status === "live" && (
        <section className="panel danger">
          <h2>Cancel the event</h2>
          <p>{e.mode === "door" ? "Every guest who hasn't come in gets their payment back right away. Guests already scanned stay paid." : "Ticket sales stop. You'll need to refund pay-now guests yourself."}</p>
          {!confirm ? <button className="btn bad" onClick={() => setConfirm(true)}>Cancel event…</button> : <p className="row"><button className="btn bad" onClick={() => act(() => api(`/events/${slug}/cancel`, { body: {}, headers: h }))}>Yes, cancel {e.title}</button><button className="btn line" onClick={() => setConfirm(false)}>Keep it</button></p>}
        </section>
      )}
      <p className="fine">Kofa's payment node can take {d.node ? shannons(d.node.canReceive) : "?"} more in payments right now.</p>
      </div>
    </main>
  );
}
