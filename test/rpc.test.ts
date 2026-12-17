import { afterEach, describe, expect, it, vi } from "vitest";
import { Refused } from "../scripts/channel-step.ts";
// @ts-expect-error plain JavaScript helper used by the live scripts
import { rpc, URLS } from "../scripts/rpc.mjs";

describe("the start-up scripts' node calls", () => {
  afterEach(() => vi.unstubAllGlobals());
  const call = () => (rpc as (...a: unknown[]) => Promise<unknown>)((URLS as { guest: string }).guest, "open_channel", {}, "token");

  it("a node that says no is a refusal", async () => {
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ error: { message: "peer not ready" } })));
    await expect(call()).rejects.toBeInstanceOf(Refused);
  });

  it("no answer is not a refusal", async () => {
    vi.stubGlobal("fetch", async () => { throw new Error("timeout"); });
    const e = await call().then(() => null, (x: Error) => x);
    expect(e).toBeInstanceOf(Error);
    expect(e).not.toBeInstanceOf(Refused);
    expect(e?.message).toContain("open_channel on guest");
  });
});
