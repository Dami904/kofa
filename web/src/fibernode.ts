// A real Fiber node running in this browser (Fiber's own WebAssembly build). Loaded only on the wallet page, which is
// served cross-origin isolated because the node needs SharedArrayBuffer.
//
// How it stays safe when the device sleeps: the node opens one channel to Kofa's hub, an always-on node. A ticket
// payment is locked between this node and the hub, and the hub holds the matching lock with the organizer. At the gate
// the hub and the organizer settle it between themselves; this node catches up the next time it runs.
import { ckbAddress, lockArgs, newKeys, type WalletKeys } from "../../shared/walletkeys.ts";
import { RUSD, assetOf, type Asset, type Script } from "../../shared/asset.ts";
import { POLLS, afterSendError, channelIn, closeProblem, invoiceAsset, payOutcome, routeWithRetry, plainError, routeHops, udtAmount, type PayResult } from "../../shared/walletpay.ts";
export { plainError, type PayResult };

export interface Hub { pubkey: string; address: string; minCkb: number; minRusd?: number; hint?: HopHint | null; hints?: Partial<Record<Asset, HopHint | null>> }
/** One channel to the hub, in one coin. Amounts in whole coins. */
export interface Tab { state: string; ready: boolean; spendable: number; locked: number; id: string }
export interface HopHint { pubkey: string; channel_outpoint: string; fee_rate: string; tlc_expiry_delta: string }
export interface WalletState {
  address: string;
  /** CKB at this wallet's own address, on chain. Null when the chain couldn't be read. */
  onchain: number | null;
  channel: null | Tab;
  /** The RUSD side: RUSD at the wallet's own address, and the RUSD channel to the hub if there is one. */
  rusd: { onchain: number | null; channel: null | Tab };
  hubConnected: boolean;
  /** Whether this wallet has learned the hub's channel to the organizer, which paying needs. Null: no route to wait for. */
  route: null | { ready: boolean; known: number; checked: boolean };
}

const SHANNONS = 100_000_000;
const KEYS = "kofa.browserwallet.keys";
const CKB_RPC = "https://testnet.ckbapp.dev/";
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const unhex = (s: string) => Uint8Array.from(s.match(/../g) ?? [], (x) => parseInt(x, 16));
const big = (h?: string | number | null) => (h === undefined || h === null ? 0 : Number(BigInt(h)) / SHANNONS);
/** How long a new wallet waits for the network map: 8 tries, 4 seconds apart. */
const ROUTE_TRIES = 8, ROUTE_WAIT_MS = 4000;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export const savedKeys = (): WalletKeys | null => {
  const raw = localStorage.getItem(KEYS);
  if (!raw) return null;
  try { const j = JSON.parse(raw) as { node: string; ckb: string }; return { node: unhex(j.node), ckb: unhex(j.ckb) }; } catch { return null; }
};
export const saveKeys = (k: WalletKeys) => localStorage.setItem(KEYS, JSON.stringify({ node: hex(k.node), ckb: hex(k.ckb) }));
export const keysOrNew = (): WalletKeys => savedKeys() ?? (() => { const k = newKeys(); saveKeys(k); return k; })();
/** Keys moved to another device: this browser forgets them, and its node data, so two copies never run at once. */
export async function forget() {
  localStorage.removeItem(KEYS);
  const dbs = (await indexedDB.databases?.()) ?? [];
  await Promise.all(dbs.filter((d) => d.name?.startsWith("/kofa-wallet")).map((d) => new Promise((r) => { const q = indexedDB.deleteDatabase(d.name!); q.onsuccess = q.onerror = q.onblocked = r; })));
}

/** On-chain CKB at the wallet's own address, read from a public CKB node. */
export async function onchainCkb(k: WalletKeys): Promise<number | null> {
  try {
    const r = await fetch(CKB_RPC, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: 1, jsonrpc: "2.0", method: "get_cells_capacity", params: [{ script: { code_hash: "0x9bd7e06f3ecf4be0f2fcd2188b23f1b9fcc88e5d4b65a8637b17723bbda3cce8", hash_type: "type", args: lockArgs(k.ckb) }, script_type: "lock" }] }),
    });
    const j = (await r.json()) as { result?: { capacity: string } | null };
    return j.result ? big(j.result.capacity) : 0;
  } catch { return null; }
}

/** RUSD at the wallet's own address: the sum of its RUSD cells, read from a public CKB node. */
export async function onchainRusd(k: WalletKeys): Promise<number | null> {
  try {
    const key = { script: { code_hash: "0x9bd7e06f3ecf4be0f2fcd2188b23f1b9fcc88e5d4b65a8637b17723bbda3cce8", hash_type: "type", args: lockArgs(k.ckb) }, script_type: "lock", filter: { script: RUSD.script }, with_data: true };
    let total = 0n, after: string | undefined;
    for (let page = 0; page < 10; page++) {
      const r = await fetch(CKB_RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: 1, jsonrpc: "2.0", method: "get_cells", params: [key, "asc", "0x64", ...(after ? [after] : [])] }) });
      const j = (await r.json()) as { result?: { objects: { output_data: string }[]; last_cursor: string } };
      if (!j.result) return null;
      for (const o of j.result.objects) total += udtAmount(o.output_data);
      if (j.result.objects.length < 100) break;
      after = j.result.last_cursor;
    }
    return Number(total) / SHANNONS;
  } catch { return null; }
}

// fiber-js has no published types for its params beyond its own files; we use a small slice of it.
interface FiberLike {
  start(config: string, nodeKey: Uint8Array, ckbKey?: Uint8Array, spec?: string, log?: string, prefix?: string): Promise<void>;
  stop(): Promise<void>;
  getDefaultConfig(net: "testnet", rpc: string): string;
  connectPeer(p: { address: string }): Promise<void>;
  listPeers(): Promise<{ peers: { pubkey: string }[] }>;
  graphChannels(p: { limit?: string; after?: string }): Promise<{ channels: { channel_outpoint: string }[]; last_cursor: string }>;
  openChannel(p: { pubkey: string; funding_amount: string; public: boolean; funding_udt_type_script?: Script }): Promise<{ temporary_channel_id: string }>;
  listChannels(p: { pubkey?: string }): Promise<{ channels: { channel_id: string; channel_outpoint?: string; state: { state_name: string }; local_balance: string; offered_tlc_balance?: string; funding_udt_type_script?: Script | null }[] }>;
  sendPayment(p: { invoice: string }): Promise<{ payment_hash: string; status: string; failed_error?: string }>;
  parseInvoice(p: { invoice: string }): Promise<{ invoice: { amount?: string; data: { payment_hash: string; attrs: { payee_public_key?: string; udt_script?: string }[] } } }>;
  buildRouter(p: { amount?: string; hops_info: { pubkey: string; channel_outpoint: string }[] }): Promise<{ router_hops: unknown[] }>;
  sendPaymentWithRouter(p: { invoice: string; router: unknown[] }): Promise<{ payment_hash: string; status: string; failed_error?: string }>;
  getPayment(p: { payment_hash: string }): Promise<{ status: string; failed_error?: string }>;
  shutdownChannel(p: { channel_id: string; close_script?: { code_hash: string; hash_type: string; args: string }; fee_rate?: string; force?: boolean }): Promise<void>;
}

export class BrowserWallet {
  private fiber: FiberLike;
  readonly keys: WalletKeys;
  readonly hub: Hub;
  private constructor(fiber: FiberLike, keys: WalletKeys, hub: Hub) { this.fiber = fiber; this.keys = keys; this.hub = hub; }
  /** Downloads the Fiber engine (once, then cached), starts the node and connects it to the hub. */
  static async start(hub: Hub, keys = keysOrNew()): Promise<BrowserWallet> {
    if (!crossOriginIsolated) throw new Error("This page has to be opened fresh for the wallet to run. Reload it.");
    const [{ Fiber }, { parseDocument }] = await Promise.all([import("@nervosnetwork/fiber-js"), import("yaml")]);
    const fiber = new Fiber(16 << 20, 16 << 20) as unknown as FiberLike;
    const cfg = parseDocument(fiber.getDefaultConfig("testnet", CKB_RPC), { schema: "failsafe" });
    cfg.setIn(["fiber", "listening_addr"], "/ip4/127.0.0.1/tcp/8228"); // browsers can't listen; required by the config
    cfg.setIn(["fiber", "bootnode_addrs"], [hub.address]);
    cfg.setIn(["fiber", "announce_listening_addr"], "false");
    await fiber.start(cfg.toString({ lineWidth: 0 }), keys.node, keys.ckb, undefined, "error", "/kofa-wallet");
    const w = new BrowserWallet(fiber, keys, hub);
    if (location.hostname === "localhost") (globalThis as { kofaFiber?: unknown }).kofaFiber = fiber; // local debugging only
    await w.connect();
    return w;
  }
  get address() { return ckbAddress(this.keys.ckb); }
  async connect() { try { await this.fiber.connectPeer({ address: this.hub.address }); } catch { /* already connected, or retried on the next look */ } }
  async state(): Promise<WalletState> {
    const [onchain, rusd, peers, chans] = await Promise.all([onchainCkb(this.keys), onchainRusd(this.keys), this.fiber.listPeers().catch(() => ({ peers: [] })), this.fiber.listChannels({ pubkey: this.hub.pubkey }).catch(() => ({ channels: [] }))]);
    // Each channel holds one coin: show the ready one in that coin, or one still opening.
    const tab = (asset: Asset): Tab | null => {
      const mine = chans.channels.filter((x) => assetOf(x.funding_udt_type_script ?? null) === asset);
      const c = mine.find((x) => x.state.state_name === "ChannelReady") ?? mine.find((x) => !/Closed/.test(x.state.state_name));
      return c ? { id: c.channel_id, state: c.state.state_name, ready: c.state.state_name === "ChannelReady", spendable: big(c.local_balance), locked: big(c.offered_tlc_balance) } : null;
    };
    const hubConnected = peers.peers.some((p) => p.pubkey === this.hub.pubkey);
    if (!hubConnected) void this.connect();
    return {
      address: this.address, onchain, hubConnected, route: this.routeState(),
      channel: tab("CKB"), rusd: { onchain: rusd, channel: tab("RUSD") },
    };
  }
  private route: { ready: boolean; known: number; at: number } = { ready: false, known: 0, at: 0 };
  private hintAt = Date.now();
  /** A new wallet learns the network map from the hub, about 2 channels a second (measured: the one it needs arrived
   * after 7 minutes). It's kept on the device, so this happens once. Looked at every 10 seconds at most. */
  private looking = false;
  /** The latest answer at once; a fresh look runs in the background, so the balance never waits for it. */
  private routeState(): WalletState["route"] {
    if (!this.route.ready && !this.looking && Date.now() - this.route.at >= 10_000) {
      this.looking = true;
      void this.lookForRoute().finally(() => { this.looking = false; });
    }
    return this.hub.hint?.channel_outpoint ? { ready: this.route.ready, known: this.route.known, checked: this.route.at > 0 } : null;
  }
  private async lookForRoute() {
    // The hub may replace its channel to the organizer: ask the server again every minute while waiting.
    if (!this.route.ready && Date.now() - this.hintAt > 60_000) {
      this.hintAt = Date.now();
      try { const h = await fetch("/api/hub").then((r) => (r.ok ? (r.json() as Promise<Hub>) : null)); if (h) { this.hub.hint = h.hint ?? null; this.hub.hints = h.hints; } } catch (e) { console.warn("kofa_hub_refresh", String(e)); /* keep the old one */ }
    }
    const want = this.hub.hint?.channel_outpoint;
    if (!want) return;
    let after: string | undefined, known = 0, ready = false, done = false;
    try {
      for (let page = 0; page < 20 && !ready; page++) {
        const r = await this.fiber.graphChannels(after ? { limit: "0x1f4", after } : { limit: "0x1f4" });
        known += r.channels.length;
        ready = r.channels.some((c) => c.channel_outpoint === want);
        if (!r.channels.length || r.last_cursor === after) { done = true; break; }
        after = r.last_cursor;
      }
      // A map bigger than we read: don't hold the button for ever. Paying still retries the route for 30 seconds.
      if (!ready && !done) { console.warn("kofa_graph_large", { known }); ready = true; }
    } catch (e) {
      console.warn("kofa_graph_error", String(e));
    }
    this.route = { ready, known, at: Date.now() };
  }
  /** Opens the channel to the hub with `amount` of this wallet's on-chain coins. A CKB channel keeps about 100 CKB as
   * reserve; an RUSD channel also uses some on-chain CKB to hold the RUSD. */
  async openTab(amount: number, asset: Asset = "CKB") {
    const min = asset === "CKB" ? this.hub.minCkb : (this.hub.minRusd ?? 10);
    if (!(amount >= min)) throw new Error(asset === "CKB" ? `Move at least ${min} CKB: about 100 of it is set aside while it's open, and comes back to you.` : `Put in at least ${min} RUSD.`);
    const funding_amount = "0x" + (BigInt(Math.floor(amount)) * BigInt(SHANNONS)).toString(16);
    await this.fiber.openChannel({ pubkey: this.hub.pubkey, funding_amount, public: false, ...(asset === "RUSD" ? { funding_udt_type_script: RUSD.script } : {}) });
  }
  /** Invoices being paid right now: one payment per invoice at a time, whatever the page does. */
  private paying = new Set<string>();
  /** Pays an invoice through the hub. A pay-at-the-door ticket comes back "locked": the money waits for the gate.
   * Never sends twice: after a lost answer it only asks the node what happened. */
  async pay(invoice: string, given?: HopHint | null): Promise<PayResult> {
    let inv: Awaited<ReturnType<FiberLike["parseInvoice"]>>["invoice"];
    try { inv = (await this.fiber.parseInvoice({ invoice })).invoice; } catch (e) { return { ok: false, error: plainError(e) }; }
    const hash = inv.data.payment_hash;
    const asset = invoiceAsset(inv.data.attrs);
    if (!asset) return { ok: false, error: "This ticket is priced in a coin this wallet doesn't hold. Nothing was taken." };
    // The hub's route to the organizer in the same coin. The older single `hint` is the CKB one.
    const hint = given !== undefined ? given : (this.hub.hints?.[asset] ?? (asset === "CKB" ? (this.hub.hint ?? null) : null));
    if (this.paying.has(invoice)) return { ok: "unknown", hash };
    this.paying.add(invoice);
    try {
      let p: { status: string; failed_error?: string } | null = null;
      let handedOver = false;
      try { p = await this.send(invoice, inv, hint, asset, () => { handedOver = true; }); } catch (e) {
        console.error("kofa_pay_send", { hash, handedOver, error: String(e) });
        if (afterSendError(handedOver, String(e)) === "failed") return { ok: false, error: plainError(e) };
        // Handed over, answer lost: only ask the node from here on, never send again.
      }
      for (let look = 0; look < POLLS; look++) {
        const r = p && payOutcome(p.status, look, p.failed_error);
        if (r) { if (r.ok === false) console.error("kofa_pay_failed", { hash, error: r.error }); return r; }
        await sleep(500);
        try { p = await this.fiber.getPayment({ payment_hash: hash }); } catch (e) {
          console.warn("kofa_pay_look", { hash, error: String(e) });
          p = null; // not registered yet, or couldn't ask: ask again, and end with "can't tell", never "failed"
        }
      }
      console.error("kofa_pay_unknown", { hash });
      return { ok: "unknown", hash };
    } finally {
      this.paying.delete(invoice);
    }
  }
  /** Closes the channel with the hub. What's left (and the reserve) goes back to this wallet's own CKB address.
   * Needs the hub online and nothing locked; `force` closes without the hub, and waits out a delay on chain. */
  async closeTab(asset: Asset = "CKB", force = false) {
    const c = channelIn((await this.fiber.listChannels({ pubkey: this.hub.pubkey })).channels, asset);
    if (!c) throw new Error("There's nothing to take out.");
    const problem = closeProblem(big(c.offered_tlc_balance), this.paying.size);
    if (problem) throw new Error(problem);
    const close_script = { code_hash: "0x9bd7e06f3ecf4be0f2fcd2188b23f1b9fcc88e5d4b65a8637b17723bbda3cce8", hash_type: "type", args: lockArgs(this.keys.ckb) };
    await this.fiber.shutdownChannel(force ? { channel_id: c.channel_id, force: true } : { channel_id: c.channel_id, close_script, fee_rate: "0x3e8" });
  }
  private async send(invoice: string, inv: { amount?: string; data: { attrs: { payee_public_key?: string }[] } }, hint: HopHint | null, asset: Asset, handOver: () => void) {
    const payee = inv.data.attrs.find((a) => a.payee_public_key)?.payee_public_key;
    // The route starts with this wallet's channel in the invoice's coin.
    const mine = hint ? channelIn((await this.fiber.listChannels({ pubkey: this.hub.pubkey })).channels, asset) : undefined;
    const hops = routeHops(this.hub.pubkey, payee, mine?.channel_outpoint, hint?.channel_outpoint);
    if (!hops) { handOver(); return this.fiber.sendPayment({ invoice }); }
    // The route needs both channels on this wallet's network map, which a new wallet is still learning.
    const router = (await routeWithRetry(() => this.fiber.buildRouter({ amount: inv.amount, hops_info: hops }), sleep, ROUTE_TRIES, ROUTE_WAIT_MS)).router_hops;
    handOver();
    return this.fiber.sendPaymentWithRouter({ invoice, router }); // sent once, never inside the retry
  }
  async stop() { await this.fiber.stop(); }
}
