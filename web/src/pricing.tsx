import { Link, PageHead } from "./ui.tsx";

/** What Kofa costs, and what isn't charged yet. Plain words, no promises it can't keep. */
export function PricingPage() {
  return (
    <main>
      <PageHead eyebrow="Pricing" title="Free while it's a test" lead="Kofa runs on the Fiber test network, so every coin here is test money and there is nothing to pay." />
      <div className="wrap page">
        <div className="cards3">
          <article className="card"><p className="eyebrow">Guests</p><h2>No Kofa fee</h2><p>You pay the ticket price. Fiber itself may take a tiny network fee on the way: about 0.01 CKB on a 5 CKB ticket.</p><p><Link href="/#events">Find an event</Link></p></article>
          <article className="card"><p className="eyebrow">Organizers</p><h2>Free to list</h2><p>No sign-up, no monthly plan. Create an event, share the link, and run the gate from any phone.</p><p><Link href="/new">Sell tickets</Link></p></article>
          <article className="card"><p className="eyebrow">Later</p><h2>A small fee per guest let in</h2><p>The plan is a small percentage, taken only when a guest walks in. If nobody is let in, Kofa earns nothing, so Kofa wants the same thing you do. It is not charged yet, and the amount isn't decided.</p></article>
        </div>
        <section className="panel">
          <h2>Be paid on your own node</h2>
          <p>Organizers who run their own Fiber node can have ticket money go straight there, so Kofa never holds it. Choose it under <b>Advanced</b> when you <Link href="/new">create an event</Link>.</p>
        </section>
        <section className="panel">
          <h2>What isn't decided yet</h2>
          <p>The exact fee, and whether larger organizers pay a flat monthly price instead. We'd rather ask real organizers first. The full list of what isn't built is on <Link href="/how">How it works</Link>.</p>
        </section>
      </div>
    </main>
  );
}
