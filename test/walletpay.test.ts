import { describe, expect, it } from "vitest";
import { closeProblem, payOutcome, plainError, routeHops } from "../shared/walletpay.ts";

describe("the browser wallet's payment outcome", () => {
  it("calls a payment failed only when Fiber says Failed", () => {
    expect(payOutcome("Failed", 0, "boom")).toEqual({ ok: false, error: "boom" });
    expect(payOutcome("Created", 39)).toBeNull();
    expect(payOutcome("Inflight", 0)).toBeNull();
  });
  it("counts a held payment as locked only after a few looks", () => {
    expect(payOutcome("Inflight", 2)).toBeNull();
    expect(payOutcome("Inflight", 3)).toEqual({ ok: true, status: "locked" });
    expect(payOutcome("Success", 0)).toEqual({ ok: true, status: "paid" });
  });
});

describe("closing the wallet's channel", () => {
  it("is refused while money is locked or a payment is on its way", () => {
    expect(closeProblem(7, 0)).toMatch(/locked/);
    expect(closeProblem(0, 1)).toMatch(/on its way/);
    expect(closeProblem(0, 0)).toBeNull();
  });
});

describe("the route through the hub", () => {
  it("names both channels, and leaves routing to Fiber when it can't", () => {
    expect(routeHops("hub", "org", "c1", "c2")).toEqual([{ pubkey: "hub", channel_outpoint: "c1" }, { pubkey: "org", channel_outpoint: "c2" }]);
    expect(routeHops("hub", "hub", "c1", "c2")).toBeNull();
    expect(routeHops("hub", "org", undefined, "c2")).toBeNull();
    expect(routeHops("hub", "org", "c1", undefined)).toBeNull();
  });
  it("keeps Fiber's error text readable, without hiding other errors behind 'not enough'", () => {
    expect(plainError(new Error("PathFind error: no path found"))).toMatch(/No route/);
    expect(plainError(new Error("Insufficient balance: max outbound liquidity"))).toMatch(/Not enough/);
    expect(plainError(new Error('ErrorObject { message: "channel balance is low elsewhere" }'))).toBe("channel balance is low elsewhere");
  });
});

describe("paying in the right coin", () => {
  it("reads the coin from the invoice", async () => {
    const { invoiceAsset } = await import("../shared/walletpay.ts");
    const { RUSD } = await import("../shared/asset.ts");
    expect(invoiceAsset([{}, { udt_script: RUSD.molecule }])).toBe("RUSD");
    expect(invoiceAsset([{}])).toBe("CKB");
    expect(invoiceAsset([{ udt_script: "0x1234" }])).toBeNull();
  });
  it("uses only a ready channel in the invoice's coin", async () => {
    const { channelIn } = await import("../shared/walletpay.ts");
    const { RUSD } = await import("../shared/asset.ts");
    const ch = (id: string, udt: typeof RUSD.script | null, state = "ChannelReady") => ({ channel_outpoint: id, funding_udt_type_script: udt, state: { state_name: state } });
    const mine = [ch("rusd", RUSD.script), ch("ckb-old", null, "NegotiatingFunding"), ch("ckb", null)];
    expect(channelIn(mine, "CKB")?.channel_outpoint).toBe("ckb");
    expect(channelIn(mine, "RUSD")?.channel_outpoint).toBe("rusd");
    expect(channelIn([ch("ckb", null)], "RUSD")).toBeUndefined();
  });
  it("reads a token amount from its cell", async () => {
    const { udtAmount } = await import("../shared/walletpay.ts");
    expect(udtAmount("0x00ca9a3b000000000000000000000000")).toBe(1_000_000_000n);
    expect(udtAmount("0x" + "ff".repeat(16))).toBe(2n ** 128n - 1n);
    expect(udtAmount("0x")).toBe(0n);
  });
});

describe("after sending a payment threw", () => {
  it("calls it failed when nothing was handed to the node, or the node plainly refused it", async () => {
    const { afterSendError } = await import("../shared/walletpay.ts");
    expect(afterSendError(false, "fetch failed")).toBe("failed"); // the route was never built: nothing sent
    expect(afterSendError(true, "Insufficient balance: max outbound liquidity")).toBe("failed");
    expect(afterSendError(true, "Failed to build route")).toBe("failed");
  });
  it("keeps checking when the payment was handed over and the answer is unclear", async () => {
    const { afterSendError } = await import("../shared/walletpay.ts");
    expect(afterSendError(true, "timeout")).toBe("check");
    expect(afterSendError(true, "Payment session already exists")).toBe("check");
    expect(afterSendError(true, "Payment session not found")).toBe("check");
  });
});

describe("waiting for the route on a new wallet", () => {
  const noPath = () => new Error("Network Graph error: PathFind error: no path found");
  it("tries again only while the map is still filling in, then gives up", async () => {
    const { routeWithRetry } = await import("../shared/walletpay.ts");
    let calls = 0;
    const waits: number[] = [];
    await expect(routeWithRetry(async () => { calls++; throw noPath(); }, async (ms) => { waits.push(ms); if (waits.length > 10) throw new Error("retried without end"); }, 3, 10)).rejects.toThrow(/no path/);
    expect(calls).toBe(3);
    expect(waits).toEqual([10, 10]);
  });
  it("never retries any other error", async () => {
    const { routeWithRetry } = await import("../shared/walletpay.ts");
    let calls = 0;
    await expect(routeWithRetry(async () => { calls++; throw new Error("channel disabled"); }, async () => {}, 5, 1)).rejects.toThrow(/disabled/);
    expect(calls).toBe(1);
  });
  it("returns the route once it is found", async () => {
    const { routeWithRetry } = await import("../shared/walletpay.ts");
    let calls = 0;
    expect(await routeWithRetry(async () => { if (++calls < 3) throw noPath(); return "route"; }, async () => {}, 8, 1)).toBe("route");
    expect(calls).toBe(3);
  });
});
