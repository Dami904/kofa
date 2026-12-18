import { useEffect, useState } from "react";
import { api, ckb, day, plural, shannons, time, usePoll, type EventView, type RecordView } from "./lib.ts";
import { COVERS, COVER_NAMES, coverFor, type Cover } from "../../shared/covers.ts";
import { Door, Link, Loading, Notice, Pic, Qr, Trim } from "./ui.tsx";

type Scene = "locked" | "in" | "back";
const PRICE = 5;

/** A toy version of the real thing. Press a button, watch where the money goes. */
function DoorDemo() {
  const [scene, set] = useState<Scene>("locked");
  const say = { locked: "5 CKB is locked. It's still the guest's.", in: "Door open. The organizer has the 5 CKB.", back: "Event off. The 5 CKB is back with the guest." }[scene];
  return (
    <div className="demo">
      <Door open={scene === "in"} sign={scene === "back" ? <b>No show tonight</b> : <><b>{PRICE} CKB</b><span>locked</span></>} />
      <div className="demo-panel">
        <div className={`flow at-${scene}`}>
          <p className="purse"><span>Guest</span><b>{scene === "back" ? 20 : 15}</b></p>
          <div className="rail"><i className="coin">5</i></div>
          <p className="purse"><span>Organizer</span><b>{scene === "in" ? 5 : 0}</b></p>
        </div>
        <p className="say" aria-live="polite">{say}</p>
        {scene === "locked"
          ? <div className="demo-btns"><button className="btn go" onClick={() => set("in")}>Scan the ticket</button><button className="btn ghost" onClick={() => set("back")}>Cancel the event</button></div>
          : <div className="demo-btns"><button className="btn ghost" onClick={() => set("locked")}>Start again</button></div>}
      </div>
    </div>
  );
}

/** One bar per way of selling tickets: who holds the money, from buying to the door. */
function WhoHolds() {
  return (
    <figure className="holds">
      <div className="holds-head" aria-hidden="true"><span>You buy</span><span>Days go by</span><span>The door</span></div>
      <div className="hold"><h3>Most tickets</h3><div className="bar"><span className="theirs">The seller holds your money from the first second</span></div><p>If the event is cancelled, you ask for a refund and wait.</p></div>
      <div className="hold"><h3>Kofa</h3><div className="bar"><span className="yours">Locked, but still yours</span><span className="paid">Paid</span></div><p>If the event is cancelled, the lock opens and your money is back. Nobody has to approve it.</p></div>
      <figcaption className="key"><span><i className="dot yours" />Yours, locked</span><span><i className="dot theirs" />Out of your hands</span><span><i className="dot paid" />Organizer paid, you're inside</span></figcaption>
    </figure>
  );
}

function LiveCode() {
  const [n, set] = useState(30);
  const [tick, setTick] = useState(0);
  useEffect(() => { const t = setInterval(() => set((x) => (x > 1 ? x - 1 : (setTick((y) => y + 1), 30))), 1000); return () => clearInterval(t); }, []);
  return <div className="mini code"><Qr label="Sample QR code" text={`Kofa sample only, not a ticket ${tick}`} /><p><b>{n}s</b> to a new code</p></div>;
}
function GateMini() {
  const [i, set] = useState(0);
  const rows = [["ok", "Let them in", "Paid 5 CKB"], ["no", "Already used", "Came in at 19:42"], ["no", "Old screenshot", "Ask them to open the ticket"]];
  return <button className={`mini gatebox ${rows[i][0]}`} onClick={() => set((i + 1) % rows.length)} aria-label="Show the next scan result"><b>{rows[i][1]}</b><span>{rows[i][2]}</span><small>Tap to scan the next guest</small></button>;
}

export function EventCard({ e, preview }: { e: EventView; preview?: boolean }) {
  const d = new Date(e.startsAt);
  const Wrap = preview ? ("div" as const) : Link;
  return (
    <Wrap {...(preview ? {} : { href: `/e/${e.slug}` })} className={preview ? "event-card preview" : "event-card"}>
      <span className="event-top"><Pic cover={coverFor(e)} className="event-pic" /><span className="when"><b>{d.getDate()}</b>{d.toLocaleDateString(undefined, { month: "short" })}</span><span className={`tag m-${e.mode}`}>{e.mode === "door" ? "Pay at the door" : "Pay now"}</span></span>
      <span className="event-body"><strong>{e.title}</strong><span>{e.venue}</span><span>{day(e.startsAt)}, {time(e.startsAt)}</span></span>
      <span className="event-foot"><b>{ckb(e.priceCkb, e.asset)}</b><span>{e.left ? `${e.left} left` : "Sold out"}</span></span>
    </Wrap>
  );
}

function Events() {
  const [all, setAll] = useState(false);
  const { data, error, reload } = usePoll(() => api<{ events: EventView[] }>("/events"), 20_000, []);
  if (!data && error) return <Notice kind="bad" title="Events didn't load" action={<button className="btn small" onClick={reload}>Try again</button>}>{error.message}</Notice>;
  if (!data) return <Loading what="events" />;
  if (!data.events.length) return <Notice title="No events on sale yet" action={<Link className="btn small" href="/new">Sell tickets</Link>}>Make the first one. It takes about a minute.</Notice>;
  const shown = all ? data.events : data.events.slice(0, 6);
  return <>
    <div className="event-grid">{shown.map((e) => <EventCard key={e.slug} e={e} />)}</div>
    {!all && data.events.length > shown.length && <p className="more-events"><button className="btn line" onClick={() => setAll(true)}>Show all {data.events.length} events</button></p>}
  </>;
}

const PATH: [string, string, string][] = [
  ["1", "Get a ticket", "Pick an event and pay. Your money is locked, not handed over."],
  ["2", "Show it at the door", "Your phone shows a code that changes every 30 seconds. Gate staff scan it."],
  ["3", "The money moves", "The scan releases your payment to the organizer. No show, no payment: it comes back."],
];

const KINDS: Record<Cover, string> = {
  concert: "Guests commit early, and nobody risks a fake show.",
  party: "A guest list that doesn't depend on screenshots.",
  talk: "Meetups and conferences with real RSVPs.",
  workshop: "Classes where seats are paid for only when people turn up.",
  comedy: "Fuller rooms, and no refund queue if it's called off.",
  festival: "Market days and food nights, sold ahead.",
};

/** Totals for every public event, live. Shows nothing if they can't be read. */
function Live() {
  const { data } = usePoll(() => api<RecordView>("/record"), 30_000, []);
  if (!data) return null;
  const t = data.totals;
  return (
    <section className="livebar" aria-label="Live totals">
      <div className="wrap livebar-in">
        <p className="livebar-tag"><i aria-hidden="true" />Live on testnet</p>
        <dl>
          <div><dt>Tickets sold</dt><dd>{t.sold}</dd></div>
          <div><dt>Let in</dt><dd>{t.letIn}</dd></div>
          <div><dt>Locked now</dt><dd>{shannons(t.locked)}</dd></div>
          <div><dt>Paid to organizers</dt><dd>{shannons(t.paid)}</dd></div>
          <div><dt>Returned to guests</dt><dd>{shannons(t.returned)}</dd></div>
        </dl>
        <Link href="/record">See the record</Link>
      </div>
    </section>
  );
}

const QUESTIONS: [string, string][] = [
  ["Can the organizer take my money early?", "Not with pay at the door. Your payment can only be collected when your ticket is scanned at the gate."],
  ["What if I can't make it?", "With pay at the door, open your ticket and hand it back: the money returns right away and the seat goes to someone else. If you forget, it comes back after the event. Organizers who don't want that can choose Pay now instead, and the event page always says which one it is."],
  ["What if the event is cancelled?", "Every unused payment is let go in one press, usually within seconds. With Pay now, the organizer has your money already and must refund you themself."],
  ["What if Kofa goes offline?", "The lock has its own end date. If nobody collects the payment, your wallet gets it back by itself, within 14 days at the very most."],
  ["Do I need a wallet?", "To pay yourself, yes: one that speaks Fiber. This is testnet, so there's also a demo wallet on the payment page that pays small tickets for you."],
  ["What does Kofa charge?", "Nothing today. Fiber itself may take a tiny network fee on the way, around 0.01 CKB on a 5 CKB ticket."],
];

export function Home() {
  useEffect(() => { if (location.hash === "#events") document.getElementById("events")?.scrollIntoView(); }, []);
  return (
    <main>
      <section className="hero">
        <div className="wrap hero-in">
          <div className="hero-text">
            <h1>Your money stays yours until you're through the door.</h1>
            <p className="lead">Kofa sells event tickets that get paid at the gate. Buying locks your money. Walking in releases it. If the event is cancelled, it comes back.</p>
            <p className="row"><Link href="/#events" className="btn go">Find an event</Link><Link href="/new" className="btn ghost">Sell tickets</Link></p>
          </div>
          <DoorDemo />
        </div>
      </section>
      <Trim />
      <Live />

      <section className="wrap band" id="events">
        <div className="split"><div><p className="eyebrow">Events</p><h2>On sale now</h2></div><Link className="btn line small" href="/new">Add your event</Link></div>
        <Events />
      </section>

      <section className="wrap band">
        <p className="eyebrow">Any kind of event</p>
        <h2>From a campus hall to a concert stage</h2>
        <div className="kinds">
          {COVERS.map((c) => (
            <Link key={c} href={`/new?cover=${c}`} className="kind">
              <Pic cover={c} />
              <span><b>{COVER_NAMES[c]}</b><small>{KINDS[c]}</small></span>
            </Link>
          ))}
        </div>
      </section>

      <section className="soft band">
        <div className="wrap">
          <div className="center"><p className="eyebrow">How it works</p><h2>How it works</h2></div>
          <ol className="path">{PATH.map(([n, t, x]) => <li key={n}><span>{n}</span><h3>{t}</h3><p>{x}</p></li>)}</ol>
          <p className="center"><Link href="/how">Each step in detail</Link></p>
        </div>
      </section>

      <section className="wrap band">
        <p className="eyebrow">Your money</p>
        <h2>Who holds your money before the show?</h2>
        <div className="sheet"><WhoHolds /></div>
        <p className="after"><Link href="/record" className="btn line small">See where the money is for every public event</Link></p>
      </section>

      <section className="night band">
        <div className="wrap">
          <p className="eyebrow">At the gate</p>
          <h2>At the gate</h2>
          <div className="boxes">
            <article className="box wide"><div><h3>A ticket that won't screenshot</h3><p>The QR changes every 30 seconds. A screenshot sent to a friend won't work at the gate.</p></div><LiveCode /></article>
            <article className="box"><h3>A clear yes or no</h3><p>Gate staff see one big answer. Two phones scanning the same ticket at once still let in one person.</p><GateMini /></article>
            <article className="box"><h3>A link for the gate only</h3><p>Staff open a link, not your account. It checks people in and does nothing else. Switch it off whenever you like.</p><div className="mini links"><p><span>Main gate</span><b>On</b></p><p><span>Back door</span><s>Off</s></p></div></article>
            <article className="box wide"><div><h3>Cancel without the refund queue</h3><p>One press lets go of every unused payment. You never held the money, so there is nothing to send back.</p></div><div className="mini refunds" aria-hidden="true">{[5, 5, 5, 5].map((n, i) => <p key={i}><span>Guest {i + 1}</span><b>{n} CKB back</b></p>)}</div></article>
          </div>
        </div>
      </section>

      <section className="wrap band ask">
        <div className="ask-side">
          <p className="eyebrow">Questions</p>
          <h2>Questions</h2>
          <div className="help"><h3>More questions?</h3><p>Each step from buying to the gate, and what isn't built yet.</p><Link className="btn small" href="/how">How Kofa works</Link></div>
        </div>
        <div className="faq">{QUESTIONS.map(([q, a]) => <details key={q}><summary>{q}</summary><p>{a}</p></details>)}</div>
      </section>

      <section className="wrap last-wrap">
        <div className="last">
          <div><h2>Running an event?</h2><p className="lead">Name it, price it, share the link. No account to make.</p></div>
          <Link href="/new" className="btn big">Sell tickets</Link>
          <Link href="/organizers" className="btn ghost">How it works for organizers</Link>
        </div>
      </section>
    </main>
  );
}
export const seatsText = (e: EventView) => (e.left ? `${plural(e.left, "seat")} left` : "Sold out right now");
