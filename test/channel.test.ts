import { describe, expect, it } from "vitest";
import { channelStep, hostedDiskProblem, Refused, type Intent, type StepDeps } from "../scripts/channel-step.ts";

const CKB = 100_000_000n;
type Ch = { state: { state_name: string }; created_at?: string; failure_detail?: string };

function setup(o: { funded?: boolean; open?: "ok" | "lost" | "refused" } = {}) {
  const s = { now: 1_000_000_000, normal: [] as Ch[], pending: [] as Ch[], opens: 0, intent: null as Intent | null, open: o.open ?? "ok", said: [] as [string, string][] };
  const rich = o.funded === false ? 0n : 10_000n * CKB;
  const deps: StepDeps = {
    amount: 499n * CKB,
    now: () => s.now,
    sleep: async () => {},
    say: (what, _more, level = "info") => void s.said.push([what, level]),
    organizer: async () => ({ pubkey: "org", address: "a", onchain: rich }),
    guest: async () => ({ pubkey: "guest", address: "b", onchain: rich }),
    connect: async () => {},
    channels: async (pendingOnly) => (pendingOnly ? s.pending : s.normal),
    open: async () => {
      s.opens++;
      if (s.open === "refused") throw new Refused("peer not ready");
      if (s.open === "lost") throw new Error("timeout");
      return "0xtemp";
    },
    intent: {
      read: () => s.intent,
      create: (i) => { if (s.intent) return false; s.intent = i; return true; },
      update: (i) => void (s.intent = i),
      clear: () => void (s.intent = null),
    },
  };
  return { s, step: () => channelStep(deps) };
}

describe("opening the channel", () => {
  it("does nothing when a channel is ready", async () => {
    const t = setup();
    t.s.normal = [{ state: { state_name: "ChannelReady" } }];
    expect(await t.step()).toBe("ready");
    expect(t.s.opens).toBe(0);
  });

  it("waits for money first", async () => {
    const t = setup({ funded: false });
    expect(await t.step()).toBe("unfunded");
    expect(t.s.opens).toBe(0);
  });

  it("writes down that it is asking before it asks", async () => {
    const t = setup({ open: "lost" });
    expect(await t.step()).toBe("waiting");
    expect(t.s.intent).not.toBeNull();
  });

  it("never asks twice after a lost answer, even from a fresh start", async () => {
    const t = setup({ open: "lost" });
    await t.step();
    t.s.open = "ok";
    t.s.now += 60_000;
    expect(await t.step()).toBe("waiting");
    expect(t.s.opens).toBe(1);
  });

  it("counts an opening the normal list doesn't show yet", async () => {
    const t = setup();
    t.s.pending = [{ state: { state_name: "NegotiatingFunding" } }];
    expect(await t.step()).toBe("waiting");
    expect(t.s.opens).toBe(0);
  });

  it("shouts when our own opening has been stuck for ten minutes", async () => {
    const t = setup();
    await t.step();
    t.s.pending = [{ state: { state_name: "NegotiatingFunding" } }];
    t.s.now += 11 * 60_000;
    expect(await t.step()).toBe("waiting");
    expect(t.s.opens).toBe(1);
    expect(t.s.said).toContainEqual(["channel_open_stuck", "error"]);
  });

  it("tries again after a clear refusal", async () => {
    const t = setup({ open: "refused" });
    expect(await t.step()).toBe("refused");
    t.s.open = "ok";
    expect(await t.step()).toBe("opening");
    expect(t.s.opens).toBe(2);
    expect(t.s.said).toContainEqual(["channel_open_refused", "error"]);
  });

  it("tries again after the node reports the opening failed", async () => {
    const t = setup();
    await t.step();
    t.s.pending = [{ state: { state_name: "Closed" }, created_at: "0x" + (t.s.now + 5).toString(16), failure_detail: "no cells" }];
    expect(await t.step()).toBe("refused");
    expect(t.s.intent).toBeNull();
    expect(t.s.said).toContainEqual(["channel_open_failed", "error"]);
  });

  it("is not fooled by an old failure", async () => {
    const t = setup({ open: "lost" });
    await t.step();
    t.s.pending = [{ state: { state_name: "Closed" }, created_at: "0x1" }];
    expect(await t.step()).toBe("waiting");
    expect(t.s.intent).not.toBeNull();
  });

  it("gives up on a request the node never received, after ten minutes", async () => {
    const t = setup({ open: "lost" });
    await t.step();
    t.s.now += 11 * 60_000;
    expect(await t.step()).toBe("refused");
    expect(t.s.intent).toBeNull();
  });

  it("lets only one of two openers ask", async () => {
    const t = setup();
    await Promise.all([t.step(), t.step()]);
    expect(t.s.opens).toBe(1);
  });
});

describe("the hosted disk", () => {
  const data = { FIBER_HOME: "/data/fiber", DB_FILE: "/data/kofa.db" };
  it("is not needed on a PC", () => expect(hostedDiskProblem(data)).toBeNull());
  it("must be attached on Railway", () => expect(hostedDiskProblem({ ...data, RAILWAY_ENVIRONMENT_ID: "e" })).toMatch(/No volume is attached/));
  it("must hold both the node folders and the database", () => {
    expect(hostedDiskProblem({ ...data, RAILWAY_ENVIRONMENT_ID: "e", RAILWAY_VOLUME_MOUNT_PATH: "/data" })).toBeNull();
    expect(hostedDiskProblem({ ...data, RAILWAY_ENVIRONMENT_ID: "e", RAILWAY_VOLUME_MOUNT_PATH: "/other" })).toMatch(/volume/);
    expect(hostedDiskProblem({ FIBER_HOME: "/data/fiber", DB_FILE: "/database/kofa.db", RAILWAY_ENVIRONMENT_ID: "e", RAILWAY_VOLUME_MOUNT_PATH: "/data" })).toMatch(/volume/);
  });
});
