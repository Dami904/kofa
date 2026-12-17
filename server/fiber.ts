// The only place that talks to a Fiber node.
export type InvoiceStatus = "Open" | "Received" | "Paid" | "Cancelled" | "Expired";

/** The node answered and said no. The action definitely did not happen. */
export class FiberRefused extends Error {}
/** No clear answer (timeout, dropped connection). The action may have happened: check before assuming. */
export class FiberUnknown extends Error {}

export interface NewInvoice { amount: number; hash: string; description: string; expirySeconds: number; lockMs: number }
export interface Balances { canReceive: number; held: number; spendable: number }
export interface Fiber {
  newInvoice(p: NewInvoice): Promise<string>;
  getInvoice(hash: string): Promise<{ invoice: string; status: InvoiceStatus; amount: number } | null>;
  settle(hash: string, secret: string): Promise<void>;
  cancel(hash: string): Promise<void>;
  balances(): Promise<Balances>;
}

const hex = (n: number) => `0x${BigInt(n).toString(16)}`;

export class FiberNode implements Fiber {
  private url: string;
  private token?: string;
  constructor(url: string, token?: string) {
    this.url = url;
    this.token = token;
  }

  async call<T>(method: string, params?: unknown): Promise<T> {
    let body: { result?: T; error?: { message: string; data?: unknown } };
    try {
      const r = await fetch(this.url, {
        method: "POST",
        headers: { "content-type": "application/json", ...(this.token ? { authorization: `Bearer ${this.token}` } : {}) },
        body: JSON.stringify({ id: 1, jsonrpc: "2.0", method, params: params === undefined ? [] : [params] }),
        signal: AbortSignal.timeout(10_000),
      });
      body = await r.json();
    } catch (e) {
      throw new FiberUnknown(`${method}: ${(e as Error).message}`);
    }
    if (body.error) throw new FiberRefused(`${method}: ${body.error.message}`);
    return body.result as T;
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
    type Ch = { pubkey: string; state: { state_name: string }; enabled?: boolean; channel_outpoint?: string | null; local_balance: string; remote_balance: string; offered_tlc_balance: string; received_tlc_balance: string };
    const r = await this.call<{ channels: Ch[] }>("list_channels", {});
    return r.channels.filter((c) => c.state.state_name === "ChannelReady");
  }
  /** The CKB transactions that opened our ready channels. Public on the chain already. */
  async channelTxs(): Promise<string[]> {
    return (await this.channels()).flatMap((c) => (/^0x[0-9a-f]{72}$/.test(c.channel_outpoint ?? "") ? [c.channel_outpoint!.slice(0, 66)] : []));
  }
  async balances(): Promise<Balances> {
    const b = { canReceive: 0, held: 0, spendable: 0 };
    for (const c of await this.channels()) {
      // Observed on v0.10.1: local/remote balances still include locked money, so take it off.
      b.held += Number(c.received_tlc_balance) + Number(c.offered_tlc_balance);
      b.spendable += Number(c.local_balance) - Number(c.offered_tlc_balance);
      b.canReceive += Number(c.remote_balance) - Number(c.received_tlc_balance);
    }
    return b;
  }
  async pay(invoice: string) {
    await this.call("send_payment", { invoice });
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
  async connect(address: string) {
    await this.call("connect_peer", { address });
  }
}
