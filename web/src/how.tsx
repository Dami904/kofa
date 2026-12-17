import { Link, PageHead } from "./ui.tsx";

const STEPS: [string, string, string][] = [
  ["Your phone makes a secret", "When you tap Get a ticket, your phone makes a random secret and keeps it. The organizer is sent only a fingerprint of it, which can't be turned back into the secret.", "Phone"],
  ["You pay, and the money locks", "The organizer's Fiber node makes an invoice tied to that fingerprint. Your payment travels over Fiber and stops one step short: locked in the organizer's channel, still yours. Your ticket appears the moment the lock is in place.", "Locked"],
  ["You open your ticket at the gate", "The QR holds the secret, signed by your phone and changing every 30 seconds. The gate checks the signature and that the ticket hasn't been used.", "Gate"],
  ["The secret opens the lock", "Kofa hands the secret to the organizer's node, which collects the payment. The organizer is paid at the moment you walk in, not before.", "Paid"],
  ["Or the lock is cancelled", "If the event is cancelled, or you never come, the organizer's node cancels the lock and the money goes back along the same path. If nobody does anything at all, the lock runs out and your wallet takes it back by itself.", "Back"],
];

export function HowPage() {
  return (
    <main className="how">
      <PageHead eyebrow="The journey of a ticket" title="How Kofa works" lead="Kofa uses a feature of Fiber Network called a hold invoice. Here is the whole journey, in five steps." />
      <div className="wrap page narrow">
      <ol className="steps">
        {STEPS.map(([t, x, k], i) => <li key={t}><span className={`step-mark s${i}`}>{k}</span><div><h2>{t}</h2><p>{x}</p></div></li>)}
      </ol>
        <h2 className="sub">Two ways to sell</h2>
        <div className="two-cards">
          <div className="card"><h3>Pay at the door</h3><p>Everything above. Guests keep their money until they're inside, and can hand a ticket back if plans change. Events must end within 12 days, because a Fiber lock lasts 14 days at most.</p></div>
          <div className="card"><h3>Pay now</h3><p>Kofa makes the secret and collects as soon as the ticket is saved. Works for any date. Refunds after a cancellation are up to the organizer.</p></div>
        </div>
        <h2 className="sub">What we're honest about</h2>
        <ul className="honest">
          <li>This runs on Fiber testnet. Every CKB is test money.</li>
          <li>Every event on this site is paid into one Fiber node that Kofa runs, so an organizer's earnings sit there, not in their own wallet. With pay at the door, locked money isn't Kofa's to take: it opens only with the guest's ticket. Organizers who run their own copy of Kofa are paid directly.</li>
          <li>We don't ask for names, emails or phone numbers. We keep the ticket, its payment and when it was scanned. Your phone keeps the key that opens it.</li>
          <li>The page on your phone makes your secret, so you trust whoever hosts it not to change that code.</li>
          <li>The organizer is paid when you're scanned, even if they then turn you away. The scan time and gate are recorded.</li>
          <li>Lose your phone and you lose the ticket, unless you saved its private link. With pay at the door the money still comes back after the event.</li>
          <li>If the organizer's node is offline when you're scanned and stays offline until the lock ends, they lose that payment. You still got in.</li>
        </ul>
        <p className="row"><Link className="btn go" href="/#events">Find an event</Link><Link className="btn line" href="/new">Sell tickets</Link></p>
      </div>
    </main>
  );
}
