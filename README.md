![Kofa: your money stays yours until you're through the door](docs/img/home.png)

# Kofa

**Buying a ticket shouldn't mean trusting a stranger with your money.**

[![CI](https://github.com/Dami904/kofa/actions/workflows/ci.yml/badge.svg)](https://github.com/Dami904/kofa/actions/workflows/ci.yml)
[![Tests](https://img.shields.io/badge/tests-325%20passing-22C55E?style=flat)](#tested-not-claimed)
[![Safety checks](https://img.shields.io/badge/safety%20checks-164%20of%20164%20caught-22C55E?style=flat)](#how-we-know-it-holds)
[![Live](https://img.shields.io/badge/live-kofa--tickets.vercel.app-000000?style=flat)](https://kofa-tickets.vercel.app)
[![Fiber testnet](https://img.shields.io/badge/Fiber%20v0.10.1-CKB%20testnet-1f1f23?style=flat)](https://github.com/nervosnetwork/fiber/releases/tag/v0.10.1)

Kofa sells event tickets that are paid at the gate. Buying one locks the guest's payment on [Fiber Network](https://github.com/nervosnetwork/fiber), the payment channel network on Nervos CKB. Scanning the ticket releases it to the organizer. If the event is cancelled, the guest can't go, or nobody ever turns up, the money goes back. Nobody has to approve a refund, and until the scan the money is still the guest's.

**[Live site](https://kofa-tickets.vercel.app)** · [Judge it in 90 seconds](#judge-it-in-90-seconds) · [Verify it yourself](#verify-it-yourself-in-30-seconds) · [The proof](#the-proof) · [How it works](#how-it-works) · [Tested, not claimed](#tested-not-claimed) · [What's real, what's simulated](#whats-real-whats-simulated) · [Limits](#limits)

<!--
  DEMO VIDEO GOES HERE (under the header, before "Judge it in 90 seconds").
  On GitHub: edit README.md in the browser, drag the .mp4 into this spot and GitHub inserts a
  https://github.com/user-attachments/assets/... link that plays inline. Then add:
  - a clickable thumbnail (img.youtube.com/vi/<id>/maxresdefault.jpg wrapped in a link),
  - a chapter table: | [0:00](youtu.be/<id>?t=0) | the problem | ... with one row per scene,
  - one paragraph saying what is real in the footage (testnet, our own events, the test wallet),
  - a "demo video" badge in the row above.
-->

## Judge it in 90 seconds

**Live site:** [kofa-tickets.vercel.app](https://kofa-tickets.vercel.app). Everything on it is real Fiber testnet money, which has no value. A test wallet on the payment page pays for you, and it is a real second Fiber node.

| | |
|---|---|
| **325** | tests passing, in 24 files. They need no keys, coins or blockchain |
| **164** | safety checks, each removed in turn by `pnpm test:guards`. Every removal was caught by a test |
| **2** | signatures on every receipt: ed25519 and the post-quantum ML-DSA-65 |
| **30 s** | how long a ticket's QR stays good. It is signed by the guest's phone, so a screenshot stops working |

1. Open any event marked **Pay at the door** (or make one with **Sell tickets**), get a ticket, and press **Pay with the test wallet**.
2. On the ticket, look at the three live balances. The money is **locked**, and the organizer's balance hasn't moved. The link under them shows the payment channel on the CKB explorer.
3. Press **Can't go? Hand it back** and watch it return. Or make your own event with **Sell tickets**, add a gate link, and scan the ticket with a second phone. No second phone? **Testing without a camera** on the ticket gives you the code to paste.
4. **Where the money is** (in the footer) shows, for every public event, what is locked, paid and returned.

### Verify it yourself in 30 seconds

No account and no key. Any shell with `curl`:

```bash
L=https://kofa-tickets.vercel.app
curl -s $L/api/health      # is the organizer's payment node up?
curl -s $L/api/record      # per public event: sold, let in, locked, paid, returned (and the totals)
```

What the first printed on 18 December 2026, and the totals part of the second:

```text
{"ok":true,"organizerNode":true,"demoWallet":true}
{"sold":1,"letIn":0,"locked":500000000,"pending":0,"paid":0,"returned":0,"lost":0,"refundsOwed":0}
```

Money is in shannons (100,000,000 = 1 CKB), so `locked` above is 5 CKB held for one guest, and `paid` is 0 because nobody has been scanned in yet.

To check the receipts without trusting our web page, on a clone of this repo:

```bash
pnpm install
pnpm verify:receipts
```

```text
OK: 38 receipts, each signed twice by Kofa (ed25519 da18943b7c37d367…, post-quantum ML-DSA-65 b7094adffc11491c…), none missing or changed.
```

It reads only the public list, checks every signature and that each receipt names the one before it, and prints the latest digest. Keep that digest and pass it next time to catch a site that rewrote its own history. [`/proof`](https://kofa-tickets.vercel.app/proof) does the same check in your browser.

## Contents

- [The proof](#the-proof)
- [How it works](#how-it-works)
- [What's real, what's simulated](#whats-real-whats-simulated)
- [Fiber features in use](#fiber-features-in-use)
- [Run it](#run-it)
- [How we know it holds](#how-we-know-it-holds)
- [Tested, not claimed](#tested-not-claimed)
- [Decisions worth knowing](#decisions-worth-knowing)
- [Pages](#pages)
- [Limits](#limits)
- [Credits](#credits)

## The proof

> Does the organizer really get nothing until the scan, and does the money really come back?

Output of `pnpm live:e2e` against two Fiber v0.10.1 testnet nodes, 17 December 2026, in CKB:

```text
start                              guest 672.97999  locked 10  organizer 516
paid, ticket after 712ms           guest 667.97999  locked 15  organizer 516
scan 1: {"result":"ok","message":"Let them in","payment":"collecting"}
scan 2: {"result":"used","message":"This ticket was already used.","usedAt":1797536483949}
after the scan                     guest 667.97999  locked 10  organizer 521
second event, paid                 guest 662.97999  locked 15  organizer 521
cancelled, locks returned: 1
after cancelling                   guest 667.97999  locked 10  organizer 521
third event, paid                  guest 662.97999  locked 15  organizer 521
ticket handed back                 guest 667.97999  locked 10  organizer 521
pay-now ticket bought              guest 662.97999  locked 10  organizer 526
PASS end to end on Fiber testnet
```

- **Bought:** 5 CKB leaves the guest and shows as locked. The organizer still has 516.
- **Scanned:** the organizer goes from 516 to 521. The same QR a second time gets nobody in.
- **Cancelled, then handed back:** both times the guest returns to 667.98, the full amount.
- The other 10 CKB locked throughout are two 12-day locks we left running on purpose.

And if everyone disappears? We left a lock alone with nobody collecting or cancelling. After 4 hours 3 minutes Fiber dropped it and the guest's payment ended as `Failed`: money back, no help from us.

## How it works

The ticket and the payment are the same thing. The QR carries the key that opens the payment.

```mermaid
sequenceDiagram
    participant G as Guest's phone
    participant K as Kofa server
    participant N as Organizer's Fiber node
    G->>G: makes a secret
    G->>K: hash of the secret only
    K->>N: make a hold invoice for that hash
    N->>K: invoice
    K->>G: invoice
    G->>N: pays over Fiber (locked, can't be collected)
    K->>N: is it locked?
    K->>G: ticket
    Note over G,N: at the gate
    G->>K: signed QR with the secret, via the scanner
    K->>N: settle with the secret
    N->>N: organizer is paid
```

This is **pay at the door**, the main mode.

| What happens | Where the money goes |
|---|---|
| Guest is scanned in | Organizer, at that moment |
| Organizer cancels | Guest, usually within seconds |
| Guest hands the ticket back | Guest, right away. The seat goes back on sale |
| Guest never comes | Guest, 2 hours after the event |
| Kofa or the organizer disappears | Guest, when the lock runs out (14 days at most) |

More built on the same lock:

- **A Fiber wallet in the guest's browser.** A real Fiber node runs on the guest's own phone, tablet or laptop (Fiber's WebAssembly build). It opens one channel to Kofa's always-on hub, funded from the guest's own test CKB. At the gate the hub and the organizer settle the lock between themselves, so the guest's device can be off; it catches up next time. The guest can close the channel any time and get everything back at their own address, and back up the wallet with a passphrase.
- **Get paid.** Organizers withdraw collected money to their own Fiber wallet from the dashboard.
- **Stablecoin prices (built, switched off).** Events can be priced in RUSD, a US-dollar stablecoin on Fiber. It's off until testnet RUSD is easy to get; one line in `shared/asset.ts` turns it on.
- **Pass it on.** A guest who can't go sends their ticket to someone they choose. It moves to the new phone, and the old QR stops working.
- **Fair draws.** For events more people want than can fit: everyone locks the price, seats are picked at random, the rest get their money back at once. Anyone can check the draw from the event page.
- **Offline gate.** If the venue's signal drops, the scanner checks tickets on the phone and sends the check-ins later.
- **Alerts.** The server posts to a Discord or Slack channel when money is stuck or the payment node is down.
- **Deposit now, the rest at the door.** The organizer can take part of the price when the ticket is bought. Each order is two locks: the deposit is collected at once, the rest waits for the gate. No ticket until both are locked, and if only one arrives in time, both come back.
- **Invite codes.** An invite-only event gives out one-use codes, so each invited person can buy one ticket. Codes are stored only as fingerprints.
- **AI agents can buy.** `POST /api/events/<slug>/buy` answers like x402: 402 with a Fiber hold invoice, then the ticket once it's locked. The agent's instructions are at [`/skill.md`](https://kofa-tickets.vercel.app/skill.md) and [`/.well-known/agent.json`](https://kofa-tickets.vercel.app/.well-known/agent.json); `pnpm live:agent <slug>` is a working agent.
- **Signed receipts anyone can check.** Fiber payments are private, so there's no public transaction to point to. Instead, every time ticket money moves, Kofa signs a receipt that names the one before it, with two signatures: ed25519 and the post-quantum ML-DSA-65 (NIST FIPS 204), so a forger has to break both. [`/proof`](https://kofa-tickets.vercel.app/proof) checks them all in your browser, and `pnpm verify:receipts` checks them without trusting the page.
- **The organizer's own node.** An organizer can have ticket money go straight to a Fiber node they run, so Kofa never holds it. Kofa gets a limited token (`pnpm token:own-node`) and refuses one that could send money.
- **Earnings in your own money.** The dashboard shows an estimate in naira, shillings, cedis, rand, euros, pounds, rupees or dollars at the mainnet CKB price, clearly marked as an estimate.

Organizers who need money up front can choose **Pay now**. There the server makes the secret and collects as soon as the ticket is saved, so refunds are up to the organizer. The event page always says which one it is.

### Who talks to whom

```mermaid
flowchart TD
  subgraph phones["Phones and browsers"]
    G["Guest<br/>ticket secret and Fiber wallet (WebAssembly)"]
    S["Gate staff<br/>scanner, opened from a gate link"]
    O["Organizer<br/>dashboard, opened from a private link"]
  end
  subgraph kofa["Kofa: Vercel site, Railway server"]
    API["API<br/>orders, tickets, gate, receipts (Hono, SQLite)"]
    W["Watcher<br/>rechecks every unclear order until the node answers"]
  end
  subgraph fiber["Fiber testnet"]
    ON["Organizer's Fiber node<br/>hold invoices: make, settle, cancel"]
    HUB["Hub node<br/>the guests' browser wallets open a channel to it"]
  end
  PUB["/proof<br/>anyone checks the signed receipts"]
  G -- "hash of the secret only" --> API
  G -- "pays over Fiber" --> HUB
  HUB --> ON
  S -- "signed QR, changes every 30 seconds" --> API
  O -- "private link" --> API
  API -- "new, settle or cancel invoice" --> ON
  W --> ON
  API -- "signed, chained receipts" --> PUB
```

The server never holds the guest's secret before the gate, and the only thing that decides whether a ticket exists is the organizer's node.

**Why Fiber?** This needs a payment that can be locked for days, opened by one secret, cost almost nothing, and confirm while a queue waits. Fiber's hold invoices do that. Ordinary transfers can't be locked, and card refunds need someone to approve them.

## What's real, what's simulated

- **Real:** every payment, lock, return and balance. They happen on Fiber testnet nodes.
- **Shared:** every event on one Kofa site is paid into one organizer node. Organizers who run their own copy are paid directly.
- **Real, on the guest's device:** the browser wallet. Tested on 18 December: it opened its own 500 CKB channel to the hub, bought a pay-at-the-door ticket through the site, the gate collected it while the wallet was closed, and closing the channel returned the rest to the wallet's own address on chain.
- **Real, tested on chain:** filling the browser wallet from another CKB wallet (the `/fund` page). A 500 CKB transfer was committed on testnet on 18 December; the JoyID approval step itself was not run by us.
- **Built, switched off:** RUSD (a US-dollar stablecoin). The server, the payment checks and the wallet's coin choice are written and tested, but we couldn't get test RUSD to try a payment for real, so the site offers CKB only. One line in `shared/asset.ts` (`OFFERED`) switches it on.
- **Simulated, for a quick look:** the test wallet, a Fiber node we run that pays for you. Any other Fiber wallet that can pay a testnet invoice should also work.
- **Testnet coins only.** They have no value.

## Fiber features in use

Each of these does real work. None is decorative.

| Fiber feature | What Kofa uses it for | Code |
|---|---|---|
| **Hold invoices** (`new_invoice` with a payment hash) | The guest's phone makes the secret and sends only its hash. The node can't collect until it is given the secret, so the payment waits locked | [`server/fiber.ts`](server/fiber.ts) |
| **`settle_invoice`** | The scan at the gate hands the node the secret, and the organizer is paid at that moment | [`server/fiber.ts`](server/fiber.ts) |
| **`cancel_invoice`** | A cancelled event or a handed-back ticket releases the lock back to the guest | [`server/fiber.ts`](server/fiber.ts) |
| **`get_invoice` and `get_payment`** | Only the organizer's node can say the money is locked, so a ticket exists only once it says so. An unclear answer is "unknown", never "failed" | [`server/fiber.ts`](server/fiber.ts) |
| **Channels** (`open_channel`, `shutdown_channel`) | A guest's browser wallet opens one channel to the hub and can close it to get everything back on chain | [`web/src/fibernode.ts`](web/src/fibernode.ts) |
| **Fiber in the browser (WebAssembly)** | A real Fiber node runs on the guest's own device, so no app or extension is needed | [`web/src/fibernode.ts`](web/src/fibernode.ts) |
| **`send_payment`** | Organizer withdrawals: Kofa pays the invoice the organizer pasted from their own Fiber wallet. A browser wallet also pays with it | [`server/fiber.ts`](server/fiber.ts) · [`web/src/fibernode.ts`](web/src/fibernode.ts) |


Needs Node 24.2 or later and pnpm (`corepack enable` installs the right version). The tests need no keys, coins or blockchain.

```bash
pnpm install
pnpm lint && pnpm typecheck && pnpm test && pnpm build
pnpm test:guards   # removes each safety check and confirms a test notices (slow)
```

The tests use a fake Fiber node that can go offline or lose answers. To run the real thing on Windows:

1. Unpack the [Fiber v0.10.1](https://github.com/nervosnetwork/fiber/releases/tag/v0.10.1) Windows release into `fiber/bin`, so `fiber/bin/fnn.exe` and `fiber/bin/config` exist. On another system, set `FIBER_BIN` to your `fnn` ([settings](docs/HOSTING.md#settings)).
2. Run `pnpm live:tokens`, then `pnpm live:node:organizer` and `pnpm live:node:guest` in two terminals.
3. Send test CKB from [the faucet](https://faucet.nervos.org) to the addresses `pnpm live:addresses` prints: at least 599 to the guest and 200 to the organizer. Then run `pnpm live:channel` and leave it until it says `channel_ready`, a few minutes.
4. `pnpm build`, `pnpm server`, and open http://127.0.0.1:8787. Without a running node, the server waits and logs `token_check` every 5 seconds rather than start with no way to take payments. To just try it, use the [live site](https://kofa-tickets.vercel.app). `pnpm live:e2e` repeats the proof above, ending with a real withdrawal. `pnpm live:payout` measures how payouts behave (testnet, local nodes only).

Putting it online, and every setting: [hosting](docs/HOSTING.md).

## How we know it holds

| Check | What it shows |
|---|---|
| `test/core.test.ts` | Seats, locks, the gate, returns, crashes and lost answers, including 40 random nights with a failing node |
| `test/wallet.test.ts`, `test/qr.test.ts` | The ticket key is saved before any order; the scanner reads blurry, dark and tilted codes |
| `test/node.test.ts`, `test/channel.test.ts`, `test/rpc.test.ts`, `test/site.test.ts` | Unclear answers are never taken as failure; the channel is never opened twice; page security |
| `test/hub.test.ts`, `test/walletpay.test.ts`, `test/walletkeys.test.ts` | The hub passes only WebSockets, within limits per visitor; the browser wallet calls a payment failed only when Fiber says so, never closes with money locked, and its backup can't be opened without the passphrase |
| `test/deposit.test.ts`, `test/invite.test.ts`, `test/agent.test.ts` | Two locks or none; one ticket per code; agents get no ticket before the money is locked |
| `test/receipt.test.ts`, `test/ownnode.test.ts`, `test/price.test.ts` | Receipts catch any change, gap or reorder; a stranger's node address can't reach Kofa's network and a token that can send is refused; no made-up rates |
| `pnpm test:guards` | Every safety check in `scripts/mutate.mjs`, each removed in turn. Every time, a test fails (`--only=deposit` runs some) |

### Tested, not claimed

Each claim and a test that fails if it stops being true. `pnpm test:guards` goes further: it removes each safety check in turn and confirms a test notices.

| Claim | Test that fails if it stops being true |
|---|---|
| The guest is let in once and the organizer is paid at that moment | `lets the guest in once and pays the organizer at that moment` ([core.test.ts](test/core.test.ts)) |
| Two scans at the same instant let one person in | `two scans at the same instant: one gets in` ([core.test.ts](test/core.test.ts)) |
| The last seat never goes to two people | `never gives the last seat to two people` ([core.test.ts](test/core.test.ts)) |
| A lost answer never makes a second invoice | `lost answer while making the invoice: finds it again, makes only one` ([core.test.ts](test/core.test.ts)) |
| A lost answer never pays the organizer twice | `lost answer while collecting: ends up paid, exactly once` ([core.test.ts](test/core.test.ts)) |
| A crash right after the scan loses nothing | `server crash right after the scan: a fresh server collects from the saved record` ([core.test.ts](test/core.test.ts)) |
| An unclear answer is never taken as a failure | `tells a refusal from an unclear answer` ([node.test.ts](test/node.test.ts)) |
| The payment secret never leaves the guest's phone before the gate | `never the payment secret, the signing key, a private link or a gate code` ([core.test.ts](test/core.test.ts)) |
| A gate link can only check people in | `a gate key can't open the dashboard or cancel the event, and no key opens nothing` ([core.test.ts](test/core.test.ts)) |
| The ticket key is saved before any order | `saves the seed before any order exists, and survives a closed tab` ([wallet.test.ts](test/wallet.test.ts)) |
| A deposit ticket is two locks or none | `only one of the two paid in time: both are cancelled and the guest gets everything back` ([deposit.test.ts](test/deposit.test.ts)) |
| One invite code buys one ticket, even when two people race | `two people racing on one code: only one gets it` ([invite.test.ts](test/invite.test.ts)) |
| A token that could send money from an organizer's node is refused | `refuses a token that could send money from the organizer's node` ([ownnode.test.ts](test/ownnode.test.ts)) |
| A changed, removed or reordered receipt is caught | `a changed amount, a removed receipt, a swapped order or another key are all caught` ([receipt.test.ts](test/receipt.test.ts)) |

## Decisions worth knowing

- **Only the organizer's node decides.** No ticket exists until it says the money is locked. The guest's screen is never believed.
- **A timeout means "unknown", not "failed".** Orders are saved before the node is called and checked every second until there is a clear answer.
- **The server's everyday key can't spend.** It can make, collect and cancel invoices, and nothing else; the server tests this at start and won't run with a stronger one.
- **Payouts have their own key and their own rules.** An organizer withdraws by pasting an invoice from their Fiber wallet. Each event can send only money already collected for it. Each invoice is paid once, saved before the node is asked, and a lost answer is checked, never resent blind.
- **The QR changes every 30 seconds and is signed by the phone**, so screenshots stop working.
- **Gate links only let people in.** Staff can't see sales or cancel anything.

| Path | Role |
|---|---|
| `shared/ticket.ts` | Ticket keys, gate codes, hand-back codes |
| `server/core.ts` | Seats, orders, tickets, gate, returns |
| `server/fiber.ts`, `server/demo.ts` | All calls to a Fiber node; the test wallet |
| `server/api.ts`, `server/site.ts` | Web API; serves the pages |
| `server/hub.ts` | Passes browsers' Fiber connections to the hub; the route to the organizer |
| `shared/walletkeys.ts`, `shared/walletpay.ts` | Browser wallet keys and sealed backup; its payment decisions, per coin |
| `shared/fund.ts` | The rules for funding the wallet from JoyID |
| `shared/receipt.ts`, `web/src/proof.tsx`, `scripts/verify-receipts.ts` | Signed, chained receipts; the page and the script that check them |
| `server/ownnode.ts`, `scripts/own-node-token.mjs` | Calling an organizer's own node safely; making its limited token |
| `server/price.ts`, `shared/money.ts`, `web/src/money.tsx` | The local-money estimate |
| `scripts/agent-buy.ts`, `web/public/skill.md` | An agent that buys a ticket; instructions for agents |
| `web/src/` | The pages. `wallet.ts` keeps tickets on the phone; `fibernode.ts` and `walletpage.tsx` run the Fiber wallet in the browser; `fundpage.tsx` and `fundtx.ts` fill it from a JoyID wallet |
| `scripts/` | Running, testing and hosting the nodes |

## Pages

| Page | What it shows |
|---|---|
| [`/`](https://kofa-tickets.vercel.app) | Events with pictures, live totals, how it works in short |
| [`/e/<event>`](https://kofa-tickets.vercel.app) | One event: price, seats left, how the payment is held, Get a ticket |
| [`/pay/<order>`](https://kofa-tickets.vercel.app) and `/t/<ticket>` | Paying, then the ticket with its changing QR and the three balances |
| [`/tickets`](https://kofa-tickets.vercel.app/tickets) | Tickets saved in this browser |
| [`/wallet`](https://kofa-tickets.vercel.app/wallet) and [`/fund`](https://kofa-tickets.vercel.app/fund) | The browser wallet, and filling it from a JoyID wallet or the faucet |
| [`/new`](https://kofa-tickets.vercel.app/new) | Make an event, with a live preview of its card |
| `/manage/<event>` | The organizer's dashboard, opened only from the private link |
| `/gate` | The scanner, opened only from a gate link |
| [`/record`](https://kofa-tickets.vercel.app/record) | For every public event: sold, let in, locked, paid, returned |
| [`/proof`](https://kofa-tickets.vercel.app/proof) | Signed receipts, checked in your browser |
| [`/how`](https://kofa-tickets.vercel.app/how) · [`/pricing`](https://kofa-tickets.vercel.app/pricing) · [`/organizers`](https://kofa-tickets.vercel.app/organizers) · [`/trust`](https://kofa-tickets.vercel.app/trust) · [`/terms`](https://kofa-tickets.vercel.app/terms) | How it works in detail, pricing, for organizers, trust and safety, terms and privacy |
| [`/skill.md`](https://kofa-tickets.vercel.app/skill.md) · [`/.well-known/agent.json`](https://kofa-tickets.vercel.app/.well-known/agent.json) | Instructions for AI agents that buy tickets |

## Limits

- **Guests pay from a Fiber wallet in their browser** or their own Fiber wallet. The browser wallet is filled from a JoyID wallet or from the faucet. It pays in CKB. RUSD code is in place but switched off (see below).
- **Pay at the door works up to 12 days ahead**, because a Fiber lock lasts 14 days at most.
- **No-shows cost the organizer the sale.** That is the trade for guests trusting them.
- **One organizer node per server.** Organizers withdraw to their own Fiber wallet from the dashboard, but until then the money sits in the node of the site that sold the ticket. To hold it themselves from the start, organizers run their own copy.
- **Not tested yet** on many real phone cameras, or with locks held for a full 12 days (two are running).

More: [limitations](docs/LIMITATIONS.md) · [threat model](docs/THREAT_MODEL.md) · [what we measured about Fiber](docs/API_NOTES.md)

## Credits

Built with [Fiber](https://github.com/nervosnetwork/fiber), [Hono](https://hono.dev), [React](https://react.dev), [Vite](https://vite.dev), [Zod](https://zod.dev), the [noble](https://paulmillr.com/noble/) cryptography libraries, [Biscuit](https://www.biscuitsec.org), [jsQR](https://github.com/cozmo/jsQR), [qrcode](https://github.com/soldair/node-qrcode) and the [Archivo](https://fonts.google.com/specimen/Archivo) typeface. An AI coding agent (Claude Code) wrote much of the code and documentation.

Event pictures in `web/public/img` are free-licence photos from [Unsplash](https://unsplash.com/license).
