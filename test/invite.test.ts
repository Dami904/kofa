import { describe, expect, it } from "vitest";
import { buildApi } from "../server/api.ts";
import { setup } from "./fake.ts";

process.env.LOG = "off";
const refused = (p: Promise<unknown>) => p.then(() => "allowed", (e) => e.code);

describe("invite codes: one ticket per code", () => {
  const invited = () => {
    const s = setup(), ev = s.makeEvent({ inviteOnly: true });
    const codes = s.app.addInvites(ev.event.id, 3);
    const order = (code: string | undefined, g = s.guest()) => s.app.createOrder(ev.event.slug, { pubkey: g.pubkey, hash: g.hash, device: g.device, invite: code });
    return { s, ev, codes, order };
  };

  it("an invite-only event sells nothing without a valid code", async () => {
    const { order } = invited();
    expect(await refused(order(undefined))).toBe("invite_needed");
    expect(await refused(order("KOFA-0000-0000"))).toBe("invite_bad");
  });
  it("a code buys one ticket, and can't be used by a second person", async () => {
    const { codes, order } = invited();
    expect(await refused(order(codes[0]))).toBe("allowed");
    expect(await refused(order(codes[0]))).toBe("invite_used");
    expect(await refused(order(codes[1]))).toBe("allowed");
  });
  it("two people racing on one code: only one gets it", async () => {
    const { codes, order } = invited();
    expect((await Promise.all([refused(order(codes[0])), refused(order(codes[0]))])).sort()).toEqual(["allowed", "invite_used"]);
  });
  it("a code whose order was never paid can be used again", async () => {
    const { s, codes, order } = invited();
    await order(codes[0]);
    s.clock.add(11 * 60_000); // past the 10 minutes to pay
    await s.app.tick();
    await s.app.tick();
    expect(await refused(order(codes[0]))).toBe("allowed");
  });
  it("retrying the same order with the same code is not a second use", async () => {
    const { s, codes, order } = invited(), g = s.guest();
    const a = await order(codes[0], g), b = await order(codes[0], g);
    expect(b.id).toBe(a.id);
  });
  it("a code only works for its own event", async () => {
    const { s, codes } = invited();
    const other = s.makeEvent({ inviteOnly: true }), g = s.guest();
    expect(await refused(s.app.createOrder(other.event.slug, { pubkey: g.pubkey, hash: g.hash, device: g.device, invite: codes[0] }))).toBe("invite_bad");
  });
  it("codes are stored only as fingerprints", () => {
    const { s, codes } = invited();
    const dump = JSON.stringify(s.db.prepare("select * from invites").all());
    for (const c of codes) expect(dump).not.toContain(c);
  });
  it("events without invites ignore codes", async () => {
    const s = setup(), { event } = s.makeEvent(), g = s.guest();
    expect(await refused(s.app.createOrder(event.slug, { pubkey: g.pubkey, hash: g.hash, device: g.device }))).toBe("allowed");
  });
  it("only the organizer's private link can make codes, and the count is capped", async () => {
    const s = setup(), { event, adminKey } = s.makeEvent({ inviteOnly: true }), api = buildApi(s.app);
    const post = (key: string, count: number) => api.request(`/api/events/${event.slug}/invites`, { method: "POST", headers: { "content-type": "application/json", "x-admin-key": key }, body: JSON.stringify({ count }) });
    expect((await post("wrong", 2)).status).toBe(403);
    expect((await post(adminKey, 501)).status).toBe(400);
    const r = await post(adminKey, 2);
    expect(r.status).toBe(200);
    expect(((await r.json()) as { codes: string[] }).codes).toHaveLength(2);
  });
  it("the event page says it's invite only, and shows nothing about the codes", async () => {
    const s = setup(), { event } = s.makeEvent({ inviteOnly: true });
    s.app.addInvites(event.id, 2);
    const v = (await (await buildApi(s.app).request(`/api/events/${event.slug}`)).json()) as Record<string, unknown>;
    expect(v.inviteOnly).toBe(true);
    expect(JSON.stringify(v)).not.toMatch(/KOFA-/);
  });
});
