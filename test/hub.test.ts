import http from "node:http";
import net from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { buildApi } from "../server/api.ts";
import { hubAddress, peerIdOf, proxyUpgrades } from "../server/hub.ts";
import { setup } from "./fake.ts";

const closers: (() => void)[] = [];
afterEach(() => { while (closers.length) closers.pop()!(); });
const listen = (s: net.Server) => new Promise<number>((r) => s.listen(0, "127.0.0.1", () => r((s.address() as net.AddressInfo).port)));

/** A stand-in for the hub node: records what arrives and answers "hub". */
async function fakeHub() {
  const got: Buffer[] = [];
  const s = net.createServer((c) => { c.on("data", (d: Buffer) => { got.push(Buffer.from(d)); c.write("hub"); }); });
  closers.push(() => s.close());
  return { port: await listen(s), got };
}
async function site(hubPort: number, max = 10, more: { perAddress?: number; idleMs?: number } = {}) {
  const s = http.createServer((_q, r) => r.end("page"));
  proxyUpgrades(s, { host: "127.0.0.1", port: hubPort }, { max, ...more });
  closers.push(() => { s.closeAllConnections(); s.close(); });
  return listen(s);
}
const upgrade = (port: number, headers: Record<string, string>) => new Promise<string>((resolve) => {
  const c = net.connect(port, "127.0.0.1", () => {
    c.write(`GET / HTTP/1.1\r\nHost: x\r\n${Object.entries(headers).map(([k, v]) => `${k}: ${v}\r\n`).join("")}\r\nhello`);
  });
  let out = "";
  c.on("data", (d) => { out += d; if (out.includes("hub") || out.includes("HTTP/1.1 4") || out.includes("HTTP/1.1 5")) { c.destroy(); resolve(out); } });
  c.on("close", () => resolve(out));
  closers.push(() => c.destroy());
});

/** Opens a WebSocket through the site and keeps it open; `closed` resolves when the site cuts it. */
const hold = (port: number) => new Promise<{ closed: Promise<void> }>((resolve) => {
  const c = net.connect(port, "127.0.0.1", () => c.write("GET / HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\nhello"));
  const closed = new Promise<void>((r) => c.on("close", () => r()));
  c.once("data", () => resolve({ closed }));
  closers.push(() => c.destroy());
});

describe("browsers reaching the hub node", () => {
  it("lets one address hold only a few connections, so one visitor can't use up the hub", async () => {
    const hub = await fakeHub(), port = await site(hub.port, 10, { perAddress: 2 });
    await hold(port); await hold(port);
    expect(await upgrade(port, { Upgrade: "websocket", Connection: "Upgrade" })).toMatch(/^HTTP\/1.1 429/);
  });
  it("closes a connection that has been quiet too long, freeing its place", async () => {
    const hub = await fakeHub(), port = await site(hub.port, 1, { idleMs: 150 });
    const { closed } = await hold(port);
    await closed;
    expect(await upgrade(port, { Upgrade: "websocket", Connection: "Upgrade" })).toContain("hub");
  });
  it("passes a WebSocket connection straight through to the hub, both ways", async () => {
    const hub = await fakeHub(), port = await site(hub.port);
    const out = await upgrade(port, { Upgrade: "websocket", Connection: "Upgrade" });
    expect(out).toContain("hub");
    const sent = Buffer.concat(hub.got).toString();
    expect(sent).toMatch(/^GET \/ HTTP\/1\.1\r\n/);
    expect(sent.toLowerCase()).toContain("upgrade: websocket");
    expect(sent).toContain("hello");
  });
  it("refuses other kinds of upgrade, and normal pages still work", async () => {
    const hub = await fakeHub(), port = await site(hub.port);
    expect(await upgrade(port, { Upgrade: "h2c", Connection: "Upgrade" })).toMatch(/^HTTP\/1\.1 400/);
    expect(hub.got).toHaveLength(0);
    expect(await (await fetch(`http://127.0.0.1:${port}/`)).text()).toBe("page");
  });
  it("caps how many browsers can hold a connection at once", async () => {
    const hub = await fakeHub(), port = await site(hub.port, 1);
    expect(await upgrade(port, { Upgrade: "websocket", Connection: "Upgrade" })).toContain("hub");
    expect(await upgrade(port, { Upgrade: "websocket", Connection: "Upgrade" })).toMatch(/^HTTP\/1\.1 503/);
  });
  it("says the hub is down instead of hanging", async () => {
    const port = await site(1);
    expect(await upgrade(port, { Upgrade: "websocket", Connection: "Upgrade" })).toMatch(/^HTTP\/1\.1 502/);
  });
  it("publishes the address browsers dial: secure WebSocket on the site's own name", () => {
    expect(hubAddress("kofa.example.app", "QmPeer")).toBe("/dns4/kofa.example.app/tcp/443/wss/p2p/QmPeer");
    expect(hubAddress("127.0.0.1:8787", "QmPeer")).toBe("/ip4/127.0.0.1/tcp/8787/ws/p2p/QmPeer");
    expect(hubAddress("localhost:8787", "QmPeer")).toBe("/dns4/localhost/tcp/8787/ws/p2p/QmPeer");
  });
  it("works out a node's p2p id the way Fiber does", () => {
    // Checked against our local hub node: its pubkey and the id it announced.
    expect(peerIdOf("032835cabdf812dff53cb099d0b5a007ea9ebd5b65fada5a959e6d1684b3e40825")).toBe("QmQB5RaBpjibSEdQQvqbmSSd9UXKiKtw3EXCeihR2HFcci");
  });
  it("tells browsers where the hub is, or that there is none", async () => {
    const s = setup();
    const none = buildApi(s.app);
    expect((await none.request("/api/hub")).status).toBe(404);
    const hint = { pubkey: "032835cabdf812dff53cb099d0b5a007ea9ebd5b65fada5a959e6d1684b3e40825", channel_outpoint: "0x5b04" + "00".repeat(34), fee_rate: "0x3e8", tlc_expiry_delta: "0xdbba00" };
    let hub: { pubkey: () => Promise<string>; host: string; hint?: () => Promise<typeof hint | null> } = { pubkey: async () => hint.pubkey, host: "kofa.example.app", hint: async () => hint };
    const r = await buildApi(s.app, { hub }).request("/api/hub");
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ pubkey: hint.pubkey, address: "/dns4/kofa.example.app/tcp/443/wss/p2p/QmQB5RaBpjibSEdQQvqbmSSd9UXKiKtw3EXCeihR2HFcci", minCkb: 300, minRusd: 10, hint });
    // Without a channel to the organizer yet, there is no hint, and the rest still answers.
    const byCoin = { ...hub, hint: async (a?: string) => (a === "RUSD" ? null : { pubkey: "03", channel_outpoint: "0xckb", fee_rate: "0x3e8", tlc_expiry_delta: "0x1" }) };
    const both = (await (await buildApi(s.app, { hub: byCoin }).request("/api/hub")).json()) as { hints: Record<string, { channel_outpoint: string } | null> };
    expect(both.hints.CKB?.channel_outpoint).toBe("0xckb");
    expect(both.hints.RUSD).toBeNull();
    hub = { ...hub, hint: async () => null };
    expect(((await (await buildApi(s.app, { hub }).request("/api/hub")).json()) as { hint: unknown }).hint).toBeNull();
  });
});
describe("the route hint", () => {
  it("names the hub's ready channel to the organizer, and nothing else", async () => {
    const { hintFrom, peerIdOf } = await import("../server/hub.ts");
    const org = "0290a5cb00" + "11".repeat(28), other = "0291a6576b" + "22".repeat(28);
    const ch = (pubkey: string, state = "ChannelReady", enabled = true) => ({ pubkey, state: { state_name: state }, enabled, channel_outpoint: "0x" + pubkey.slice(2, 10) + "00".repeat(32), tlc_fee_proportional_millionths: "0x3e8", tlc_expiry_delta: "0xdbba00" });
    const hub = "03" + "33".repeat(32);
    expect(hintFrom(hub, peerIdOf(org), [ch(other), ch(org, "ChannelReady", false), ch(org, "NegotiatingFunding")])).toBeNull();
    expect(hintFrom(hub, peerIdOf(org), [ch(other), ch(org)])).toEqual({ pubkey: hub, channel_outpoint: ch(org).channel_outpoint, fee_rate: "0x3e8", tlc_expiry_delta: "0xdbba00" });
  });
  it("names a channel in the right coin: a CKB payment never goes into an RUSD channel, or the other way round", async () => {
    const { hintFrom, peerIdOf } = await import("../server/hub.ts");
    const { RUSD } = await import("../shared/asset.ts");
    const org = "0290a5cb00" + "11".repeat(28), hub = "03" + "33".repeat(32);
    const ch = (id: string, udt: unknown) => ({ pubkey: org, state: { state_name: "ChannelReady" }, enabled: true, channel_outpoint: id, funding_udt_type_script: udt });
    const both = [ch("0xrusd", RUSD.script), ch("0xckb", null)];
    expect(hintFrom(hub, peerIdOf(org), both)?.channel_outpoint).toBe("0xckb");
    expect(hintFrom(hub, peerIdOf(org), both, "RUSD")?.channel_outpoint).toBe("0xrusd");
    expect(hintFrom(hub, peerIdOf(org), [ch("0xckb", null)], "RUSD")).toBeNull();
  });
});
describe("the test wallet sharing its node with the hub", () => {
  it("counts and watches only its own channel to the organizer, not guests' browser channels", async () => {
    const { DemoWallet } = await import("../server/demo.ts");
    const { FiberNode } = await import("../server/fiber.ts");
    const org = "0290a5cb00" + "11".repeat(28), guest = "029ff08b40" + "22".repeat(28);
    const node = new FiberNode("http://127.0.0.1:1");
    const ch = (pubkey: string, local: number) => ({ pubkey, channel_id: pubkey, state: { state_name: "ChannelReady" }, enabled: true, local_balance: String(local), remote_balance: "0", offered_tlc_balance: "0", received_tlc_balance: "0", funding_udt_type_script: null });
    node.channels = async () => [ch(org, 500), ch(guest, 7)] as never;
    let connects = 0;
    node.connect = async () => { connects++; };
    node.call = (async () => ({ peers: [{ pubkey: org }] })) as never; // the guest's browser is offline
    const w = new DemoWallet(node, `/ip4/127.0.0.1/tcp/8228/p2p/${peerIdOf(org)}`, 100);
    expect((await w.balances()).spendable).toBe(500);
    await w.keepConnected();
    expect(connects).toBe(0);
    expect(w.organizerPeer).toBe(peerIdOf(org));
  });
});
