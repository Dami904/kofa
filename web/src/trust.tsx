import { Link, PageHead } from "./ui.tsx";

const REPO = "https://github.com/Dami904/kofa";

const GUARDS: [string, string][] = [
  ["No ticket before the money is locked", "A ticket appears only after the organizer's payment node says your payment is locked. Not when the page says so."],
  ["One ticket, one person, once", "Even when two phones scan the same ticket in the same moment, only one gets in."],
  ["The key to your payment stays on your phone", "It leaves your phone only inside the ticket code at the gate. It never appears in our logs or in anything we send back."],
  ["Gate links can only check people in", "They can't see sales or move money. Switch one off and it stops at once."],
  ["Slow answers are never treated as failures", "If a payment's answer gets lost, the order stays open and Kofa asks again until it knows. Money is never counted twice, or dropped."],
  ["Every order is saved first", "Before Kofa asks the payment node for anything, the order is written down. A crash in the middle forgets nothing."],
];

/** What Kofa does to keep money safe, and what it can't promise yet. Plain words, with links to the evidence. */
export function TrustPage() {
  return (
    <main>
      <PageHead cover="concert" eyebrow="Trust and safety" title="How your money is kept safe" lead="The short version of what's in place, what isn't, and where you can check for yourself." />
      <div className="wrap page">
        <section className="panel">
          <p className="eyebrow">The promise</p>
          <h2>The organizer is paid for a ticket only if that guest was let in</h2>
          <p>With pay at the door, your payment is locked when you buy. Scanning your ticket at the gate releases it to the organizer. If the event never happens, or you hand your ticket back, the money returns to you. Nobody has to approve a refund.</p>
          <p><Link href="/record">See where the money is now</Link> · <Link href="/proof">Check every money move as a signed receipt</Link></p>
        </section>

        <section>
          <p className="eyebrow">What's in place</p>
          <h2>Six things that must never break</h2>
          <div className="cards3">{GUARDS.map(([t, x]) => <article className="card" key={t}><h3>{t}</h3><p>{x}</p></article>)}</div>
          <p className="after">Each of these has a test that fails if the protection is removed. A script takes each one out in turn and checks that a test notices: 164 of 164 were caught.</p>
        </section>

        <section className="panel">
          <p className="eyebrow">Fair to know</p>
          <h2>What we can't promise yet</h2>
          <ul className="plain">
            <li><b>It's a test network.</b> Every coin on Kofa today is free test money.</li>
            <li><b>On this demo, Kofa runs the organizer's payment node.</b> After a scan, collected money waits there until the organizer withdraws it. Organizers who run their own node are paid straight onto it instead.</li>
            <li><b>No outside security review yet.</b> We'd want one before real money.</li>
            <li><b>Receipts are signed, not yet anchored on the CKB chain.</b> If Kofa rewrote history, the signatures and links would break, but nothing outside Kofa holds a copy yet.</li>
          </ul>
        </section>

        <section className="panel">
          <p className="eyebrow">Check it yourself</p>
          <h2>Read the details</h2>
          <ul className="plain">
            <li><a href={`${REPO}/blob/main/docs/THREAT_MODEL.md`} target="_blank" rel="noreferrer">Who is trusted, and what happens if a key leaks</a></li>
            <li><a href={`${REPO}/blob/main/docs/LIMITATIONS.md`} target="_blank" rel="noreferrer">Everything that isn't handled yet</a></li>
            <li><a href={`${REPO}/blob/main/docs/API_NOTES.md`} target="_blank" rel="noreferrer">What the payment nodes really do, measured</a></li>
            <li><a href={REPO} target="_blank" rel="noreferrer">The source code</a></li>
          </ul>
          <p>Found a problem? Please <a href={`${REPO}/issues`} target="_blank" rel="noreferrer">tell us on GitHub</a>. Don't put keys or private links in it.</p>
        </section>
      </div>
    </main>
  );
}
