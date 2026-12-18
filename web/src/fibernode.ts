// A real Fiber node running in this browser (Fiber's own WebAssembly build). Loaded only on the wallet page, which is
// served cross-origin isolated because the node needs SharedArrayBuffer.
//
// How it stays safe when the device sleeps: the node opens one channel to Kofa's hub, an always-on node. A ticket
// payment is locked between this node and the hub, and the hub holds the matching lock with the organizer. At the gate
// the hub and the organizer settle it between themselves; this node catches up the next time it runs.
import { ckbAddress, lockArgs, newKeys, type WalletKeys } from "../../shared/walletkeys.ts";
import { POLLS, closeProblem, neverStarted, payOutcome, plainError, routeHops, type PayResult } from "../../shared/walletpay.ts";
export { plainError, type PayResult };

export interface Hub { pubkey: string; address: string; minCkb: number; hint?: HopHint | null }
export interface HopHint { pubkey: string; channel_outpoint: string; fee_rate: string; tlc_expiry_delta: string }
export interface WalletState {
  address: string;
  /** CKB at this wallet's own address, on chain. Null when the chain couldn't be read. */
  onchain: number | null;
  channel: null | { state: string; ready: boolean; spendable: number; locked: number; id: string };
  hubConnected: boolean;
}

const SHANNONS = 100_000_000;
const KEYS = "kofa.browserwallet.keys";
const CKB_RPC = "https://testnet.ckbapp.dev/";
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const unhex = (s: string) => Uint8Array.from(s.match(/../g) ?? [], (x) => parseInt(x, 16));
const big = (h?: string | number | null) => (h === undefined || h === null ? 0 : Number(BigInt(h)) / SHANNONS);
/** How long a new wallet waits for the network map: 8 tries, 4 seconds apart. */
const ROUTE_TRIES = 8, ROUTE_WAIT_MS = 4000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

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

// fiber-js has no published types for its params beyond its own files; we use a small slice of it.
interface FiberLike {
  start(config: string, nodeKey: Uint8Array, ckbKey?: Uint8Array, spec?: string, log?: string, prefix?: string): Promise<void>;
  stop(): Promise<void>;
  getDefaultConfig(net: "testnet", rpc: string): string;
  connectPeer(p: { address: string }): Promise<void>;
  listPeers(): Promise<{ peers: { pubkey: string }[] }>;
  openChannel(p: { pubkey: string; funding_amount: string; public: boolean }): Promise<{ temporary_channel_id: string }>;
  listChannels(p: { pubkey?: string }): Promise<{ channels: { channel_id: string; channel_outpoint?: string; state: { state_name: string }; local_balance: string; offered_tlc_balance?: string }[] }>;
  sendPayment(p: { invoice: string }): Promise<{ payment_hash: string; status: string; failed_error?: string }>;
  parseInvoice(p: { invoice: string }): Promise<{ invoice: { amount?: string; data: { payment_hash: string; attrs: { payee_public_key?: string }[] } } }>;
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
    const [onchain, peers, chans] = await Promise.all([onchainCkb(this.keys), this.fiber.listPeers().catch(() => ({ peers: [] })), this.fiber.listChannels({ pubkey: this.hub.pubkey }).catch(() => ({ channels: [] }))]);
    const c = chans.channels.find((x) => x.state.state_name === "ChannelReady") ?? chans.channels.find((x) => !/Closed/.test(x.state.state_name));
    const hubConnected = peers.peers.some((p) => p.pubkey === this.hub.pubkey);
    if (!hubConnected) void this.connect();
    return {
      address: this.address, onchain, hubConnected,
      channel: c ? { id: c.channel_id, state: c.state.state_name, ready: c.state.state_name === "ChannelReady", spendable: big(c.local_balance), locked: big(c.offered_tlc_balance) } : null,
    };
  }
  /** Opens the channel to the hub with `ckb` of this wallet's on-chain CKB. About 100 CKB of it stays as reserve. */
  async openTab(ckb: number) {
    if (!(ckb >= this.hub.minCkb)) throw new Error(`Put in at least ${this.hub.minCkb} CKB: about 100 of it is a reserve every channel keeps.`);
    await this.fiber.openChannel({ pubkey: this.hub.pubkey, funding_amount: "0x" + (BigInt(Math.floor(ckb)) * BigInt(SHANNONS)).toString(16), public: false });
  }
  /** Invoices being paid right now: one payment per invoice at a time, whatever the page does. */
  private paying = new Set<string>();
  /** Pays an invoice through the hub. A pay-at-the-door ticket comes back "locked": the money waits for the gate.
   * Never sends twice: after a lost answer it only asks the node what happened. */
  async pay(invoice: string, hint: HopHint | null = this.hub.hint ?? null): Promise<PayResult> {
    let inv: Awaited<ReturnType<FiberLike["parseInvoice"]>>["invoice"];
    try { inv = (await this.fiber.parseInvoice({ invoice })).invoice; } catch (e) { return { ok: false, error: plainError(e) }; }
    const hash = inv.data.payment_hash;
    if (this.paying.has(invoice)) return { ok: "unknown", hash };
    this.paying.add(invoice);
    try {
      let p: { status: string; failed_error?: string } | null = null;
      let sendError: unknown = null;
      try { p = await this.send(invoice, inv, hint); } catch (e) { sendError = e; console.error("kofa_pay_send", { hash, error: String(e) }); }
      for (let look = 0; look < POLLS; look++) {
        const r = p && payOutcome(p.status, look, p.failed_error);
        if (r) { if (r.ok === false) console.error("kofa_pay_failed", { hash, error: r.error }); return r; }
        await sleep(500);
        try { p = await this.fiber.getPayment({ payment_hash: hash }); } catch (e) {
          if (neverStarted(sendError !== null, String(e))) return { ok: false, error: plainError(sendError) };
          p = null; // couldn't ask: ask again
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
  async closeTab(force = false) {
    const c = (await this.fiber.listChannels({ pubkey: this.hub.pubkey })).channels.find((x) => x.state.state_name === "ChannelReady");
    if (!c) throw new Error("There is no open channel to close.");
    const problem = closeProblem(big(c.offered_tlc_balance), this.paying.size);
    if (problem) throw new Error(problem);
    const close_script = { code_hash: "0x9bd7e06f3ecf4be0f2fcd2188b23f1b9fcc88e5d4b65a8637b17723bbda3cce8", hash_type: "type", args: lockArgs(this.keys.ckb) };
    await this.fiber.shutdownChannel(force ? { channel_id: c.channel_id, force: true } : { channel_id: c.channel_id, close_script, fee_rate: "0x3e8" });
  }
  private async send(invoice: string, inv: { amount?: string; data: { attrs: { payee_public_key?: string }[] } }, hint: HopHint | null) {
    const payee = inv.data.attrs.find((a) => a.payee_public_key)?.payee_public_key;
    const mine = hint ? (await this.fiber.listChannels({ pubkey: this.hub.pubkey })).channels.find((c) => c.state.state_name === "ChannelReady" && c.channel_outpoint) : undefined;
    const hops = routeHops(this.hub.pubkey, payee, mine?.channel_outpoint, hint?.channel_outpoint);
    if (!hops) return this.fiber.sendPayment({ invoice });
    // A new wallet learns the network map from the hub for its first few minutes, and the route needs both channels
    // on it. Working out a route moves no money, so it's safe to try again while the map fills in.
    let router: unknown[] | null = null;
    for (let tries = 1; !router; tries++) {
      try { router = (await this.fiber.buildRouter({ amount: inv.amount, hops_info: hops })).router_hops; } catch (e) {
        if (tries >= ROUTE_TRIES || !/no path found/i.test(String(e))) throw e;
        console.warn("kofa_route_wait", { try: tries });
        await sleep(ROUTE_WAIT_MS);
      }
    }
    return this.fiber.sendPaymentWithRouter({ invoice, router }); // sent once, never inside the retry
  }
  async stop() { await this.fiber.stop(); }
}
