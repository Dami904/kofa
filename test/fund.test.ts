import { describe, expect, it } from "vitest";
import { FUND_MAX, FUND_MIN, fundProblem, sendOutcome } from "../shared/fund.ts";

const TO = "ckt1qzda0cr08m85hc8jlnfp3zer7xulejywt49kt2rr0vthywaa50xwsqgltddm0n3wmacrt5cu7w65gyfw4a78jlgd9eg8h";

describe("funding the browser wallet from another wallet", () => {
  it("sends only to a test network address", () => {
    expect(fundProblem(TO, 500)).toBeNull();
    expect(fundProblem(TO.replace("ckt1", "ckb1"), 500)).toMatch(/test network/);
    expect(fundProblem("", 500)).toMatch(/test network/);
  });
  it("sends enough for a channel, and never more than the cap", () => {
    expect(fundProblem(TO, FUND_MIN - 1)).toMatch(/at least/);
    expect(fundProblem(TO, Number.NaN)).toMatch(/at least/);
    expect(fundProblem(TO, FUND_MAX + 1)).toMatch(/at most/);
    expect(fundProblem(TO, FUND_MAX)).toBeNull();
  });
  it("calls a send failed only if the wallet never signed it", () => {
    expect(sendOutcome(false)).toBe("failed");
    expect(sendOutcome(true)).toBe("unknown");
  });
});

describe("sending from JoyID", () => {
  const steps = (over: Partial<{ sign: () => Promise<string>; broadcast: () => Promise<string> }> = {}) => {
    const log: string[] = [];
    return {
      log,
      s: {
        sign: over.sign ?? (async () => { log.push("sign"); return "0xhash"; }),
        save: (hash: string) => { log.push(`save ${hash}`); },
        broadcast: over.broadcast ?? (async () => { log.push("broadcast"); return "0xhash"; }),
      },
    };
  };
  it("saves the signed transaction's hash before sending it", async () => {
    const { runFund } = await import("../shared/fund.ts");
    const { s, log } = steps();
    expect(await runFund({ busy: false }, s)).toEqual({ step: "sent", hash: "0xhash" });
    expect(log).toEqual(["sign", "save 0xhash", "broadcast"]);
  });
  it("calls it failed only when JoyID never signed", async () => {
    const { runFund } = await import("../shared/fund.ts");
    const r = await runFund({ busy: false }, steps({ sign: async () => { throw new Error("user closed JoyID"); } }).s);
    expect(r).toMatchObject({ step: "failed" });
  });
  it("after signing, a lost answer is 'can't tell', and keeps the hash to check", async () => {
    const { runFund } = await import("../shared/fund.ts");
    const r = await runFund({ busy: false }, steps({ broadcast: async () => { throw new Error("timeout"); } }).s);
    expect(r).toMatchObject({ step: "unknown", hash: "0xhash" });
  });
  it("sends once, however many times the button is pressed", async () => {
    const { runFund } = await import("../shared/fund.ts");
    const lock = { busy: false };
    const { s, log } = steps();
    const [a, b] = await Promise.all([runFund(lock, s), runFund(lock, s)]);
    expect(log.filter((x) => x === "broadcast")).toHaveLength(1);
    expect([a, b]).toContainEqual({ step: "busy" });
    expect(lock.busy).toBe(false);
  });
});

describe("a send saved on this device, after a reload", () => {
  it("blocks sending again until the chain answers or the hold runs out", async () => {
    const { pendingState, PENDING_HOLD_MS } = await import("../shared/fund.ts");
    const p = { to: TO, hash: "0xhash", amount: 500, at: 1_000 };
    expect(pendingState(null, null, 5_000)).toBe("none");
    expect(pendingState(p, "committed", 5_000)).toBe("sent");
    expect(pendingState(p, "pending", 5_000)).toBe("waiting");
    expect(pendingState(p, "proposed", 5_000)).toBe("waiting");
    expect(pendingState(p, null, 5_000)).toBe("waiting"); // the node hasn't seen it yet: still can't tell
    expect(pendingState(p, "unknown", 1_000 + PENDING_HOLD_MS + 1)).toBe("dropped");
    expect(pendingState(p, "rejected", 5_000)).toBe("dropped");
    expect(pendingState(p, "pending", 1_000 + PENDING_HOLD_MS + 1)).toBe("waiting"); // seen on chain: never dropped
  });
});
