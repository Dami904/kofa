import { Link, PageHead } from "./ui.tsx";

/** Terms and privacy in plain words. Describes what the code does today, and says so where there's no tool yet. */
export function TermsPage() {
  return (
    <main>
      <PageHead eyebrow="Terms and privacy" title="The rules, in plain words" lead="Kofa is a test service. This page says what that means for you and what we keep about you." />
      <div className="wrap page legal">
        <section className="panel">
          <h2>Terms</h2>
          <h3>It's a test</h3>
          <p>Kofa runs on the Fiber test network. Every coin is free test money with no value. Don't send anything real. It may be slow, change or go offline without warning.</p>
          <h3>What Kofa does</h3>
          <p>Kofa brings organizers and guests together and helps move a payment from one to the other. Organizers run their own events. Kofa isn't the organizer, and doesn't promise that any event will happen or be good.</p>
          <h3>Refunds</h3>
          <p>With pay at the door, a payment that isn't released at the gate goes back to the guest, as described on <Link href="/how">How it works</Link>. With pay now, the organizer has the money already and any refund is up to them.</p>
          <h3>Using Kofa fairly</h3>
          <p>Don't list fake events, try to take money you aren't owed, or break the service. We can take an event off the public pages. Tickets already sold still work.</p>
          <h3>No guarantees</h3>
          <p>Kofa is provided as it is, with no promise that it will always work. It's an early project and the code is open for anyone to read.</p>
        </section>

        <section className="panel">
          <h2>Privacy</h2>
          <h3>What we don't ask for</h3>
          <p>No account, name, email address or phone number. Nothing to sign up with.</p>
          <h3>What we keep</h3>
          <ul className="plain">
            <li><b>Events:</b> what an organizer publishes (name, place, time, price), plus a fingerprint of their private dashboard link. We never keep the link itself.</li>
            <li><b>Tickets and orders:</b> a random ticket number, the public key and payment fingerprint for that ticket, the time and status, and a random device number your browser makes. It's used only to keep to the "most tickets per phone" limit.</li>
            <li><b>Invite codes</b> are kept only as fingerprints, so a lost list can't be read back.</li>
            <li><b>Gate links</b> are kept only as fingerprints too.</li>
            <li><b>Receipts:</b> each time ticket money moves, a signed record of the event, amount and a payment fingerprint that only the payer can match. These are public and can't be deleted, by design.</li>
          </ul>
          <h3>What stays in your browser</h3>
          <p>Your tickets, their keys and your wallet are saved on your device. If you clear your browser's data, they go with it. Back up your wallet from the wallet page.</p>
          <h3>Addresses and logs</h3>
          <p>Your internet address is used briefly, in memory, to slow down abuse. It isn't saved in our records. Our server logs note what went wrong and where, not who you are.</p>
          <h3>Who else sees requests</h3>
          <p>The website is hosted on Vercel and the server on Railway, so they handle your requests. The server asks CoinGecko for a price to show estimates in your own currency. Your browser doesn't contact CoinGecko. If you use the browser wallet or fund it from JoyID, your browser talks to public CKB test network servers and to JoyID.</p>
          <h3>Deleting things</h3>
          <p>There's no delete button yet. If you'd like something removed, <a href="https://github.com/Dami904/kofa/issues" target="_blank" rel="noreferrer">tell us on GitHub</a>. Please don't post private links or keys there. Signed receipts can't be removed.</p>
        </section>

        <p className="after">This page isn't legal advice, and it will change as Kofa does. See also <Link href="/trust">Trust and safety</Link>.</p>
      </div>
    </main>
  );
}
