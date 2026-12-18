import { describe, expect, it } from "vitest";
import { closeProblem, neverStarted, payOutcome, plainError, routeHops } from "../shared/walletpay.ts";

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
  it("calls a payment that threw failed only if the node never heard of it", () => {
    expect(neverStarted(true, "Payment session not found")).toBe(true);
    expect(neverStarted(true, "fetch failed")).toBe(false);
    expect(neverStarted(false, "Payment session not found")).toBe(false);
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
