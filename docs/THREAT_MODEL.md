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
