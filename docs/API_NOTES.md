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
