# Buying a Kofa ticket as an agent

Kofa sells event tickets paid over Fiber Network, on the CKB **test network** (test coins, no value).
You need your own Fiber node with a channel that can pay testnet invoices.

## 1. Find an event

- `GET /api/events` lists public events. `GET /api/events/{slug}` gives one: price (`priceCkb`), seats `left`, `mode` (`door` or `now`), `inviteOnly`.

## 2. Make a ticket key

Make 32 random bytes: the **seed**. Keep it secret; it is the ticket. From it (HKDF-SHA256, no salt):

- `secret` = HKDF(seed, info `kofa:v1:payment-secret`, 32 bytes); `hash` = `0x` + hex(SHA-256(secret))
- `signKey` = HKDF(seed, info `kofa:v1:signing-key`, 32 bytes); `pubkey` = hex(Ed25519 public key of signKey)

Kofa's own code for this is `ticketKeys` in `shared/ticket.ts` (open source). Kofa only ever sees `hash` and `pubkey`.

## 3. Ask to buy

```
POST /api/events/{slug}/buy
{"pubkey": "<64 hex>", "hash": "0x<64 hex>", "device": "<your agent id, 16-80 chars>", "invite": "KOFA-XXXX-XXXX (invite-only events)"}
```

| Answer | Meaning |
|---|---|
| **402** | Pay `accepts[0].extra.invoice` with your Fiber node (`send_payment`). If `extra.deposit` is there, pay `extra.deposit.invoice` too: an event with a deposit needs **both**, and if only one arrives in time both are returned. `maxAmountRequired` is the total. Also in the `payment-required` header, base64 JSON. Pay within `maxTimeoutSeconds`. |
| **200** | `{order, ticket: {id, url, status}}`: the ticket exists. |
| 202 | Still setting up with the organizer's node: call again in `retryAfterSeconds`. |
| 403 | Invite code missing or wrong. |
| 409 | Sold out, your limit reached, or a code already used. |
| 410 | The order ran out unpaid. Start again with a **new** seed. |

The same call is safe to repeat: the same `pubkey` always means the same order, never a second seat.

## 4. After paying

Call the same `POST` again until it answers 200. With pay at the door your payment is **locked, not spent**:
the organizer gets it only when the ticket is scanned at the gate, and it returns to your node if the event is
cancelled or the ticket is handed back.

## 5. Hand the ticket to your person

Give them `https://<this site>{ticket.url}#<seed as base64url>`. Opening it on their phone moves the ticket
there. Anyone with that link can use the ticket, so send it privately.

## Rules

- One order per ticket key. Each device (your `device`) has the event's per-person limit.
- Test network only. Don't send real funds.
