import { Link, PageHead } from "./ui.tsx";

const FEATURES: [string, string][] = [
  ["No account", "Fill in one form. You get a public link to share and a private dashboard link that works like a key."],
  ["Pay at the door, or pay now", "At the door, you're paid for the guests who walk in. Or take the money when they buy, for events further away."],
  ["A deposit up front", "Take part of the price when they buy, and the rest at the gate. Some money in advance, and the rest still safe for guests."],
  ["Gate links for your staff", "Staff open a link on their phone. It checks people in and does nothing else. Switch it off any time."],
  ["Works without signal", "Download the guest list before the doors open. Scans are saved on the phone and sent when it's back online."],
  ["Cancel in one press", "Every unused payment is let go at once. You never held the money, so there's no refund queue."],
  ["Invite-only and fair draws", "Hand out one-use codes, or let people enter a draw when more want in than the room holds."],
  ["Your money, your wallet", "Withdraw what you've collected to your own Fiber wallet, or be paid straight onto your own node."],
];

const STEPS: [string, string][] = [
  ["Create the event", "Name, place, date, price and seats. About a minute."],
  ["Share the link", "Guests pay from the event page. A ticket appears the moment their payment is locked."],
  ["Run the gate", "Open the gate link on a phone and scan. Green means in, red means no."],
  ["Get paid", "Each scan releases that guest's payment to you. Watch it land on your dashboard."],
];

/** The page for people who run events. Every item here is something Kofa does today. */
export function OrganizersPage() {
  return (
    <main>
      <PageHead cover="talk" eyebrow="For organizers" title="Guests commit early. You're paid when they walk in." lead="People hesitate to pay an organizer they don't know. Kofa locks their payment instead of handing it over, so more of them say yes.">
        <p className="row"><Link href="/new" className="btn go">Sell tickets</Link><Link href="/pricing" className="btn ghost">See pricing</Link></p>
      </PageHead>
      <div className="wrap page">
        <section>
          <p className="eyebrow">Everything you need on the night</p>
          <h2>What you can do</h2>
          <div className="cards4">{FEATURES.map(([t, x]) => <article className="card" key={t}><h3>{t}</h3><p>{x}</p></article>)}</div>
        </section>

        <section className="panel">
          <p className="eyebrow">Four steps</p>
          <h2>From idea to paid</h2>
          <ol className="path four">{STEPS.map(([t, x], i) => <li key={t}><span>{i + 1}</span><h3>{t}</h3><p>{x}</p></li>)}</ol>
        </section>

        <section className="panel">
          <p className="eyebrow">Your dashboard</p>
          <h2>See it sell, live</h2>
          <p className="muted">Example numbers, to show what you'll see. Your own fill in as tickets sell.</p>
          <div className="tiles four">
            <div className="tile"><span>Sold</span><b>212</b><em>of 300 seats</em></div>
            <div className="tile lk"><span>Locked</span><b>640 CKB</b><em>Guests' money, waiting</em></div>
            <div className="tile ok"><span>Paid to you</span><b>420 CKB</b><em>Guests who were let in</em></div>
            <div className="tile"><span>Let in</span><b>140</b><em>so far tonight</em></div>
          </div>
        </section>

        <section className="panel">
          <p className="eyebrow">Fair to know</p>
          <h2>What you give up</h2>
          <ul className="plain">
            <li>With pay at the door, you're paid when guests walk in, not before. Guests who don't come don't pay. A deposit covers part of that.</li>
            <li>Pay at the door works for events ending within 12 days. For events further away, choose pay now.</li>
            <li>With pay now, you hold the money, so a refund after a cancellation is up to you.</li>
            <li>This is a test network today. Every coin is test money. <Link href="/how">How it works</Link> lists what isn't built yet.</li>
          </ul>
        </section>

        <section className="last">
          <div><h2>Ready when you are</h2><p className="lead">Free while it's a test. No account to make.</p></div>
          <Link href="/new" className="btn big">Sell tickets</Link>
        </section>
      </div>
    </main>
  );
}
