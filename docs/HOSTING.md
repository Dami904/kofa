# Hosting and settings

## Hosting

The live copy has two parts:

- **The website is on Vercel**, which builds the pages on every push to `main`. [vercel.json](../vercel.json) sends `/api` on to the backend.
- **The backend is on Railway:** one container with the server and both testnet nodes. [Dockerfile](../Dockerfile) builds it and `scripts/start.mjs` starts it. It also serves the pages, so it works without Vercel.

### Backend

1. It needs one disk mounted at `/data` and exactly one copy running. Node keys, passwords, channel state and the database are all there; they are made on the first start.
2. Two copies of a Fiber node with the same keys can lose channel funds. Don't scale it, and don't restore an old copy of the disk.
3. After the first start the log says `fund_these_testnet_wallets` with two addresses. Send test CKB to both from [the faucet](https://faucet.nervos.org) (at least 599 to the guest and 200 to the organizer); the channel then opens by itself.

First deploy on Railway: make a project with an empty service, attach a volume at `/data`, set `PORT=8787` and `PROXY_KEY`, generate a domain for port 8787, then `railway up`. The server refuses to start on Railway without the volume.

New Railway services ignore `railway.json`, so set these on the service: Dockerfile build, health check `/api/health` with 300 seconds, 60 seconds to shut down, no overlap between deploys, always restart, one copy, never sleep.

Backend deploys are manual (`railway up`). The repository is not connected to Railway, so a push updates only the website. When a change touches both, deploy the backend first.

### Website

1. Put the backend's address in `vercel.json` (three times: the `/api` route, the link-preview route and the `/wallet` policy). The `/fund` route has its own policy: it allows the public CKB test nodes and JoyID's aggregator, and must stay without isolation headers, or JoyID's popup can't answer.
2. Set `PROXY_KEY` on Vercel to the same long random value as on Railway. With it, the backend trusts the visitor address Vercel passes on. Without it, limits on tries count all visitors as one.
3. Vercel can't pass WebSockets on, so on the Vercel site the browser wallet connects to the backend's own address (`wss://…railway.app`). `vercel.json`'s `/wallet` route allows that address; keep it the same as the backend's.
4. Link previews in chat apps need the event's name in the page, so `vercel.json` sends known preview bots to the backend.

## Taking an event off the public pages

Anyone can create an event. To remove a bad one from the home page and the public record for good, run this where the database is (on Railway, open a shell in the service with `railway ssh`), with the part of its address after `/e/`:

```bash
pnpm deploy:hide rooftop-jazz-8ebe67
```

Tickets already sold still work. The organizer can't undo it.

## Settings

Set as environment variables. Only `ORGANIZER_TOKEN` (and `GUEST_TOKEN`, with the test wallet on) is required, and you never type it: `pnpm live:tokens` writes the tokens to `.env`, and the hosted copy makes its own at start. `PAYOUT_TOKEN` turns on organizer withdrawals.

| Name | Default | Meaning |
|---|---|---|
| `ORGANIZER_RPC`, `ORGANIZER_TOKEN` | `http://127.0.0.1:8227`, none | Organizer's Fiber node and its access token |
| `GUEST_RPC`, `GUEST_TOKEN` | `http://127.0.0.1:8237`, none | Demo wallet's node and token |
| `ALERT_WEBHOOK_URL` | none: problems only in the log | A Discord or Slack incoming-webhook address. The server posts there when the payment node is down for 2 minutes, or money is stuck or lost. Treat it as a secret |
| `CKB_RPC` | `https://testnet.ckbapp.dev/` | A CKB node to read the newest block from, for fair draws |
| `PAYOUT_TOKEN` | none: withdrawals off | Token that lets the organizer's node send payouts, and nothing else |
| `HUB` | on (with the test wallet) | `off` stops browser wallets connecting to the hub |
| `HUB_P2P` | `127.0.0.1:8238` | The hub node's Fiber port, where browser connections are passed |
| `PUBLIC_HOST` | `RAILWAY_PUBLIC_DOMAIN` | Public name browsers dial for the hub (`wss://<name>`). If it changes, change the `wss://` address in `vercel.json`'s `/wallet` route too |
| `SITE_NAME` | `Kofa` | Name shown at the start of alert messages |
| `ORGANIZER_P2P` | `/ip4/127.0.0.1/tcp/8228` | Where the demo wallet connects to the organizer |
| `DEMO_WALLET` | on | `off` removes the demo wallet |
| `OWN_NODE_KEY` | none: own nodes off | 64 hex characters (`node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`). Seals the tokens organizers give for their own nodes. Keep it outside the database, and never change it while events use own nodes |
| `OWN_NODE_LOCAL` | off | `1` lets an organizer's node be on this computer or network. Local testing only |
| `DB_FILE` | `data/kofa.db` | Database file |
| `HOST`, `PORT` | `127.0.0.1`, `8787` | Where the server listens |
| `TRUST_PROXY` | off | `1` when behind a proxy that sets `x-real-ip` itself |
| `PROXY_KEY` | none | Shared with the website's host, so limits on tries count each visitor |
| `WEB_DIR` | `dist` | Built web pages (`pnpm build`) |
| `FIBER_HOME`, `FIBER_BIN` | `fiber/`, `fiber/bin/fnn.exe` | Where node folders live and which node program to run |
| `LOG` | on | `off` silences logs |
| `BASE` | `http://127.0.0.1:8787/api` | Site that `pnpm live:e2e` runs against |

The container changes these: `FIBER_HOME=/data/fiber`, `FIBER_BIN=/opt/fnn/fnn`, `DB_FILE=/data/kofa.db`, `HOST=0.0.0.0`, `TRUST_PROXY=1`.

The server refuses to start if its token could send money out of the organizer's node.
