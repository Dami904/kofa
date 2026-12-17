# What Kofa doesn't do yet

## Not built
- **Alerts.** Nothing tells us if the hosted copy stops or the channel fails to open; you have to read its log.
- **High availability.** One container, one disk. A redeploy or crash takes the site down for about a minute; money is not affected, scans wait.
- **Offline gate.** The scanner needs to reach our server. If only the payment node is down, guests still get in and the money is collected later.
- **Withdrawals.** Ticket money collects in the organizer node of the Kofa site that sold the ticket. There is no button yet that sends an organizer their share.
- **Stablecoin prices.** Tickets are priced in CKB, whose value moves.
- **Fair draws, passing a ticket to a chosen person.**

## Built, with limits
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
