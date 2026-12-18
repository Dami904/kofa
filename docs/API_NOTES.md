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
- Measured with a fresh node in the browser, connected only to the hub: it started in 4.8 s and learned the map at about 2 channels a second. The hub→organizer channel arrived after 7 min 19 s (768 of about 1,100 channels known); the order is effectively random. The map is kept in the browser's storage, so this happens once per device.
- The engine's default bootnodes are plain TCP, which a browser can't dial, so the hub is the wallet's only source of the map.
- So the wallet page checks its map for the hub→organizer channel (`graph_channels`, every 10 s at most) and keeps the Pay button off, saying why, until it's there. As a backstop it also retries `build_router` (it moves no money) for up to 30 seconds on that error, then sends once.
- Live run: faucet 10,000 CKB → 500 CKB channel (400 to spend) → 6 CKB pay-at-the-door ticket locked and issued → gate scan with the wallet page closed → organizer paid → wallet reopened: 393.994 to spend, nothing locked (fee 0.006).

## Funding the browser wallet with CCC and JoyID (@ckb-ccc/ccc 1.3.9), checked 18 December 2026

- **What a payment's lost answer means (the browser wallet).** Working out the route (`build_router`) moves nothing, so an error there is a plain failure. Once the payment is handed to the node (`send_payment_with_router`), only a plain refusal (not enough balance, no route, a bad invoice) counts as failed; anything else is followed by asking the node for up to 20 seconds and then "can't tell yet", never "failed" (`afterSendError` in `shared/walletpay.ts`).
- **What a send returns.** `client.sendTransaction` returns the transaction hash once a public CKB node accepts it into its pool. That is "accepted", not "done". Our test transfer of 500 CKB was committed within 10 seconds. The page then watches the destination's balance rather than trusting the hash.
- **A failure after signing is "unknown".** Once JoyID has signed, the transaction may already be on its way even if the send call throws (a dropped connection, a timeout). The page says "We can't tell yet if it was sent… Don't send again" and keeps watching the balance. Only a failure before signing is shown as failed (`sendOutcome` in `shared/fund.ts`, with a test).
- **No double send from the page, even after a reload.** JoyID signs first; the signed transaction's hash is then saved on the device (`localStorage`), and only then sent (`runFund` in `shared/fund.ts`, with tests). While a saved send exists, Send stays off and the page asks the chain about that hash every few seconds (`get_transaction`): "committed" shows it as sent; "pending" or "proposed" keeps waiting; only "rejected", or no trace of it for 10 minutes, frees the button (`pendingState`). Checked on 18 December: a saved record for our committed test transfer switched to "Sent" by itself; one for a hash that never existed kept Send off.
- **JoyID needs a page that is not cross-origin isolated.** It opens a popup at `testnet.joyid.dev` and answers through `window.opener`; the `/wallet` page's isolation (needed by the Fiber engine) cuts that link. So funding is its own page, `/fund`, with its own policy that allows only the CKB test nodes and JoyID's aggregator.
- **Not run by us:** the JoyID passkey approval itself. The transfer code was tested with a test key through CCC's private-key signer, which builds and sends the same transaction.

## Paying in RUSD from the browser wallet: what we know, and what we don't

- **Each channel holds one coin.** A payment in RUSD can only cross RUSD channels, so the wallet picks its own channel in the invoice's coin, and the server gives one hub route per coin (`/api/hub` → `hints.CKB`, `hints.RUSD`). Tests cover both choices.
- **Which coin an invoice wants** is its `udt_script` attribute (RUSD's is in `shared/asset.ts`, checked on our node). An invoice naming any other token is refused before anything is sent.
- **The hub accepts RUSD channels by itself** from 10 RUSD (`udt_whitelist` → `auto_accept_amount` in the hub's config).
- **Not tried live:** opening an RUSD channel from fiber-js with `funding_udt_type_script`, and paying through the hub in RUSD. We hold no test RUSD (it comes from a faucet that needs a connected wallet). Until the hub has an RUSD channel to the organizer, the wallet doesn't offer RUSD.

## An organizer's own Fiber node, measured 18 December 2026

An organizer can have ticket money go to a Fiber node they run, instead of Kofa's. Kofa then calls *their* node's RPC
with a token they give it. What we checked against fnn 0.10.1 on testnet, with a token made by `pnpm token:own-node`:

| Question | What we saw |
|---|---|
| Can Kofa tell a token is too powerful before saving it? | Yes. `send_payment` with a made-up invoice answers `{"code":-32999,"message":"Unauthorized"}` when the token can't send, and an invoice error when it can. A made-up invoice can never pay, so the test moves nothing. Kofa refuses tokens that can send. |
| Can it tell the token can do what Kofa needs? | `get_invoice` and `cancel_invoice` on a hash that doesn't exist answer `invoice not found` when allowed and `Unauthorized` when not; `list_channels` answers when `read("channels")` is granted. |
| Can it read `node_info`? | No: the limited token is refused (`read("node")` isn't granted, on purpose). So Kofa can't ask the node which network it's on. A mainnet node refuses Kofa's `Fibt` invoices, so the order just ends unpaid. |
| What does a timeout mean? | The same as on Kofa's node: unknown. The order stays open and the watcher asks again. A node that stays offline holds guests' money only until their locks end, then Fiber returns it. |
| Who can collect? | Only someone with the guest's secret, which reaches Kofa at the gate. The organizer's node can't take the money early, and Kofa can't send from their node. |

**Server-side request safety.** The node address comes from a stranger, and Kofa's server calls it. So:
- Only `https://` addresses (plain `http://` only when `OWN_NODE_LOCAL=1`, for local testing).
- Every connection checks the address it actually resolved to, so a name can't point at Kofa's own network (`127.0.0.0/8`, `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `169.254.0.0/16`, `100.64.0.0/10`, `fc00::/7`, `fe80::/10`, `::1` and the like) even if its DNS changes later.
- No redirects, 10 second timeout, and the node's answers are only ever read as JSON-RPC results.
- Tokens are stored encrypted (AES-256-GCM) with `OWN_NODE_KEY`, which lives in the server's settings, not the database. Without it the feature is off.

## CKB prices for the local-money estimate (CoinGecko), checked 18 December 2026

Kofa shows organizers roughly what their earnings would be in their own currency. It only *shows* a number; no money moves.

| Question | What we saw |
|---|---|
| Call | `GET https://api.coingecko.com/api/v3/simple/price?ids=nervos-network&vs_currencies=usd,ngn,...&include_last_updated_at=true`, no key. Answered in under a second with numbers per currency and `last_updated_at` (seconds). |
| Limits | The free tier is rate-limited (about 30 calls a minute, and less from shared hosting). Kofa asks at most once every 10 minutes and shares the answer with everyone. |
| When it fails | A timeout (5 s), an error or an answer that isn't positive numbers: Kofa keeps showing the last good price with its time, or nothing at all. It never shows a made-up rate. |
| What it means | It's the price of **mainnet** CKB. Testnet CKB has no value, so the page says so beside every estimate. |
| Getting real cash | There is no testnet path to naira or shillings. On mainnet: withdraw to your own wallet, then sell CKB for your currency on an exchange that offers it. Kofa doesn't do that step. |

## Post-quantum receipt signatures (@noble/post-quantum 0.8, ML-DSA-65), checked 18 December 2026

Pure JavaScript, the same author and audit line as the `@noble/curves` and `@noble/hashes` Kofa already uses; no network.
A signature is 3,309 bytes and the public key 1,952 bytes, so `/api/receipts` now gives 200 receipts a page. Measured in
Node 24 on a laptop: about 13 ms to sign and 15 ms to check one receipt (both signatures). The key is made from the existing receipt secret under its own label,
so there is still one secret to keep. Receipts written before this got their ML-DSA signature when the server started.
