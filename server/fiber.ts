import { assetOf, udtOf, type Asset, type Script } from "../shared/asset.ts";
// The only place that talks to a Fiber node.
export type InvoiceStatus = "Open" | "Received" | "Paid" | "Cancelled" | "Expired";

/** The node answered and said no. The action definitely did not happen. */
export class FiberRefused extends Error {}
/** No clear answer (timeout, dropped connection). The action may have happened: check before assuming. */
export class FiberUnknown extends Error {}

export interface NewInvoice { amount: number; hash: string; description: string; expirySeconds: number; lockMs: number; asset?: Asset }
export interface Balances { canReceive: number; held: number; spendable: number }
/** What an invoice says about itself. `udt` is set when it asks for a token instead of CKB. */
export interface ParsedInvoice { currency: string; amount: number; hash: string; expiresAt: number; udt: string | null }
export type PaymentStatus = "Created" | "Inflight" | "Success" | "Failed";
/** Sends money out of the organizer's node. Only payouts use it, with their own key. */
export interface Payer {
  pay(invoice: string, maxFee: number): Promise<void>;
  /** null: the node has never heard of this payment. */
  payment(hash: string): Promise<{ status: PaymentStatus; fee: number; error: string | null } | null>;
}
export interface Fiber {
  parseInvoice(invoice: string): Promise<ParsedInvoice>;
  newInvoice(p: NewInvoice): Promise<string>;
  getInvoice(hash: string): Promise<{ invoice: string; status: InvoiceStatus; amount: number } | null>;
  settle(hash: string, secret: string): Promise<void>;
  cancel(hash: string): Promise<void>;
  balances(asset?: Asset): Promise<Balances>;
}

const hex = (n: number) => `0x${BigInt(n).toString(16)}`;

type Attr = Record<string, string>;
export class FiberNode implements Fiber, Payer {
  private url: string;
  private token?: string;
  private fetcher?: typeof fetch;
  /** `fetcher` fences the connection in, for a node whose address a stranger gave us (see server/ownnode.ts). */
  constructor(url: string, token?: string, fetcher?: typeof fetch) {
    this.url = url;
    this.token = token;
    this.fetcher = fetcher;
  }

  async call<T>(method: string, params?: unknown): Promise<T> {
    let body: { result?: T; error?: { message: string; data?: unknown } };
    try {
      const r = await (this.fetcher ?? fetch)(this.url, {
        method: "POST",
        headers: { "content-type": "application/json", ...(this.token ? { authorization: `Bearer ${this.token}` } : {}) },
        body: JSON.stringify({ id: 1, jsonrpc: "2.0", method, params: params === undefined ? [] : [params] }),
        signal: AbortSignal.timeout(10_000),
        redirect: "error",
      });
      body = await r.json();
    } catch (e) {
      const cause = (e as { cause?: { code?: string; message?: string } }).cause;
      throw new FiberUnknown(`${method}: ${(e as Error).message}${cause ? ` (${cause.code ?? ""} ${cause.message ?? ""})`.replace("( ", "(") : ""}`);
    }
    if (body.error) throw new FiberRefused(`${method}: ${body.error.message}`);
    return body.result as T;
  }

  async parseInvoice(invoice: string): Promise<ParsedInvoice> {
    const { invoice: i } = await this.call<{ invoice: { currency: string; amount?: string | null; data: { timestamp: string; payment_hash: string; attrs: Attr[] } } }>("parse_invoice", { invoice });
    const attr = (k: string) => i.data.attrs.find((a) => k in a)?.[k];
    // An invoice without an expiry lasts an hour (BOLT 11, which Fiber follows).
    const expiry = Number(attr("expiry_time") ?? 3600);
    return { currency: i.currency, amount: Number(i.amount ?? 0), hash: i.data.payment_hash, expiresAt: Number(i.data.timestamp) + expiry * 1000, udt: attr("udt_script") ?? null };
  }
  async newInvoice(p: NewInvoice) {
    const r = await this.call<{ invoice_address: string }>("new_invoice", {
      amount: hex(p.amount),
      currency: "Fibt",
      description: p.description,
      payment_hash: p.hash, // hash only: the node cannot collect until it is given the secret
      hash_algorithm: "sha256",
      expiry: hex(p.expirySeconds),
      final_expiry_delta: hex(p.lockMs),
      ...(udtOf(p.asset ?? "CKB") ? { udt_type_script: udtOf(p.asset ?? "CKB") } : {}),
    });
    return r.invoice_address;
  }
  async getInvoice(hash: string) {
    try {
      const r = await this.call<{ invoice_address: string; status: InvoiceStatus; invoice: { amount: string } }>("get_invoice", { payment_hash: hash });
      return { invoice: r.invoice_address, status: r.status, amount: Number(r.invoice.amount) };
    } catch (e) {
      if (e instanceof FiberRefused && /not found/i.test(e.message)) return null;
      throw e;
    }
  }
  async settle(hash: string, secret: string) {
    await this.call("settle_invoice", { payment_hash: hash, payment_preimage: secret });
  }
  async cancel(hash: string) {
    await this.call("cancel_invoice", { payment_hash: hash });
  }
  async channels() {
    type Ch = { pubkey: string; state: { state_name: string }; enabled?: boolean; funding_udt_type_script?: Script | null; channel_outpoint?: string | null; local_balance: string; remote_balance: string; offered_tlc_balance: string; received_tlc_balance: string };
    const r = await this.call<{ channels: Ch[] }>("list_channels", {});
    return r.channels.filter((c) => c.state.state_name === "ChannelReady");
  }
  /** The CKB transactions that opened our ready channels. Public on the chain already. */
  async channelTxs(): Promise<string[]> {
    return (await this.channels()).flatMap((c) => (/^0x[0-9a-f]{72}$/.test(c.channel_outpoint ?? "") ? [c.channel_outpoint!.slice(0, 66)] : []));
  }
  /** Balances in one coin: each channel holds either CKB or one token. */
  /** `only` picks which channels count, by the peer's public key. */
  async balances(asset: Asset = "CKB", only: (pubkey: string) => boolean = () => true): Promise<Balances> {
    const b = { canReceive: 0, held: 0, spendable: 0 };
    for (const c of (await this.channels()).filter((c) => assetOf(c.funding_udt_type_script) === asset && only(c.pubkey))) {
      // Observed on v0.10.1: local/remote balances still include locked money, so take it off.
      b.held += Number(c.received_tlc_balance) + Number(c.offered_tlc_balance);
      b.spendable += Number(c.local_balance) - Number(c.offered_tlc_balance);
      b.canReceive += Number(c.remote_balance) - Number(c.received_tlc_balance);
    }
    return b;
  }
  async pay(invoice: string, maxFee?: number) {
    await this.call("send_payment", { invoice, ...(maxFee === undefined ? {} : { max_fee_amount: hex(maxFee) }) });
  }
  async payment(hash: string) {
    try {
      const p = await this.call<{ status: PaymentStatus; fee: string; failed_error: string | null }>("get_payment", { payment_hash: hash });
      return { status: p.status, fee: Number(p.fee), error: p.failed_error };
    } catch (e) {
      if (e instanceof FiberRefused && /session not found/i.test(e.message)) return null;
      throw e;
    }
  }
  /**
   * What is wrong with this token, if anything. It must be refused for everything that could move the organizer's
   * money, and allowed to do the server's job. None of these calls can do anything: the details are missing or made up.
   */
  async tokenProblem(): Promise<string | null> {
    const refused = (method: string, params: unknown) => this.call(method, params).then(() => false, (e) => {
      if (e instanceof FiberRefused) return /unauthorized/i.test(e.message);
      throw e;
    });
    if (!(await refused("send_payment", { dry_run: true }))) return "it may call send_payment";
    for (const m of ["send_payment_with_router", "open_channel", "shutdown_channel", "update_channel", "backup", "disconnect_peer"])
      if (!(await refused(m, {}))) return `it may call ${m}`;
    if (await refused("list_channels", {})) return "it can't call list_channels";
    if (await refused("get_invoice", { payment_hash: `0x${"00".repeat(32)}` })) return "it can't call get_invoice";
    return null;
  }
  /** The payout token may pay and read payments, and nothing that could move channels or invoices. */
  async payoutTokenProblem(): Promise<string | null> {
    const refused = (method: string, params: unknown) => this.call(method, params).then(() => false, (e) => {
      if (e instanceof FiberRefused) return /unauthorized/i.test(e.message);
      throw e;
    });
    for (const m of ["open_channel", "shutdown_channel", "update_channel", "settle_invoice", "cancel_invoice", "new_invoice", "list_channels", "backup", "disconnect_peer"])
      if (!(await refused(m, {}))) return `it may call ${m}`;
    if (await refused("get_payment", { payment_hash: `0x${"00".repeat(32)}` })) return "it can't call get_payment";
    return null;
  }
  async connect(address: string) {
    await this.call("connect_peer", { address });
  }
}
