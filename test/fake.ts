import crypto from "node:crypto";
import type { Asset } from "../shared/asset.ts";
import { hashSecret, fromHex, gateCode, ticketKeys } from "../shared/ticket.ts";
import { Kofa } from "../server/core.ts";
import { openDb } from "../server/db.ts";
import { FiberRefused, FiberUnknown, type Fiber, type InvoiceStatus, type NewInvoice, type ParsedInvoice, type Payer, type PaymentStatus } from "../server/fiber.ts";

/** Follows the rules seen in Fiber v0.10.1, and can misbehave on demand. */
export class FakeFiber implements Fiber {
  inv = new Map<string, { amount: number; status: InvoiceStatus; expires: number; asset: Asset }>();
  offline = false;
  /** Do the action, then lose the answer. */
  loseAnswer = new Set<string>();
  canReceive = 1e15;
  /** Room in RUSD channels: none until a test opens one. */
  rusdCanReceive = 0;
  earned = 0;
  /** The real node answers "ok" to settle a moment before the status becomes Paid. */
  slowSettle = false;
  private settling = new Map<string, number>();
  calls: string[] = [];
  clock: () => number;
  constructor(clock: () => number) { this.clock = clock; }
  private async run<T>(name: string, fn: () => T): Promise<T> {
    this.calls.push(name);
    await Promise.resolve();
    if (this.offline) throw new FiberUnknown(`${name}: connection refused`);
    const r = fn();
    if (this.loseAnswer.has(name)) throw new FiberUnknown(`${name}: timeout`);
    return r;
  }
  newInvoice = (p: NewInvoice) => this.run("new", () => {
    if (this.inv.has(p.hash)) throw new FiberRefused("invoice already exists");
    this.inv.set(p.hash, { amount: p.amount, status: "Open", expires: this.clock() + p.expirySeconds * 1000, asset: p.asset ?? "CKB" });
    return "fibt" + p.hash;
  });
  getInvoice = (h: string) => this.run("get", () => {
    const i = this.inv.get(h);
    if (!i) return null;
    const looks = this.settling.get(h);
    if (looks === 0) { this.settling.delete(h); i.status = "Paid"; this.earned += i.amount; }
    else if (looks) this.settling.set(h, looks - 1);
    return { invoice: "fibt" + h, amount: i.amount, status: i.status === "Open" && this.clock() > i.expires ? ("Expired" as const) : i.status };
  });
  settle = (h: string, secret: string) => this.run("settle", () => {
    const i = this.inv.get(h);
    if (!i) throw new FiberRefused("Invoice not found");
    if (hashSecret(fromHex(secret)) !== h) throw new FiberRefused("Hash mismatch");
    if (i.status !== "Received") throw new FiberRefused(`not received: ${i.status}`);
    if (this.slowSettle) { if (!this.settling.has(h)) this.settling.set(h, 2); return; }
    i.status = "Paid";
    this.earned += i.amount;
  });
  cancel = (h: string) => this.run("cancel", () => {
    const i = this.inv.get(h);
    if (!i) throw new FiberRefused("invoice not found");
    if (i.status === "Paid" || i.status === "Cancelled") throw new FiberRefused("can not be canceled");
    i.status = "Cancelled";
  });
  parseInvoice = (s: string) => this.run("parse", () => decodeInvoice(s));
  balances = (asset: Asset = "CKB") => this.run("balances", () => ({ canReceive: asset === "RUSD" ? this.rusdCanReceive : this.canReceive, held: 0, spendable: this.earned }));
  /** The guest's wallet pays. */
  pay(h: string) {
    const i = this.inv.get(h);
    if (!i || i.status !== "Open" || this.clock() > i.expires) return false;
    i.status = "Received";
    return true;
  }
}

// Invoices from somebody else's wallet, readable by the fakes below.
const encode = (p: ParsedInvoice) => `${p.currency.toLowerCase()}1${Buffer.from(JSON.stringify(p)).toString("base64url")}`;
function decodeInvoice(s: string): ParsedInvoice {
  if (!/^fib[btd]1/.test(s)) throw new FiberRefused("Bech32 error: invalid character");
  return JSON.parse(Buffer.from(s.slice(5), "base64url").toString()) as ParsedInvoice;
}
/** The organizer's own wallet, somewhere else on the network. */
export class FakeWallet {
  received = 0;
  clock: () => number;
  constructor(clock: () => number) { this.clock = clock; }
  invoiceFor = (hash: string, amount: number, expirySeconds = 600, currency = "Fibt", udt: string | null = null) => encode({ currency, amount, hash, expiresAt: this.clock() + expirySeconds * 1000, udt });
  invoice = (amount: number, expirySeconds = 600, currency = "Fibt", udt: string | null = null) => this.invoiceFor(`0x${crypto.randomBytes(32).toString("hex")}`, amount, expirySeconds, currency, udt);
}
/** The organizer's node sending money out, following what we measured (docs/API_NOTES.md). */
export class FakePayer implements Payer {
  offline = false;
  loseAnswer = false;
  failNext = false;
  fee = 0;
  sent = 0;
  /** How many times `payment` answers "never heard of it" for a payment it has. */
  lagging = 0;
  /** Payments stay "Inflight" until `settle()`, as real ones do for a moment after `send_payment` answers "Created". */
  slow = false;
  /** The node starts the payment but still answers with a refusal we haven't seen before. */
  refuseAfterStart = false;
  settle() { for (const [h, p] of this.payments) if (p.status === "Inflight") this.payments.set(h, { status: "Success", fee: this.fee, error: null }); }
  payments = new Map<string, { status: PaymentStatus; fee: number; error: string | null }>();
  wallet: FakeWallet;
  clock: () => number;
  constructor(wallet: FakeWallet, clock: () => number) { this.wallet = wallet; this.clock = clock; }
  pay = async (invoice: string, maxFee: number) => {
    await Promise.resolve();
    if (this.offline) throw new FiberUnknown("send_payment: connection refused");
    const i = decodeInvoice(invoice);
    if (this.payments.has(i.hash)) throw new FiberRefused("Payment session already exists");
    if (this.clock() > i.expiresAt) throw new FiberRefused('Failed to validate payment request: "invoice is expired"');
    if (this.fee > maxFee) throw new FiberRefused("Failed to build route: fee too high");
    this.sent++;
    const failed = this.failNext;
    this.failNext = false;
    this.payments.set(i.hash, failed ? { status: "Failed", fee: 0, error: "no route" } : this.slow ? { status: "Inflight", fee: 0, error: null } : { status: "Success", fee: this.fee, error: null });
    if (!failed) this.wallet.received += i.amount;
    if (this.loseAnswer) throw new FiberUnknown("send_payment: timeout");
    if (this.refuseAfterStart) throw new FiberRefused("send_payment: something new went wrong");
  };
  payment = async (hash: string) => {
    await Promise.resolve();
    if (this.offline) throw new FiberUnknown("get_payment: connection refused");
    if (this.lagging > 0 && this.payments.has(hash)) { this.lagging--; return null; }
    return this.payments.get(hash) ?? null;
  };
}

export const CKB = 100_000_000;
export function setup() {
  let t = Date.parse("2026-12-18T12:00:00Z");
  const clock = { now: () => t, add: (ms: number) => { t += ms; } };
  const fiber = new FakeFiber(clock.now);
  const db = openDb(":memory:");
  const wallet = new FakeWallet(clock.now), payer = new FakePayer(wallet, clock.now);
  const app = new Kofa(db, fiber, clock.now, payer);
  const makeEvent = (o: Partial<Parameters<Kofa["createEvent"]>[0]> = {}) => {
    const { event, adminKey } = app.createEvent({ title: "Test Night", description: "", venue: "Hall", organizer: "Me", startsAt: t + 3_600_000, endsAt: t + 4 * 3_600_000, price: 5 * CKB, capacity: 3, perDevice: 10, mode: "door", ...o });
    return { event, adminKey, gate: app.addGateKey(event.id, "Main gate") };
  };
  const guest = (device: string = crypto.randomUUID()) => ({ ...ticketKeys(crypto.randomBytes(32)), device });
  type Guest = ReturnType<typeof guest>;
  const order = (slug: string, g: Guest) => app.createOrder(slug, { pubkey: g.pubkey, hash: g.hash, device: g.device });
  const buy = async (slug: string, g = guest()) => {
    const o = await order(slug, g);
    fiber.pay(o.hash);
    await app.tick();
    const ticket = app.ticketForOrder(o.id)!;
    const code = () => gateCode(ticket.id, g.signKey, o.mode === "door" ? g.secret : null, clock.now());
    return { g, o, ticket, code };
  };
  return { clock, fiber, db, app, makeEvent, guest, order, buy, wallet, payer };
}
