# What Kofa doesn't do yet

## Not built
- **High availability.** One container, one disk. A redeploy or crash takes the site down for about a minute; money is not affected, scans wait (or, at the gate, are checked offline).
- **Payouts to a plain CKB address.** Organizers withdraw to a Fiber wallet only.

- **Cash in local money.** Kofa shows earnings in local currencies as an estimate only. There's no testnet way to turn CKB into naira or shillings; on mainnet that's the organizer's own exchange step.
- **Receipts anchored on chain.** Receipts are signed and chained, so a changed or missing one is caught, but Kofa could rewrite the whole history with its own key. Anyone who saved a recent digest would catch that (`pnpm verify:receipts <site> <digest>`); posting the digest on chain now and then would let everyone catch it.

## Built, with limits
- **Deposits** can't be combined with a fair draw, and need pay at the door. If the event is cancelled, the locked part returns by itself but the deposit is a refund the organizer owes, shown on their dashboard.
- **Agents** pay the invoice from their own Fiber node; there's no agent identity check. Invite codes are how an organizer limits who buys.
- **An organizer's own node** must be reachable on the internet over https. Kofa can't read which network it's on (the limited token isn't allowed to), so a mainnet node just refuses Kofa's testnet invoices and the order ends unpaid. While it's offline, its guests can't buy and scans can't collect; locked money waits and goes back to guests when the locks end. Browser-wallet payments to it go by Fiber's public routes, which may not reach every node. Tested with our second local node standing in for an organizer's, not with a stranger's.
- **Receipts made before 18 December 2026 got their post-quantum signature later**, when the server first started with it. That signature vouches for the same contents, but it was made then, not at the time of the sale.
- **Checking receipts gets slower as they grow.** Each takes about 15 ms to check (both signatures), so /proof would take about 15 seconds for 1,000 receipts. Fine for now; checking only new ones since a saved digest would fix it.
- **The local-money estimate** depends on CoinGecko's free price feed; when it's down, the last good price is shown with its time, or nothing.
- **The browser wallet pays in CKB only**, not RUSD yet. It needs a modern browser with cross-origin isolation (current Chrome, Edge, Firefox, Safari). The first start downloads about 7 MB. It is tested in desktop Chromium, including phone and tablet screen sizes, but not yet on a real phone's browser.
- **The hub is the test wallet's node.** Guests' channels and the test wallet share one node, one container. If it is down, browser wallets can't pay (their money is safe; nothing moves without them). Funding needs on-chain CKB at the guest's wallet address: from a JoyID wallet on the `/fund` page (JoyID only, see below), or the testnet faucet as the fallback.
- **The browser wallet's payment problems are logged only in that browser's console**, not on the server. The order page still asks the organizer's node, so a ticket is never lost to this.
- **A new browser wallet can't pay for its first few minutes.** It has to learn the network map from the hub first (measured: about 7 minutes). The page says so and waits; it happens once per device, and usually while the guest is getting test CKB and opening the channel anyway.
- **No watchtower watches for the guest while their device is off** (see the threat model for why this costs them little).
- **The browser wallet trusts one public CKB node** (testnet.ckbapp.dev) for its on-chain balance; Fiber in the browser uses the same one. The `/fund` page also uses testnet.ckb.dev (through CCC) and JoyID's aggregator, cota.nervina.dev.
- **Alerts reach a chat only if `ALERT_WEBHOOK_URL` is set** (Discord or Slack), and only while the server runs. If the whole server is down, the scheduled GitHub check (every 30 minutes) fails and GitHub emails the repo owner (GitHub pauses scheduled checks after 60 days without commits). Only "node down" gets a follow-up when it's fixed; money alerts just stop. A restart repeats open alerts once. Events that ended more than 15 days ago are not watched.
- **The offline gate trusts its own list.** It can let a ticket in twice if two gates are offline at once, or if the guest hands the ticket back from their phone while the gate is offline. Both show up when the gate is back online, and only for check-ins made offline. A gate keeps its list for 12 hours and the server takes offline check-ins up to 6 hours old.
- **The offline list shows a gate how many tickets exist** and which were used, as fingerprints. Nothing about guests or money.
- **RUSD prices need RUSD channels.** RUSD is Stable++'s US-dollar stablecoin on Fiber testnet. Its test coins come from a faucet that needs a connected wallet, so the hosted test wallet can pay RUSD tickets only once someone has funded its RUSD channel. Until then guests pay RUSD tickets from their own Fiber wallet.
- **RUSD is switched off.** The server can price events in RUSD, and the browser wallet can open an RUSD channel to the hub and pay from it through the hub's RUSD channel to the organizer. We could not get test RUSD, so no RUSD payment has been tried live, and the site offers CKB only (`OFFERED` in `shared/asset.ts`). Even when switched on, the wallet offers RUSD only once the hub has an RUSD route. The pieces that decide which coin and which channel are tested; the payment itself is not.
- **Funding from a wallet: JoyID only, and its approval step untested by us.** The `/fund` page uses CCC with JoyID. We tested the transfer itself with a test key (committed on chain); the JoyID popup needs a person with a JoyID passkey. Other CKB wallets (MetaMask via CCC, UniSat, OKX) aren't offered yet; the faucet link stays as a fallback.
- **Passing a ticket on is a link.** Whoever opens it first gets the ticket, so it should go only to the chosen person. The link also carries the payment secret for pay-at-the-door tickets, which the old phone keeps knowing; that secret alone can't get anyone in.
- **Fair draws are checkable, not trustless.** Anyone can repeat a draw from the published seed, its earlier fingerprint and the first CKB block made after entries closed, with its parent to prove it is the first. But the server sees entries come in and could add its own; it can't choose the block or change the seed. The page checks the numbers but takes the two blocks as given; anyone can look them up by number on the CKB explorer. Entries are capped at 10 per seat.
- **Withdrawals go to a Fiber wallet only.** The organizer pastes an invoice from their own Fiber wallet; there is no payout to a plain CKB address yet. Each event can send only what it collected, less up to 0.5% (at least 0.01 CKB) held for the network fee.
- **Payouts leave through the organizer node's own public channel** (1000 test CKB to a public node), not the channel the ticket money arrived in. Nothing moves money between the two, so once about 1000 CKB has been paid out, payouts stop until someone tops that channel up.
- **A stolen dashboard link can withdraw that event's money.** Organizers should withdraw often.
- **One channel of 499 test CKB, never topped up.** Money only flows from the demo wallet to the organizer, so after about that much in paid tickets the demo wallet stops working.
- **One organizer node.** Every event on a Kofa server is paid into the same Fiber node. Organizers only hold their own money if they run their own server and node. The Sell tickets page says so before they create an event.
- **The public record is our own count.** Fiber payments are private, so nobody can check each one on the chain. Only the channels they move through can be seen there.
- **Anyone can list an event.** Nobody checks organizers first. Whoever runs the site can take a bad event off the public pages (`pnpm deploy:hide`), but its link keeps working.
- **Testnet only.** No real money.
- **Guests need a Fiber wallet.** The demo wallet is a second node we run, paying up to 20 test CKB per ticket.
- **If our server or the organizer's node disappears, money can stay locked for up to 14 days**, whatever the event's date. Normally we cancel the lock and it returns within seconds.
- **Guests pay a small network fee** when their payment crosses other nodes (about 0.01 CKB on a 5 CKB ticket). It comes back too if the payment is cancelled.
- **Pay at the door works up to 12 days ahead.** Fiber locks last 14 days at most.
- **No-shows cost the organizer the sale** with pay at the door.
- **Limits are per device, not per person.** Someone with several browsers can get around them.
- **Tickets can be handed back only with pay at the door**, until the scan. The organizer cannot set a cut-off, so a guest can hand back at the last minute.
- **Pay-now refunds are manual.** Cancelling marks guests as owed a refund but does not send it.
- **Tickets live in one browser.** Clearing the browser's data or losing the phone loses the ticket, unless the guest copied its private ticket link. With pay at the door the money still returns after the event.
- **Organizer links live in one browser too.** The dashboard link is saved in the browser that made the event and shown once to copy. Lose both and the dashboard is gone; the event still runs and no-shows are still refunded.
- **Gate links are shown once.** Make a new one if it's lost, and switch the old one off.
- **The gate can't check tickets offline.** With no connection it says "Not checked" and asks to scan again.
- **The demo wallet stops at 160 test CKB locked at once**, so one visitor can tie it up for a while.
- **If the gate scans while the organizer's node is down and it stays down until the lock ends**, the guest gets in and the organizer isn't paid. The dashboard counts these.
- **Room for about 120 unfinished payments** at a time across all events.

## Not checked yet
- Locks actually held for days. Two 12-day test locks are running since 17 December.
- Real phones and cameras. QR reading is only tested on computer-made blurry, dark, grainy and tilted pictures, and the gate page only with pasted codes.
- Screen readers. Pages use labelled controls and plain HTML, but no one has tested them with one.
