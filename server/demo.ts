// Demo wallet: a second Fiber node that plays the guest, so visitors can finish the journey without a
// Fiber wallet. It only ever pays invoices this site just made, up to a small limit. Testnet only.
import type { Asset } from "../shared/asset.ts";
import type { OrderRow } from "./db.ts";
import { Refusal } from "./core.ts";
import { FiberNode, FiberRefused, type Balances } from "./fiber.ts";
import { peerIdOf } from "./hub.ts";
import { log } from "./log.ts";

export class DemoWallet {
  node: FiberNode;
  private organizerAddress: string;
  private maxAmount: number;
  private paying = new Set<string>();
  /** The organizer node's p2p id, from its address. This node is also the hub, so it has guests' channels too. */
  readonly organizerPeer: string | null;
  constructor(node: FiberNode, organizerAddress: string, maxAmount: number) {
    this.node = node;
    this.organizerAddress = organizerAddress;
    this.maxAmount = maxAmount;
    this.organizerPeer = /\/p2p\/(\w+)/.exec(organizerAddress)?.[1] ?? null;
  }
  /** Only the channel to the organizer is the test wallet's own money. */
  private mine = (pubkey: string) => !this.organizerPeer || peerIdOf(pubkey) === this.organizerPeer;
  async pay(o: OrderRow, asset: Asset = "CKB") {
    if (o.status !== "waiting" || !o.invoice) throw new Refusal("not_payable", "This order is no longer waiting for payment.");
    if (o.amount > this.maxAmount) throw new Refusal("over_limit", "The demo wallet only pays for small tickets. Use your own Fiber wallet for this one.");
    if (this.paying.has(o.id)) return;
    this.paying.add(o.id);
    try {
      // Stops one visitor from locking up the whole demo wallet.
      const { held, spendable } = await this.node.balances(asset, this.mine).catch((e) => {
        log.error("demo_balances", e, { orderId: o.id });
        throw new Refusal("demo_offline", "The demo wallet is offline right now. Nothing was charged.", 503);
      });
      // RUSD needs its own channel, funded with RUSD from a faucet. Until then only real wallets can pay RUSD tickets.
      if (spendable < o.amount && asset !== "CKB") throw new Refusal("demo_no_coin", `The test wallet has no ${asset} to pay with yet. Pay with your own Fiber wallet. Nothing was charged.`, 503);
      if (held + o.amount > this.maxAmount * 8) throw new Refusal("demo_busy", "The demo wallet has too many payments locked right now. Please try again later.", 503);
      await this.node.pay(o.invoice);
    } catch (e) {
      if (e instanceof Refusal) throw e;
      // The node refuses to pay one invoice twice, so this means the first try is already on its way.
      if (e instanceof FiberRefused && /already exists/i.test(e.message)) return;
      log.error("demo_pay", e, { orderId: o.id, hash: o.hash });
      if (e instanceof FiberRefused) throw new Refusal("demo_failed", "The demo wallet couldn't pay for this ticket. Nothing was charged.", 502);
      throw new Refusal("demo_unknown", "We're not sure the demo payment went through. Wait a few seconds: if it did, your ticket will appear.", 502);
    } finally {
      this.paying.delete(o.id);
    }
  }
  balances = (): Promise<Balances> => this.node.balances("CKB", this.mine);
  /** The funding transactions of the test wallet's own channels (not guests' browser channels on the same node). */
  channelTxs = async (): Promise<string[]> => (await this.node.channels()).flatMap((c) => (this.mine(c.pubkey) && /^0x[0-9a-f]{72}$/.test(c.channel_outpoint ?? "") ? [c.channel_outpoint!.slice(0, 66)] : []));
  /** Nodes don't always find each other again after a restart, so check and reconnect. */
  async keepConnected() {
    try {
      const ch = (await this.node.channels()).filter((c) => this.mine(c.pubkey));
      if (!ch.length || ch.some((c) => c.enabled === false) || !(await this.peersInclude(ch.map((c) => c.pubkey)))) {
        await this.node.connect(this.organizerAddress);
        log.info("demo_reconnect");
      }
    } catch (e) {
      log.error("demo_reconnect", e);
    }
  }
  private async peersInclude(keys: string[]) {
    const { peers } = await this.node.call<{ peers: { pubkey: string }[] }>("list_peers");
    return keys.every((k) => peers.some((p) => p.pubkey === k));
  }
}
