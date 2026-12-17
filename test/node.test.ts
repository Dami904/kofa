import { afterEach, describe, expect, it, vi } from "vitest";
import { buildApi } from "../server/api.ts";
import type { OrderRow } from "../server/db.ts";
import { DemoWallet } from "../server/demo.ts";
import { FiberNode, FiberRefused, FiberUnknown } from "../server/fiber.ts";
import { CKB, setup } from "./fake.ts";

process.env.LOG = "off";
/** Answers as the real node did (see docs/API_NOTES.md). */
const answer = (by: Record<string, unknown>) => {
  const sent: { method: string; params: Record<string, unknown>[]; auth: string | null }[] = [];
  vi.stubGlobal("fetch", async (_: string, init: RequestInit) => {
    const { method, params } = JSON.parse(init.body as string);
    sent.push({ method, params, auth: new Headers(init.headers).get("authorization") });
    const r = by[method];
    if (r === "timeout") throw new DOMException("timed out", "TimeoutError");
    return Response.json(r instanceof Error ? { error: { code: -32602, message: r.message } } : { result: r ?? null });
  });
  return sent;
};
afterEach(() => vi.unstubAllGlobals());
const node = new FiberNode("http://node", "tok");

describe("the channel's public record", () => {
  it("gives the on-chain transaction that opened each ready channel", async () => {
    const tx = "ab".repeat(32), ch = { pubkey: "p", local_balance: "0x0", remote_balance: "0x0", offered_tlc_balance: "0x0", received_tlc_balance: "0x0" };
    answer({ list_channels: { channels: [{ ...ch, state: { state_name: "ChannelReady" }, channel_outpoint: `0x${tx}00000000` }, { ...ch, state: { state_name: "AwaitingTxSignatures" }, channel_outpoint: `0x${"cd".repeat(36)}` }, { ...ch, state: { state_name: "ChannelReady" }, channel_outpoint: null }] } });
    expect(await node.channelTxs()).toEqual([`0x${tx}`]);
  });
});

describe("talking to a Fiber node", () => {
  it("tells a refusal from an unclear answer", async () => {
    answer({ settle_invoice: new Error("Hash mismatch"), cancel_invoice: "timeout" });
    await expect(node.settle("0x1", "0x2")).rejects.toBeInstanceOf(FiberRefused);
    await expect(node.cancel("0x1")).rejects.toBeInstanceOf(FiberUnknown);
  });
  describe("checking its own token", () => {
    const no = new Error("Unauthorized"), bad = new Error("Invalid params");
    const limited = { send_payment: no, send_payment_with_router: no, open_channel: no, shutdown_channel: no, update_channel: no, backup: no, disconnect_peer: no, list_channels: { channels: [] }, get_invoice: new Error("invoice not found") };
    it("accepts a limited token", async () => {
      const sent = answer(limited);
      expect(await node.tokenProblem()).toBeNull();
      expect(sent.find((s) => s.method === "send_payment")!.params[0]).toEqual({ dry_run: true });
    });
    it.each(["send_payment", "send_payment_with_router", "open_channel", "shutdown_channel", "update_channel", "backup", "disconnect_peer"])("rejects a token that may call %s", async (m) => {
      answer({ ...limited, [m]: bad });
      expect(await node.tokenProblem()).toContain(m);
    });
    it("rejects a token that can't do the job", async () => {
      answer({ ...limited, list_channels: no });
      expect(await node.tokenProblem()).toContain("list_channels");
      answer({ ...limited, get_invoice: no });
      expect(await node.tokenProblem()).toContain("get_invoice");
    });
    it("isn't sure when the node doesn't answer", async () => {
      answer({ ...limited, shutdown_channel: "timeout" });
      await expect(node.tokenProblem()).rejects.toBeInstanceOf(FiberUnknown);
    });
  });
  it("only 'not found' means there is no invoice", async () => {
    answer({ get_invoice: new Error("invoice not found") });
    expect(await node.getInvoice("0x1")).toBeNull();
    answer({ get_invoice: new Error("Unauthorized") });
    await expect(node.getInvoice("0x1")).rejects.toBeInstanceOf(FiberRefused);
  });
  it("asks for a lock without giving the node the secret", async () => {
    const sent = answer({ new_invoice: { invoice_address: "fibt1" } });
    await node.newInvoice({ amount: 5 * CKB, hash: "0xab", description: "t", expirySeconds: 600, lockMs: 1000 });
    expect(sent[0].params[0]).toMatchObject({ amount: "0x1dcd6500", payment_hash: "0xab", hash_algorithm: "sha256" });
    expect(sent[0].params[0]).not.toHaveProperty("payment_preimage");
    expect(sent[0].auth).toBe("Bearer tok");
  });
  it("takes locked money off both balances", async () => {
    const h = (n: number) => `0x${(n * CKB).toString(16)}`;
    answer({ list_channels: { channels: [
      { pubkey: "a", state: { state_name: "ChannelReady" }, local_balance: h(20), remote_balance: h(379), offered_tlc_balance: h(0), received_tlc_balance: h(5) },
      { pubkey: "b", state: { state_name: "Closed" }, local_balance: h(99), remote_balance: h(99), offered_tlc_balance: h(0), received_tlc_balance: h(0) },
    ] } });
    expect(await node.balances()).toEqual({ canReceive: 374 * CKB, held: 5 * CKB, spendable: 20 * CKB });
  });
});

describe("demo wallet", () => {
  const order = { id: "ord_1", status: "waiting", invoice: "fibt1", amount: 5 * CKB, hash: "0x1" } as OrderRow;
  const wallet = () => new DemoWallet(node, "/ip4/x", 20 * CKB);
  const code = (p: Promise<unknown>) => p.then(() => "sent", (e) => e.code);
  it("sends one payment for two clicks, and treats 'already exists' as sent", async () => {
    const sent = answer({ list_channels: { channels: [] } }), w = wallet();
    expect(await Promise.all([code(w.pay(order)), code(w.pay(order))])).toEqual(["sent", "sent"]);
    expect(sent.filter((s) => s.method === "send_payment")).toHaveLength(1);
    answer({ list_channels: { channels: [] }, send_payment: new Error("Payment session already exists") });
    expect(await code(w.pay(order))).toBe("sent");
  });
  it("says 'not sure' only when it isn't sure", async () => {
    answer({ list_channels: { channels: [] }, send_payment: "timeout" });
    expect(await code(wallet().pay(order))).toBe("demo_unknown");
    answer({ list_channels: { channels: [] }, send_payment: new Error("Failed to build route") });
    expect(await code(wallet().pay(order))).toBe("demo_failed");
    const sent = answer({ list_channels: "timeout" });
    expect(await code(wallet().pay(order))).toBe("demo_offline");
    expect(sent.some((s) => s.method === "send_payment")).toBe(false);
  });
  it("refuses big tickets, finished orders, and too much locked at once", async () => {
    answer({ list_channels: { channels: [{ pubkey: "a", state: { state_name: "ChannelReady" }, local_balance: "0x0", remote_balance: "0x0", offered_tlc_balance: `0x${(158 * CKB).toString(16)}`, received_tlc_balance: "0x0" }] } });
    expect(await code(wallet().pay({ ...order, amount: 21 * CKB }))).toBe("over_limit");
    expect(await code(wallet().pay({ ...order, status: "paid" }))).toBe("not_payable");
    expect(await code(wallet().pay(order))).toBe("demo_busy");
  });
});

describe("rate limit", () => {
  it("stops one visitor making endless orders", async () => {
    const s = setup(), api = buildApi(s.app), { event } = s.makeEvent();
    const tries = [];
    for (let i = 0; i < 21; i++) tries.push((await api.request(`/api/events/${event.slug}/orders`, { method: "POST", body: "{}" })).status);
    expect(tries.slice(0, 20).every((x) => x === 400)).toBe(true);
    expect(tries[20]).toBe(429);
  });
});
