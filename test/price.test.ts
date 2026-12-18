import { describe, expect, it } from "vitest";
import { Prices } from "../server/price.ts";
import { currencyFor, localEstimate } from "../shared/money.ts";

process.env.LOG = "off";
const answer = (rates: Record<string, unknown>) => async (..._a: unknown[]) => new Response(JSON.stringify({ "nervos-network": { ...rates, last_updated_at: 1_797_600_000 } }));

describe("CKB prices for the local-money estimate", () => {
  it("asks once and shares the answer for 10 minutes", async () => {
    let t = 0, calls = 0;
    const p = new Prices(async (...a: unknown[]) => { calls++; return answer({ usd: 0.0014, ngn: 1.9 })(...a); }, () => t);
    expect((await p.get())?.perCkb).toEqual({ usd: 0.0014, ngn: 1.9 });
    t += 9 * 60_000; await p.get();
    expect(calls).toBe(1);
    t += 2 * 60_000; await p.get();
    expect(calls).toBe(2);
  });
  it("keeps the last good price when the source fails, and has none before the first", async () => {
    let t = 0, fail = true;
    const p = new Prices(async (...a: unknown[]) => { if (fail) throw new Error("timeout"); return answer({ usd: 0.0014 })(...a); }, () => t);
    expect(await p.get()).toBeNull();
    fail = false; t += 11 * 60_000;
    const good = await p.get();
    fail = true; t += 11 * 60_000;
    expect(await p.get()).toEqual(good);
  });
  it("never shows a rate that isn't a positive number", async () => {
    const p = new Prices(answer({ usd: -1, ngn: "lots", eur: 0, kes: 0.17 }), () => 0);
    expect((await p.get())?.perCkb).toEqual({ kes: 0.17 });
    const none = new Prices(answer({ usd: "x" }), () => 0);
    expect(await none.get()).toBeNull();
  });
});

describe("showing it", () => {
  it("picks the currency from where the browser says it is, and falls back to dollars", () => {
    expect(currencyFor("en-NG")).toBe("ngn");
    expect(currencyFor("sw-KE")).toBe("kes");
    expect(currencyFor("en-GH")).toBe("ghs");
    expect(currencyFor("fr-FR")).toBe("eur");
    expect(currencyFor("en")).toBe("usd");
  });
  it("formats the estimate in that money", () => {
    expect(localEstimate(10, 1.88, "ngn", "en-NG")).toMatch(/₦\s?18\.80/);
    expect(localEstimate(10, 0.0013616, "usd", "en-US")).toBe("$0.014");
  });
});
