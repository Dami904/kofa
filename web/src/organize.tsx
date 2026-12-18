import { useState, type FormEvent } from "react";
import { api, ApiError, ckb, errorText, go, myEvents, plural, saveEvent, shannons, takeHash, timeSec, usePoll, when, day, type AdminView, type Asset, type EventView, type PayoutView } from "./lib.ts";
import { OFFERED } from "../../shared/asset.ts";
import { modeWords } from "./buy.tsx";
import { LocalEarnings } from "./money.tsx";
import { newKey, outcome } from "./wallet.ts";

import { EventCard } from "./home.tsx";
import { COVERS, COVER_NAMES, coverFor } from "../../shared/covers.ts";
import { Copy, Link, Loading, Notice, PageHead, Pic, Problem, Qr } from "./ui.tsx";

const DAY = 86_400_000;
const local = (t: number) => { const d = new Date(t - new Date(t).getTimezoneOffset() * 60_000); return d.toISOString().slice(0, 16); };
const tomorrowAt = (h: number) => { const d = new Date(Date.now() + DAY); d.setHours(h, 0, 0, 0); return d.getTime(); };

export function NewEventPage() {
  const [f, setF] = useState({ title: "", organizer: "", venue: "", description: "", startsAt: local(tomorrowAt(18)), endsAt: local(tomorrowAt(22)), priceCkb: "5", capacity: "50", perDevice: "2", mode: "door" as "door" | "now", cover: ((q) => ((COVERS as readonly string[]).includes(q ?? "") ? q! : ""))(new URLSearchParams(location.search).get("cover")), listed: true, inviteOnly: false, deposit: "", nodeUrl: "", nodeToken: "", asset: "CKB" as Asset, draw: false, drawAt: local(tomorrowAt(12)) });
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
      const r = await api<{ event: EventView; adminKey: string }>("/events", { body: { ...f, cover: f.cover || undefined, draw: undefined, drawAt: f.draw && f.mode === "door" ? new Date(f.drawAt).getTime() : undefined, adminKey, startsAt: start, endsAt: end, priceCkb: Number(f.priceCkb), capacity: Number(f.capacity), perDevice: Number(f.perDevice), deposit: undefined, nodeUrl: undefined, nodeToken: undefined, node: f.nodeUrl.trim() ? { url: f.nodeUrl.trim(), token: f.nodeToken.trim() } : undefined, depositCkb: f.mode === "door" && !f.draw ? Number(f.deposit || 0) : 0 } });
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
        <fieldset className="covers"><legend>Picture</legend>
          <p className="muted">Shown on your event's page and in the list. Leave it on Match my event to let Kofa pick one that fits.</p>
          <div className="cover-pick" role="radiogroup" aria-label="Picture">
            <label className={f.cover === "" ? "on" : ""}><input type="radio" name="cover" checked={f.cover === ""} onChange={() => setF({ ...f, cover: "" })} /><span className="auto">Match my event</span></label>
            {COVERS.map((c) => <label key={c} className={f.cover === c ? "on" : ""}><input type="radio" name="cover" checked={f.cover === c} onChange={() => setF({ ...f, cover: c })} /><Pic cover={c} /><span>{COVER_NAMES[c]}</span></label>)}
          </div>
          <p className="preview-label">How it will look</p>
          <EventCard preview e={{ slug: "preview", title: f.title.trim() || "Your event name", description: "", venue: f.venue.trim() || "Where it happens", organizer: f.organizer, startsAt: Number.isFinite(start) ? start : Date.now(), endsAt: Number.isFinite(end) ? end : Date.now(), priceCkb: Number(f.priceCkb) || 0, capacity: Number(f.capacity) || 0, left: Number(f.capacity) || 0, perDevice: 1, mode: f.mode, status: "live", listed: true, asset: f.asset, cover: coverFor({ cover: f.cover, title: f.title, slug: "preview" }) }} />
        </fieldset>
        <fieldset><legend>Tickets</legend>
          <div className="three">
            <label>Price<span className="price-in"><input type="number" required min="0.01" step="0.01" max="100000" value={f.priceCkb} onChange={set("priceCkb")} />{OFFERED.length > 1 ? <select aria-label="Coin" value={f.asset} onChange={(x) => setF({ ...f, asset: x.target.value as Asset })}>{OFFERED.map((a) => <option key={a} value={a}>{a === "RUSD" ? "RUSD (US dollar)" : a}</option>)}</select> : <span className="coin">CKB</span>}</span></label>
            <label>How many<input type="number" required min="1" max="10000" value={f.capacity} onChange={set("capacity")} /></label>
            <label>Most per phone<input type="number" required min="1" max="10" value={f.perDevice} onChange={set("perDevice")} /></label>
          </div>
          {f.asset === "RUSD" && <p className="fine">RUSD is a stablecoin worth one US dollar, so your price doesn't move with CKB. Guests need RUSD in a Fiber wallet.</p>}
        </fieldset>
        <fieldset><legend>When do you get paid?</legend>
          <div className="choices">
            {(["door", "now"] as const).map((m) => (
              <label key={m} className={`choice ${f.mode === m ? "on" : ""}`}><input type="radio" name="mode" checked={f.mode === m} onChange={() => setF({ ...f, mode: m })} /><b>{modeWords(m).name}{m === "door" && <span className="tag m-door">Recommended</span>}</b><span>{m === "door" ? "Paid as each guest is scanned in. Guests trust it more. No-shows and cancellations cost you nothing to refund. Events must end within 12 days." : "Paid the moment each ticket is bought. Cancelling means refunding guests yourself."}</span></label>
            ))}
          </div>
          {f.mode === "door" && !f.draw && <label>Deposit (optional)<input type="number" min="0" step="0.01" value={f.deposit} placeholder="0" onChange={set("deposit")} /><small className="fine">The part you get when someone buys, even if they don't come. The rest stays locked until they're scanned in. Must be less than the price.</small></label>}
          {f.mode === "door" && <label className="tick"><input type="checkbox" checked={f.draw} onChange={(x) => setF({ ...f, draw: x.target.checked })} /><span>Fair draw for the seats<small>For events more people want than can fit. People enter by locking the price; at the draw time seats are picked at random, and everyone else gets their money back at once. Anyone can check the draw.</small></span></label>}
          {f.mode === "door" && f.draw && <label>Draw time (entries close)<input type="datetime-local" required value={f.drawAt} onChange={set("drawAt")} /></label>}
          {tooFar && <Notice kind="bad">Pay at the door works for events ending within 12 days. Choose Pay now, or come back closer to the date.</Notice>}
        </fieldset>
        <fieldset><legend>Who can find it?</legend>
          <label className="tick"><input type="checkbox" checked={f.inviteOnly} onChange={(e) => setF({ ...f, inviteOnly: e.target.checked })} /><span>Invite only: one ticket per code<small>You make codes on your event's page and send one to each guest. Each code buys one ticket. A code nobody paid with works again after 10 minutes.</small></span></label>
          <details className="more ownnode">
            <summary>Advanced: paid straight to my own Fiber node</summary>
            <p className="fine">Ticket money goes to a Fiber node you run, so Kofa never holds it. Kofa only gets a limited token that can make and collect invoices: it can't send money from your node. Make one with <code>pnpm token:own-node</code> from Kofa's code, and start your node with the key it prints.</p>
            <label>Node address<input type="url" inputMode="url" autoComplete="off" placeholder="https://your-node.example.com:8227" value={f.nodeUrl} onChange={set("nodeUrl")} /></label>
            <label>Limited token<input type="password" autoComplete="off" spellCheck={false} value={f.nodeToken} onChange={set("nodeToken")} /><small className="fine">Kofa tests it first and refuses a token that could send money. It is stored sealed and never shown again.</small></label>
          </details>
          <label className="tick"><input type="checkbox" checked={f.listed} onChange={(e) => setF({ ...f, listed: e.target.checked })} /><span>Show it on Kofa's home page<small>Untick for a private event. Anyone with the link can still buy.</small></span></label>
        </fieldset>
        <Notice title="Where your ticket money goes">Money you collect waits for you on your event's page, where you can send it to your own wallet.</Notice>
        {problem && <Notice kind="bad">{problem}</Notice>}
        <button className="btn go big" disabled={busy || tooFar}>{busy ? "Creating…" : "Create event"}</button>
      </form>
      <aside className="preview" aria-label="Preview">
        <p className="fine">How guests will see it</p>
        <div className="stub big"><span className="stub-date"><b>{isNaN(start) ? "–" : new Date(start).getDate()}</b>{isNaN(start) ? "" : new Date(start).toLocaleDateString(undefined, { month: "short" })}</span><span className="stub-main"><strong>{f.title || "Your event"}</strong><span>{f.venue || "Venue"}</span><span>{isNaN(start) ? "" : day(start)}</span></span><span className="stub-price"><b>{ckb(Number(f.priceCkb) || 0, f.asset)}</b><span>{f.capacity} left</span></span></div>
        <p className="howpay"><strong>{modeWords(f.mode).name}</strong>{modeWords(f.mode).short}</p>
        {runs.length > 0 && <div className="runs"><p className="fine">Events you run from this browser</p>{runs.map((r) => <Link key={r.slug} href={`/manage/${r.slug}#${r.key}`}>{r.title}</Link>)}</div>}
      </aside>
      </div>
    </main>
  );
}

const ALERT: Record<AdminView["alerts"][number]["kind"], (a: AdminView["alerts"][number], c: Asset) => [string, string]> = {
  refund_stuck: (a, c) => [`${plural(a.count, "refund")} not through yet`, `${shannons(a.amount, c)} should be back with guests, but the payment node hasn't confirmed it. We keep trying. At the latest it returns by itself on ${day(a.endsBy)}.`],
  collect_stuck: (a, c) => [`${plural(a.count, "payment")} not collected yet`, `${shannons(a.amount, c)} from guests already let in. We keep trying while the payment node is unreachable.`],
  payout_stuck: (a, c) => [`${plural(a.count, "payout")} not through yet`, `${shannons(a.amount, c)} is on its way to your wallet, but the payment node hasn't confirmed it. It's held back from your balance until it does, and we keep checking.`],
  payment_lost: (a, c) => [`${plural(a.count, "payment")} lost`, `${shannons(a.amount, c)} from guests who were let in can no longer be collected. Their lock ran out while the payment node was unreachable.`],
};
const TICKET: Record<string, string> = { valid: "Not here yet", used: "Checked in", returned: "Returned", ended: "No-show, returned", given_back: "Handed back", refund_owed: "Refund owed", entry: "In the draw", not_picked: "Not picked, returned" };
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
      {d.alerts.map((a) => { const [t, x] = ALERT[a.kind](a, e.asset ?? "CKB"); return <Notice key={a.kind} kind="bad" title={t}>{x}</Notice>; })}
      {!d.node && <Notice kind="bad" title="Payments are paused">Ticket sales are paused for now. Guests can still come in, and their payments are collected once it's back.</Notice>}

      <div className="tiles">
        <div className="tile"><span>Sold</span><b>{d.sold}<small> / {e.capacity}</small></b><em>{d.unpaidHolds ? `${d.unpaidHolds} paying now` : " "}</em></div>
        <div className="tile"><span>Checked in</span><b>{d.checkedIn}</b><em>{d.sold ? Math.round((d.checkedIn / d.sold) * 100) : 0}% of sold</em></div>
        <div className="tile lk"><span>Locked, guests' money</span><b>{shannons(d.locked, e.asset)}</b><em>Yours when they're scanned</em></div>
        <div className="tile ok"><span>Paid</span><b>{shannons(d.paid + d.collecting, e.asset)}</b><em>{d.collecting ? `${shannons(d.collecting, e.asset)} arriving` : e.mode === "door" ? "From guests let in" : "As tickets sell"}</em></div>
        <div className="tile"><span>Returned</span><b>{d.returned}</b><em>{d.refundsOwed ? `${d.refundsOwed} refunds you owe` : "tickets"}</em></div>
      </div>

      <GetPaid slug={slug} d={d} act={act} h={h} />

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

      {e.inviteOnly && <Invites slug={slug} h={h} have={d.invites ?? { total: 0, used: 0 }} live={e.status === "live"} />}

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
      <p className="fine">Kofa's payment node can take {d.node ? shannons(d.node.canReceive, e.asset) : "?"} more in payments right now.</p>
      </div>
    </main>
  );
}

const PAYOUT: Record<PayoutView["status"], string> = { sending: "On its way", paid: "Sent", failed: "Didn't go through" };
/** Withdraw collected money to the organizer's own Fiber wallet by pasting an invoice from it. */
function GetPaid({ slug, d, act, h }: { slug: string; d: AdminView; act: (fn: () => Promise<unknown>) => Promise<void>; h: Record<string, string> }) {
  const [invoice, setInvoice] = useState("");
  const payable = d.payable ?? 0, list = d.payouts ?? [];
  const send = (x: FormEvent) => {
    x.preventDefault();
    // Sending the same invoice again is safe: the server pays each invoice once.
    void act(async () => { await api(`/events/${slug}/payouts`, { body: { invoice: invoice.trim() }, headers: h }); setInvoice(""); });
  };
  if (d.ownNodeHost) return (
    <section className="panel getpaid">
      <div className="getpaid-head"><div><h2>Get paid</h2><p className="muted">This event's money goes straight to your own Fiber node at <b className="wrapall">{d.ownNodeHost}</b>. Kofa never holds it, so there's nothing to withdraw here: it's collected on your node as guests are scanned in.</p></div></div>
      {d.event.asset === "CKB" && <LocalEarnings collectedCkb={d.paid / 1e8} lockedCkb={(d.locked + d.collecting) / 1e8} />}
    </section>
  );
  return (
    <section className="panel getpaid">
      <div className="getpaid-head">
        <div><h2>Get paid</h2><p className="muted">Send what you've collected to your own Fiber wallet. Money still locked for guests becomes yours when they're scanned.</p></div>
        <div className="tile ok"><span>Ready to send</span><b>{shannons(payable, d.event.asset)}</b><em>Network fee comes out of this</em></div>
      </div>
      {d.event.asset === "CKB" && <LocalEarnings collectedCkb={d.paid / 1e8} lockedCkb={(d.locked + d.collecting) / 1e8} />}
      {d.payoutsOn === false ? <p className="muted">Payouts are switched off on this copy of Kofa.</p> : payable <= 0 ? <p className="muted">Nothing to send yet. {d.event.mode === "door" ? "Money arrives as guests are scanned in." : "Money arrives as tickets sell."}</p> : (
        <form className="payout-form" onSubmit={send}>
          <label htmlFor="payout-invoice">Invoice from your wallet</label>
          <p className="fine">In your Fiber wallet, make an invoice (receive) for at most {ckb(Math.floor(Math.max(0, payable - Math.max(Math.ceil(payable * 0.005), 1_000_000)) / 1e6) / 100, d.event.asset)}, then paste it here.</p>
          <div className="row"><input id="payout-invoice" className="mono" required minLength={10} placeholder="fibt1…" value={invoice} onChange={(x) => setInvoice(x.target.value)} /><button className="btn go">Send to my wallet</button></div>
        </form>
      )}
      {list.length > 0 && <ul className="list">{list.map((p) => <li key={p.id}><span>{ckb(p.amountCkb, d.event.asset)} · <span className={`pill ${p.status === "paid" ? "paid" : p.status === "failed" ? "lost" : "collecting"}`}>{PAYOUT[p.status]}</span>{p.error ? ` · ${p.error}` : ""}</span><small>{p.feeCkb ? `fee ${ckb(p.feeCkb, d.event.asset)} · ` : ""}{timeSec(p.createdAt)}</small></li>)}</ul>}
    </section>
  );
}

/** Invite codes: shown once, when made. Kofa keeps only their fingerprints, so a lost list can't be shown again. */
function Invites({ slug, h, have, live }: { slug: string; h: Record<string, string>; have: { total: number; used: number }; live: boolean }) {
  const [n, setN] = useState("10");
  const [made, setMade] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const make = async () => {
    setBusy(true);
    setErr("");
    try { setMade((await api<{ codes: string[] }>(`/events/${slug}/invites`, { body: { count: Number(n) }, headers: h })).codes); } catch (e) { setErr(errorText(e)); } finally { setBusy(false); }
  };
  return (
    <section className="panel">
      <h2>Invite codes</h2>
      <p>{have.total ? `${have.used} of ${have.total} codes used.` : "No codes yet. Nobody can buy a ticket until you make some."} Each code buys one ticket.</p>
      {live && <form className="row" onSubmit={(x) => { x.preventDefault(); void make(); }}>
        <label className="field">How many<input inputMode="numeric" value={n} onChange={(x) => setN(x.target.value.replace(/[^\d]/g, ""))} /></label>
        <button className="btn" disabled={busy || !Number(n)}>{busy ? "Making…" : "Make codes"}</button>
      </form>}
      {err && <Notice kind="bad">{err}</Notice>}
      {made.length > 0 && <Notice kind="good" title="Save these now" action={<Copy text={made.join("\n")}>Copy all</Copy>}>These won't be shown again.<pre className="mono codes">{made.join("\n")}</pre></Notice>}
    </section>
  );
}
