# Threat model

## Who holds what power

| Key or party | Can do | If it leaks |
|---|---|---|
| Guest's ticket seed (guest's phone only) | Show a valid QR, release the payment | Thief can use the ticket. Can't send the money to themselves |
| Gate link | Check people in at one event; download that event's offline list (ticket keys and payment fingerprints, by fingerprint of the ticket id) | Thief still needs a guest's live QR. Could mark a ticket used from an old QR seen in the last 6 hours, paying the organizer for someone who didn't come. Organizer can switch it off, even mid-scan |
| Pass-on link | Take over one ticket, once | Whoever opens it first gets the ticket. The holder can make a new link, which cancels the old one, until it's claimed |
| Admin link | See sales, cancel the event, make gate links, show or hide the event on the home page, send the event's collected money to a wallet | **Thief can withdraw the event's collected money to their own wallet.** Locked money still goes back to guests, not to the thief. Organizers should withdraw often |
| Organizer's Fiber node | Holds the organizer's money | Organizer's channel funds are lost. Unscanned pay-at-the-door payments can't be collected without the guests' secrets |
| Demo wallet node | Pays invoices made by this server | Test coins only |
| Server's token for the organizer's node | Make, read, collect and cancel invoices; read channels | Can't send money or close channels. The server tests this at start and refuses to run with a token that can |
| Server's payout token for the organizer's node | Send payments and check them; nothing else | **Can send all the money in the organizer's channels.** Kept apart from the everyday token, which still can't send, and used only by the payout code, which pays each event only what it collected. Without it payouts are switched off. `pnpm live:tokens:check` proves what it can and can't do |
| Guest's browser wallet keys (guest's device only, and in their backup) | Own the guest's on-chain CKB and their channel to the hub | Thief can spend that test CKB. The backup is sealed with the guest's passphrase (PBKDF2, 600,000 rounds, AES-GCM); Kofa never sees keys or passphrase |
| Hub (the test wallet's node, also the guests' channel partner) | Forwards guests' payments to the organizer; holds the other side of each guest's channel | Can't take a guest's money: a channel only pays out by the guest's signed updates. If it vanishes, the guest's wallet force-closes and waits out the delay on chain. It could refuse to forward, which only stops new payments |
| Receipt signing key (in the server's database) | Sign receipts, with ed25519 and the post-quantum ML-DSA-65 (both made from one secret) | Someone could sign false receipts that pass both signature checks. They can't move money. Anyone who saved an earlier digest sees history change (`pnpm verify:receipts`) |
| Invite codes | Buy one ticket each at an invite-only event | Whoever has a code can buy with it once. Stored only as fingerprints |
| An organizer's own node, and the token they give Kofa | Make, read, collect and cancel invoices on *their* node; read its channels | Kofa refuses tokens that can send (it tests with a made-up invoice before saving). A leaked token could cancel unpaid or locked invoices, which returns guests' money and loses the organizer sales, but can't send money. Tokens are sealed with `OWN_NODE_KEY`, kept outside the database |
| `OWN_NODE_KEY` (server settings) | Open the sealed organizer tokens | With a copy of the database too, someone could use organizers' limited tokens (above). Without it, own nodes are off |
| Kofa server | Decides who gets in; talks to the node | See below |

Admin and gate links are stored only as fingerprints. Unknown or missing keys are refused.

## When hosted
Both nodes and the web server share one container. Their keys are made on its disk on first start and are not in the image, the repository or any setting. So:

- Someone who takes over the web server can read the nodes' signing keys and wallet keys. The limited token does not protect against that here.
- The hosting account (and anyone with its token) can read the disk and replace the code.
- The website is served by Vercel, which also passes every request on to the backend. So Vercel can see what is sent, including a ticket's secret at the moment it is scanned, and whoever controls that account or can push to `main` can change the pages guests load.
- `PROXY_KEY`, if leaked, only lets someone get around the limits on tries. It gives no access to money, tickets or events.
- Acceptable only because these are testnet coins. With real money the organizer's node must run apart from the web server.
- The nodes' control ports listen only inside the container. Only the web port is public.

## In the browser
- Every key travels after `#` in the link, which browsers never send to a server or in a Referer. The page moves it into the browser's storage and removes it from the address bar.
- The ticket seed, the organizer's admin key and the gate key are kept in the browser's local storage. Anything that can run script on our pages could read them, so pages allow only our own scripts, styles and fonts (Content-Security-Policy, no third-party code, no framing).
- Security headers on every response: CSP `default-src 'self'` with `frame-ancestors 'none'`, `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`, and camera allowed only for our own pages. They don't help if our own server or its files are changed (see "A dishonest website").
- The gate camera and secure random numbers need https when hosted. Without it the gate falls back to pasted codes.
- Organizers' browsers make the admin key and gate keys themselves (32 random bytes), so a form sent twice after a lost answer makes one event or link. The server refuses short keys and never lets one event's key make a link for another.
- A ticket link is checked against a short public fingerprint of the ticket's key before it's saved, so a wrong link can't replace a working ticket.
- A private ticket link holds the ticket seed. Whoever has it can use the ticket. It never replaces a ticket already on a phone.

## The browser wallet
- The wallet page is the only page that runs the Fiber engine. It is served cross-origin isolated (COOP `same-origin`, COEP `require-corp`) and its CSP adds only `'wasm-unsafe-eval'`, workers from `blob:`, and connections to the public CKB node and the hub. Every other page keeps the strict policy.
- Browsers reach the hub through the site's own address: the server passes WebSocket upgrades, and nothing else, straight to the hub's Fiber port (at most 500 at once). Fiber's own encryption runs end to end; the server can't read or change it.
- Payments go over a route the wallet builds itself (wallet → hub → organizer) from the hub's channel the server names. A lying server could name a wrong channel; the payment would then fail, not go elsewhere: the invoice fixes who is paid and how much.
- Running one wallet on two devices at once can lose money (two copies of a channel). The page says so, and "forget it here" deletes the keys and node data after a restore elsewhere.
- **Watchtowers.** A Fiber channel can be cheated by publishing an old state while the other side is offline; a watchtower is a node that spots this and answers on their behalf. The hub runs Fiber's built-in watchtower, which protects the hub. Nothing watches for the guest while their device is off. That costs them little: their channel only ever pays the hub (tickets) and never receives, so every older state gives the hub less, not more. A ticket payment still locked in an old state (say, from before a hand-back or a cancelled event) can only be collected with the guest's secret, so it goes back to the guest, but only once its lock runs out (up to 14 days) instead of at once. The one case that matters is a guest who received money in the channel (not possible in Kofa today). Fiber can hand the watching to a separate node (`standalone_watchtower_rpc_url` in its settings); we have not tested this from the browser engine. It would be the next step if wallets ever receive money.
- **The fund page (`/fund`).** It sends CKB from the guest's JoyID wallet to their Kofa wallet, using CCC. It trusts JoyID's popup (testnet.joyid.dev) to sign, and public CKB nodes (testnet.ckb.dev, testnet.ckbapp.dev) and cota.nervina.dev to report balances and accept the transaction; any of them could lie about a balance or a result, but none can move the guest's money without JoyID's approval. The page is not cross-origin isolated (JoyID's popup needs `window.opener`), so it has its own, looser policy than `/wallet`, allowing only those hosts, and it never runs the Fiber engine or holds the wallet's keys. A changed page could swap the destination address; the guest sees the address and amount in JoyID's own approval screen, and `shared/fund.ts` accepts only test-network addresses and caps the amount. A send that errors after signing is shown as "can't tell yet", never "failed", so the guest isn't invited to send twice.
- On `localhost` only, the page puts the running engine on `globalThis.kofaFiber` for debugging. Never on a public address.
- The wallet never sends one invoice twice. After a lost answer it only asks its node what happened, and says "can't tell yet" rather than "failed" (Fiber also refuses a second payment for the same invoice: "Payment session already exists").
- Kofa can't move the guest's money, but it serves the page. A changed page could steal the keys (see "A dishonest website"). This is the same trust any web wallet asks for.

## Checks at the gate
1. Gate link is active, and checked again just before letting someone in
2. QR signed by the ticket owner's phone
3. QR from the current 30-second window or one next to it, by the server's clock
4. Secret matches the payment
5. Money still locked on the node (skipped if the node is unreachable)
6. Ticket unused, in the same database step that marks it used
7. If a gate lost the answer, it asks again with the same attempt id. The server says "let in" again only for that gate link, that ticket, and within 2 minutes. Any other repeat is "already used"

## Handing a ticket back
The request is signed by the ticket's own key, names that one ticket, and works for about a minute. It uses a different label from the gate QR, so staff who scan a QR can't turn it into a return. The ticket changes only if it is still unused, in the same step that starts returning the money, so a scan and a return can't both win. Someone with the private ticket link can hand the ticket back, but the money only ever goes to whoever paid.

## What anyone can see
The public record shows totals for each public event (tickets, guests let in, money locked, paid and returned), never a ticket, guest or order. Private events are left out of the record and the home page. Their address ends in 24 random characters, so it can't be guessed, but whoever has the link can open and share it. An event made public and later hidden by its organizer keeps its short address.

An event's name appears in the page for link previews. It is escaped, so it can't add code to the page.

## Not defended
- **A leaked server token.** It can't send money or touch channels, but it could cancel guests' payments or make invoices. It has no end date; replacing it means changing the node's signing key.
- **A guest let in by an offline gate** can still hand the ticket back from their own phone until the gate is back online. The organizer then isn't paid for them. The gate reports it when it syncs.
- **The server could stuff a draw** with entries of its own. The seed and the CKB block keep it from picking winners directly, and every entry is published.
- **A leaked payout token, or someone who takes over the server.** Either can empty the organizer node's channels. The limits per event are in our code, not in the node. With real money the payout token belongs on a separate small service, or payouts need the organizer's signature.
- **The node's signing key** (`fiber/nodes/*/token-key`) can make a token for anything. With real money, the node must run as a different user or on another machine, so the web server can't read this key. On our test PC they share one user, so the limited token gives no protection there against someone who takes over the PC.
- **A dishonest website.** The page code could be changed to send the secret early. Guests rely on whoever hosts the site.
- **Scan, then refuse entry.** The organizer is paid at the scan. We keep the time and gate, nothing more.
- **Seat blocking.** Someone can hold unpaid seats for 10 minutes each. Limits per device and per address slow this but don't stop it.
- **A live QR shown over a video call** works until the real guest is scanned.
- **Pay-now secrets** are stored unencrypted in the server's database. They are useless without the organizer's node.

## Weakest points, worst first
1. Guests must trust the hosted page
2. Seat blocking by one person with many addresses
3. The server's payout token can send money, and a stolen admin link can withdraw an event's money
4. The server's node token has no end date

## Calling an organizer's node

The node address is typed in by a stranger and called from Kofa's server, so it could be aimed at Kofa's own network. Kofa only calls `https://` addresses, refuses private and local addresses when the event is saved, and checks the address each connection really resolved to every time (so a name can't be pointed inside later). No redirects; 10 second limit; answers over 1 MB are dropped. `OWN_NODE_LOCAL=1` lifts the address rules for local testing and must never be set on a public server.

## Agents

`/api/events/<slug>/buy` gives no more than the event page does: an agent gets a ticket only after the organizer's node says its money is locked, the same rule as for people, and it counts against the same per-device and seat limits.

## Quantum computers and newly found weaknesses

In December 2026 Anthropic and OpenAI said they had found weaknesses in the mathematics of some widely used cryptography,
without naming which, and backed the US government's call to move to post-quantum cryptography sooner. Here is where
Kofa stands, part by part:

| Part | What it uses | Where it stands |
|---|---|---|
| Public receipts | ed25519 **and** ML-DSA-65 (NIST FIPS 204), both on every receipt | **Post-quantum.** A forger has to break both. The ML-DSA signature covers the receipt's full contents, so it doesn't lean on SHA-256 either. Receipts are the one thing meant to stay trustworthy for years, so they went first |
| Payment lock (secret and its hash) | SHA-256 | Hashes are not the kind of math these warnings are about, and post-quantum plans keep SHA-256 |
| Sealed wallet backup, sealed organizer tokens, key derivation | AES-256-GCM, PBKDF2, HKDF | Symmetric. Post-quantum plans keep these at 256 bits |
| Gate QR codes, pass-on and hand-back codes | ed25519 | **Not post-quantum, on purpose.** An ML-DSA signature is about 2,400 to 3,300 bytes, against 64: too dense a QR for a phone camera at a dark gate. A gate code is only good for about 36 seconds, so an attack would have to break a key in that time |
| Node access tokens (biscuit) | ed25519 | Set by Fiber's node software. A forged token could at most do what our limited tokens do |
| CKB chain, Fiber channels, node and wallet keys | secp256k1 | Out of Kofa's hands: the whole chain and payment network would have to move, as every blockchain will. If elliptic curves fall, channel funds are at risk everywhere, not only here |
| JoyID passkeys, website connections (TLS) | Their providers' choices | Out of Kofa's hands. Current browsers already use a post-quantum key exchange for TLS |
