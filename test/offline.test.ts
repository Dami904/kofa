import crypto from "node:crypto";
import { describe, expect, it } from "vitest";
import { buildApi } from "../server/api.ts";
import { checkOffline, packKey } from "../shared/offline.ts";
import { gateCode, ticketKeys } from "../shared/ticket.ts";
import { CKB, setup } from "./fake.ts";

async function gateWithPack(mode: "door" | "now" = "door") {
  const s = setup(), { event, gate } = s.makeEvent({ mode, capacity: 10 });
  const a = await s.buy(event.slug), b = await s.buy(event.slug);
  const pack = s.app.gatePack(gate.key);
  return { ...s, event, gate, a, b, pack };
}

describe("the gate without a connection", () => {
  it("lets a real ticket in on the phone, once", async () => {
    const s = await gateWithPack(), here = new Set<string>();
    const r = checkOffline(s.pack, s.a.code(), s.clock.now(), here);
    expect(r).toEqual({ ok: true, ticketId: s.a.ticket.id });
    here.add(s.a.ticket.id);
    expect(checkOffline(s.pack, s.a.code(), s.clock.now(), here)).toMatchObject({ ok: false, reason: "already_used" });
  });
  it("refuses fakes, screenshots and wrong payments with no connection", async () => {
    const s = await gateWithPack(), none = new Set<string>();
    const stranger = ticketKeys(crypto.randomBytes(32));
    expect(checkOffline(s.pack, gateCode(s.a.ticket.id, stranger.signKey, s.a.g.secret, s.clock.now()), s.clock.now(), none)).toMatchObject({ reason: "bad_signature" });
    expect(checkOffline(s.pack, gateCode(s.a.ticket.id, s.a.g.signKey, stranger.secret, s.clock.now()), s.clock.now(), none)).toMatchObject({ reason: "wrong_secret" });
    expect(checkOffline(s.pack, gateCode(s.a.ticket.id, s.a.g.signKey, null, s.clock.now()), s.clock.now(), none)).toMatchObject({ reason: "no_secret" });
    const old = s.a.code();
    expect(checkOffline(s.pack, old, s.clock.now() + 5 * 60_000, none)).toMatchObject({ reason: "stale" });
    expect(checkOffline(s.pack, "hello", s.clock.now(), none)).toMatchObject({ reason: "not_a_ticket" });
  });
  it("knows tickets used before the list was saved", async () => {
    const s = await gateWithPack();
    await s.app.scan(s.gate.key, s.a.code());
    const pack = s.app.gatePack(s.gate.key);
    expect(checkOffline(pack, s.a.code(), s.clock.now(), new Set())).toMatchObject({ reason: "already_used" });
  });
  it("only lists this event's tickets, by fingerprint, with nothing about guests or money", async () => {
    const s = await gateWithPack(), other = s.makeEvent(), c = await s.buy(other.event.slug);
    const text = JSON.stringify(s.app.gatePack(s.gate.key));
    expect(text).not.toContain(s.a.ticket.id);
    expect(text).not.toContain(c.ticket.id);
    expect(Object.keys(s.app.gatePack(s.gate.key).tickets)).toEqual(expect.arrayContaining([packKey(s.a.ticket.id), packKey(s.b.ticket.id)]));
    expect(Object.keys(s.app.gatePack(s.gate.key).tickets)).not.toContain(packKey(c.ticket.id));
    expect(text).not.toMatch(/amount|secret|device|title/);
  });
  it("sends offline check-ins later, and the organizer is paid", async () => {
    const s = await gateWithPack(), code = s.a.code(), at = s.clock.now();
    s.clock.add(40 * 60_000); // back online 40 minutes later: the QR was fresh when it was scanned
    const r = await s.app.scan(s.gate.key, code, undefined, at);
    expect(r.result).toBe("ok");
    expect(s.app.ticket(s.a.ticket.id).ticket.used_at).toBe(at);
    await s.app.tick();
    expect(s.app.payable(s.event.id)).toBe(5 * CKB);
  });
  it("a ticket let in by two offline gates is caught when they sync", async () => {
    const s = await gateWithPack(), code = s.a.code(), at = s.clock.now();
    const second = s.app.addGateKey(s.event.id, "Side door");
    s.clock.add(10 * 60_000);
    expect((await s.app.scan(s.gate.key, code, undefined, at)).result).toBe("ok");
    expect((await s.app.scan(second.key, code, undefined, at + 1000)).result).toBe("used");
  });
  it("won't take an offline check-in that is too old, or from the future", async () => {
    const s = await gateWithPack(), code = s.a.code(), at = s.clock.now();
    s.clock.add(7 * 3_600_000);
    expect((await s.app.scan(s.gate.key, code, undefined, at)).result).toBe("invalid");
    expect((await s.app.scan(s.gate.key, code, undefined, s.clock.now() + 3_600_000)).result).toBe("invalid");
  });
  it("only a working gate link gets the list", async () => {
    const s = await gateWithPack(), api = buildApi(s.app);
    expect((await api.request("/api/gate/pack", { headers: { "x-gate-key": "x".repeat(43) } })).status).toBe(403);
    expect((await api.request("/api/gate/pack", { headers: { "x-gate-key": s.gate.key } })).status).toBe(200);
    s.app.revokeGateKey(s.event.id, s.gate.id);
    expect((await api.request("/api/gate/pack", { headers: { "x-gate-key": s.gate.key } })).status).toBe(403);
  });
});
