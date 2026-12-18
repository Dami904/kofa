import { describe, expect, it } from "vitest";
import { Watchdog } from "../server/alert.ts";
import { setup } from "./fake.ts";

function watched() {
  const s = setup(), sent: string[] = [];
  const dog = new Watchdog(s.app, async (t) => { sent.push(t); }, "Kofa test");
  return { ...s, sent, dog };
}

describe("alerts for whoever runs the site", () => {
  it("says nothing while all is well", async () => {
    const s = watched();
    s.makeEvent();
    await s.dog.check();
    expect(s.sent).toEqual([]);
  });
  it("reports a payment node that stays down, once, and again when it's back", async () => {
    const s = watched();
    s.fiber.offline = true;
    await s.dog.check();
    expect(s.sent).toEqual([]); // a blip isn't worth waking someone
    s.clock.add(3 * 60_000);
    await s.dog.check();
    s.clock.add(60_000);
    await s.dog.check();
    expect(s.sent).toHaveLength(1);
    expect(s.sent[0]).toMatch(/payment node hasn't answered/);
    s.fiber.offline = false;
    await s.dog.check();
    expect(s.sent[1]).toMatch(/answers again/);
  });
  it("reports money that needs a person, without anything private", async () => {
    const s = watched(), { event, gate } = s.makeEvent();
    const b = await s.buy(event.slug);
    s.fiber.offline = true;
    await s.app.scan(gate.key, b.code());
    s.clock.add(20 * 60_000);
    s.fiber.offline = false;
    s.fiber.loseAnswer.add("settle");
    s.fiber.loseAnswer.add("get");
    await s.dog.check();
    const text = s.sent.join("\n");
    expect(text).toMatch(/not collected for "Test Night"/);
    expect(text).not.toContain(b.o.hash);
    expect(text).not.toContain(b.ticket.id);
  });
  it("repeats a problem at most every 15 minutes", async () => {
    const s = watched();
    s.fiber.offline = true;
    for (let i = 0; i < 10; i++) { s.clock.add(60_000); await s.dog.check(); }
    expect(s.sent).toHaveLength(1);
    s.clock.add(16 * 60_000);
    await s.dog.check();
    expect(s.sent).toHaveLength(2);
  });
  it("a chat that can't be reached is tried again next round, and never stops the site", async () => {
    const s = setup(), sent: string[] = [];
    let fail = true;
    const dog = new Watchdog(s.app, async (t) => { if (fail) throw new Error("down"); sent.push(t); });
    s.fiber.offline = true;
    await dog.check();
    s.clock.add(3 * 60_000);
    await expect(dog.check()).resolves.toBeUndefined();
    fail = false;
    s.clock.add(60_000);
    await dog.check();
    expect(sent).toHaveLength(1);
  });
});
