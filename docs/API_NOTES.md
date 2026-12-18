# Fiber node notes (fnn v0.10.1, testnet)

Seen on our own two nodes on 17 December 2026 unless marked "source" (read in Fiber's code, not run).

| Question | Answer |
|---|---|
| Does `send_payment` mean paid? | No. It only starts the payment. We ask the organizer's node with `get_invoice`. |
| Does `settle_invoice` mean collected? | Not yet. Keep checking `get_invoice` until `Paid`. |
| Settle twice? | Once `Paid`, refused: "Invoice is already paid". Two at once are both answered "ok", and the status reads `Received` for up to about a second before `Paid`. |
| `send_payment` twice for one invoice? | Refused: "Payment session already exists", both while locked and after it is paid. Only one amount was locked. |
| Unpaid invoice past its time? | Becomes `Expired`. Paying it is refused. Cancelling it works and makes it `Cancelled`. |
| Cancel or settle an unknown hash? | Refused: "invoice not found" / "Invoice not found". |
| Settle with a wrong secret? | Refused: "Hash mismatch". |
| Same payment hash twice? | Refused: "invoice already exists". This makes the hash a safe key for retries. |
| Cancel after the money is locked? | Works while the node doesn't have the secret. Cancelling twice is refused. |
| Invoice time passes while locked? | Stays `Received` and can still be collected (checked 30 seconds past expiry). |
| Both nodes killed while locked? | Locks survive. The nodes didn't reconnect by themselves within 20 seconds. |
| Channel balances | `local_balance` and `remote_balance` still include locked money. Subtract `offered_tlc_balance` / `received_tlc_balance`. |
| Longest lock | 14 days for the whole route (source). |
| Does a lock end when we ask? | **No, later.** The payer's node adds a random 4 hours or more, up to the 14-day limit, for privacy (source). Asking for 2h46 gave a lock ending in 10.6 days; asking for 12 days gave 13.3 and 13.5. The server only writes money off after 14 days. |
| Payments through public nodes | Lock, collect and cancel all work across two public nodes. Locked in 2.2 s, fee 0.010005 CKB on 5 CKB, paid by the guest. Cancelling returned everything, fee included. |
| Longest lock through public nodes | Routes were found for 12 to 13.5 days (practice runs, no money moved). |
| Opening a channel to a public node | Our first two requests got no answer; a second try, with the nodes swapped, worked. New channels needed about 20 seconds more before a route was found. |
| Access tokens | Without a token every call is refused. Our limited token can make, read, collect and cancel invoices and read channels. It was refused for payments, channel changes, backups and peers (`pnpm live:tokens:check`). |
| Nobody collects or cancels? | **The money goes back by itself.** A lock left alone for 4h03 was dropped 2h41 before it expired, and the guest's payment became `Failed` (`pnpm live:timeout`). |
| Does the organizer's node say so? | **No, and this is a trap.** The invoice still says `Received`, and `settle_invoice` even answers "ok", but no money arrives and it never becomes `Paid`. So we count money as collected only on `Paid`, return unused locks 2 hours after the event instead of waiting, and stop trying 14 days after payment. |

## Paying out (withdrawals)

Measured on our two local nodes, 18 December (`pnpm live:payout`), with the guest's node playing the organizer's own wallet:

| Question | Answer |
|---|---|
| Does `send_payment` mean paid? | No. It answers `Created` at once; `get_payment` said `Success` 370 ms later. |
| Paying the same invoice twice? | Refused: "Payment session already exists", while in flight and after success. So the payment hash is a safe key for retries. |
| Asking about a payment that was never sent? | Refused: "Payment session not found". Before that answer, a retry is safe for the same reason. |
| Paying an invoice of our own node? | Refused: "allow_self_payment is not enabled". |
| More than the node can send? | Refused before anything moves: "Insufficient balance: max outbound liquidity …". |
| An expired invoice? | Refused: "invoice is expired". |
| Something that isn't an invoice? | `parse_invoice` refuses it ("Bech32 error"). |
| What an invoice says about itself | `parse_invoice` gives the amount, payment hash, `timestamp` (ms) and attributes: `expiry_time` (seconds), `payee_public_key`, and `udt_script` for a token. An invoice may also have no amount. |
| Which rights does paying need? | `write("payments")` to send and `read("payments")` to check (Fiber's source: one doesn't imply the other). `parse_invoice` needs `read("invoices")`. |


The portable Linux build in `node:24-slim` stopped at start with `Cannot resolve cell dep for type id` because the image has no root certificates, so it could not read the chain over https. Installing `ca-certificates` fixed it.

## Opening a channel

From the v0.10.1 source, **not yet checked by a real funded opening on the hosted copy**: `list_channels` with `only_pending` also lists openings the normal list hides. A failed one shows as `Closed` with `failure_detail` and its `created_at`, and stays listed. `scripts/channel-step.ts` relies on this.

## How unclear answers are handled

A timeout is not treated as a failure. Each order is saved before the node is called, and the watcher compares every
unfinished order with the node once a second until the node gives a definite answer.

## Not checked yet

Locks actually held for days (`pnpm live:days`): two 12-day test locks have been running since 17 December.

## A Fiber node in the guest's browser (fiber-js 0.10.1), measured 18 December 2026

Tested with `@nervosnetwork/fiber-js@0.10.1` in Chromium, against our own v0.10.1 node acting as the hub.

| What | Measured |
|---|---|
| Download | The engine chunk (`dist/assets/dist-*.js`) is 16.6 MB, 7.4 MB gzipped (the Fiber engine as WebAssembly). Cached after the first load. |
| Page needs | Cross-origin isolation (`Cross-Origin-Opener-Policy: same-origin`, `Cross-Origin-Embedder-Policy: require-corp`): it uses `SharedArrayBuffer`. Config values must be YAML strings (`"false"`, not `false`). |
| Start | 6 to 8.5 s on a laptop. Identity and channels live in IndexedDB and survive a reload (same node id after reload). |
| Reaching our node | Over WebSocket on the node's normal p2p port (`/ip4/…/tcp/8238/ws/p2p/<peer id>`); no extra setting needed (`reuse_port_for_websocket` defaults to on). |
| Being given a channel with no CKB of its own | Doesn't work: the browser node never accepts (`NegotiatingFunding` forever on the opener's side; `abandon_channel` clears it). Each side needs its own on-chain reserve. |
| Opening a channel itself | Works with on-chain CKB at its own key: 300 CKB funding gave about 200 CKB to spend (the rest is the reserve). Ready after on-chain confirmation, about a minute. |
| Paying a normal invoice through the hub | `Success` in 1.1 s, fee 0.005 CKB. |
| Paying a Kofa hold invoice | Stays `Inflight` (locked); Kofa issued the ticket. |
| Gate scan while the browser node is closed | The organizer was paid (`paid`) with the guest's node offline: the lock is settled between the hub and the organizer. |
| Reopening later | The browser node caught up by itself: balance went down by exactly the two payments plus fees, nothing left locked. |

### Paying from the browser node to the organizer, measured 18 December

- A wallet that just started knew 669 public channels but none of the hub's: our nodes don't announce themselves, so `send_payment` with the invoice failed with `PathFind error: no path found`.
- `send_payment` with `hop_hints` *and* an invoice is refused: `invoice does not support hop hints`.
- What works: `build_router` with both hops named by channel outpoint (`[{hub, wallet↔hub outpoint}, {organizer, hub↔organizer outpoint}]`), then `send_payment_with_router` with the invoice. It doesn't need the channels on the map. The server gives the hub↔organizer outpoint in `/api/hub`.
- Full run through the site: 500 CKB channel → 400 CKB to spend; a 7 CKB pay-at-the-door ticket locked and issued; gate scan with the wallet closed → organizer paid; spendable afterwards 392.993 (fee 0.007).
- `shutdown_channel` with the wallet's own secp256k1 lock as `close_script`: the hub agreed at once; 492.99 CKB (balance plus reserve) reached the wallet's address within about a minute.

### On the live site, measured 18 December

- `build_router` needs both channels on the wallet's own network map ("Network Graph error: PathFind error: no path found" otherwise). The hub→organizer channels are public and on the testnet map, but a wallet a few minutes old hadn't received them from the hub yet. About 20 minutes after starting, the same payment worked.
- So the wallet now retries `build_router` (it moves no money) for up to 30 seconds on that error, then sends once.
- Live run: faucet 10,000 CKB → 500 CKB channel (400 to spend) → 6 CKB pay-at-the-door ticket locked and issued → gate scan with the wallet page closed → organizer paid → wallet reopened: 393.994 to spend, nothing locked (fee 0.006).
