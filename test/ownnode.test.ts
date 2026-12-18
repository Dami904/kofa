import crypto from "node:crypto";
import { describe, expect, it } from "vitest";
import { buildApi } from "../server/api.ts";
import { FiberNode, FiberRefused } from "../server/fiber.ts";
import { checkNodeUrl, fencedFetch, isPrivateAddress, vetResolved, openToken, probeNode, sealToken } from "../server/ownnode.ts";
import { CKB, FakeFiber, setup } from "./fake.ts";
import { Kofa } from "../server/core.ts";

process.env.LOG = "off";
const refused = (p: Promise<unknown>) => p.then(() => "allowed", (e) => e.code);
const KEY = crypto.randomBytes(32);

describe("checking a node address before Kofa's server calls it", () => {
  it("accepts a plain https address", () => {
    expect(checkNodeUrl("https://fiber.example.com:8227", false)).toBe("https://fiber.example.com:8227/");
  });
  it.each([
    ["http://fiber.example.com", "https"],
    ["ftp://fiber.example.com", "https"],
    ["https://user:pass@fiber.example.com", "password"],
    ["not a url", "address"],
    ["https://127.0.0.1:8227", "private"],
    ["https://10.1.2.3", "private"],
    ["https://169.254.169.254/latest", "private"],
    ["https://[::1]:8227", "private"],
    ["https://[::ffff:192.168.0.1]", "private"],
    ["https://localhost:8227", "private"],
    ["https://localhost.:8227", "private"],
    ["https://node.localhost", "private"],
  ])("refuses %s", (url, why) => {
    expect(() => checkNodeUrl(url, false)).toThrow(new RegExp(why, "i"));
  });
  it("allows a local node only when the site is set up for local testing", () => {
    expect(checkNodeUrl("http://127.0.0.1:8237", true)).toBe("http://127.0.0.1:8237/");
  });
  it("knows which addresses are Kofa's own network", () => {
    for (const a of ["127.0.0.1", "10.0.0.1", "172.20.1.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "fd00::1", "fe80::1", "::ffff:10.0.0.1", "::"]) expect(isPrivateAddress(a), a).toBe(true);
    for (const a of ["8.8.8.8", "1.1.1.1", "2606:4700::1111", "172.32.0.1"]) expect(isPrivateAddress(a), a).toBe(false);
  });
});

describe("the fenced connection", () => {
  it("won't connect to a private address, whether written as numbers or reached through a name", async () => {
    for (const url of ["http://127.0.0.1:1/", "http://[::1]:1/", "http://10.0.0.1:1/", "http://192.168.1.1:1/"])
      await expect(fencedFetch(false)(url, { method: "POST" }), url).rejects.toThrow(/refused private address/);
  });
});

describe("checking where a name really leads", () => {
  it("refuses a name if any of its addresses is private, even mixed with public ones", () => {
    expect(vetResolved("a.example", [{ address: "10.0.0.5" }], false)).toMatchObject({ code: "EPRIVATE" });
    expect(vetResolved("a.example", [{ address: "::ffff:7f00:1" }], false)).toMatchObject({ code: "EPRIVATE" });
    expect(vetResolved("a.example", [{ address: "8.8.8.8" }, { address: "127.0.0.1" }], false)).toMatchObject({ code: "EPRIVATE" });
    expect(vetResolved("a.example", [{ address: "8.8.8.8" }, { address: "2606:4700::1111" }], false)).toBeNull();
    expect(vetResolved("a.example", [{ address: "127.0.0.1" }], true)).toBeNull();
  });
  it("refuses localhost written with a trailing dot when calling", async () => {
    await expect(fencedFetch(false)("http://localhost.:1/", { method: "POST" })).rejects.toThrow(/private/);
  });
});

describe("testing the token an organizer gives Kofa", () => {
  const node = (allowed: string[]) => async (method: string) => {
    if (!allowed.includes(method)) throw new FiberRefused(`${method}: Unauthorized`);
    if (method === "send_payment") throw new FiberRefused(`${method}: Invalid invoice`);
    if (method === "list_channels") return { channels: [] };
    throw new FiberRefused(`${method}: invoice not found`);
  };
  it("accepts a token that can handle invoices and read channels, and can't send", async () => {
    expect(await probeNode(node(["get_invoice", "cancel_invoice", "list_channels"]))).toBe("ok");
  });
  it("refuses a token that could send money from the organizer's node", async () => {
    expect(await probeNode(node(["get_invoice", "cancel_invoice", "list_channels", "send_payment"]))).toBe("too_powerful");
  });
  it("refuses a token that could open or close channels, or back up the node", async () => {
    for (const m of ["open_channel", "shutdown_channel", "backup"]) expect(await probeNode(node(["get_invoice", "cancel_invoice", "list_channels", m])), m).toBe("too_powerful");
  });
  it("refuses a token that can't handle invoices or read channels", async () => {
    expect(await probeNode(node(["cancel_invoice", "list_channels"]))).toBe("needs_invoices");
    expect(await probeNode(node(["get_invoice", "list_channels"]))).toBe("needs_invoices");
    expect(await probeNode(node(["get_invoice", "cancel_invoice"]))).toBe("needs_channels");
  });
  it("says so when the node doesn't answer", async () => {
    expect(await probeNode(async () => { throw new Error("connect ECONNREFUSED"); })).toBe("unreachable");
  });
});

describe("storing the token", () => {
  it("is sealed, and opens only with the same key", () => {
    const sealed = sealToken("secret-token", KEY);
    expect(sealed).not.toContain("secret-token");
    expect(openToken(sealed, KEY)).toBe("secret-token");
    expect(() => openToken(sealed, crypto.randomBytes(32))).toThrow();
    const bad = Buffer.from(sealed, "base64"); bad[bad.length - 1] ^= 1;
    expect(() => openToken(bad.toString("base64"), KEY)).toThrow();
  });
});

describe("an event paid to the organizer's own node", () => {
  const ownSetup = () => {
    const s = setup(), own = new FakeFiber(s.clock.now);
    let token = "";
    s.app.ownNodeKey = KEY;
    s.app.connect = (_url, t) => { token = t; return own; };
    const ev = s.makeEvent({ node: { url: "https://fiber.example.com/", token: "their-token" } });
    return { ...s, own, ev, token: () => token };
  };
  it("makes, checks and collects every invoice on their node, never on Kofa's", async () => {
    const s = ownSetup();
    const { o, ticket, code } = await (async () => {
      const g = s.guest(), o = await s.order(s.ev.event.slug, g);
      expect(s.token()).toBe("their-token");
      s.own.pay(o.hash);
      await s.app.tick();
      const ticket = s.app.ticketForOrder(o.id)!;
      const { gateCode } = await import("../shared/ticket.ts");
      return { o, ticket, code: () => gateCode(ticket.id, g.signKey, g.secret, s.clock.now()) };
    })();
    expect(ticket.status).toBe("valid");
    expect(await s.fiber.getInvoice(o.hash)).toBeNull();
    await s.app.scan(s.ev.gate.key, code());
    await s.app.tick();
    expect(s.own.earned).toBe(5 * CKB);
    expect(s.fiber.earned).toBe(0);
    expect(s.app.payable(s.ev.event.id)).toBe(0); // collected on their node, so not Kofa's to pay out again
  });
  it("Kofa holds none of it, so there is nothing to withdraw", async () => {
    const s = ownSetup();
    expect(s.app.payable(s.ev.event.id)).toBe(0);
    expect(await refused(s.app.withdraw(s.ev.event.id, "fibt1x"))).toBe("own_node");
  });
  it("the token never appears in any answer, and the stored copy is sealed", async () => {
    const s = ownSetup(), api = buildApi(s.app);
    const pub = await (await api.request(`/api/events/${s.ev.event.slug}`)).text();
    const admin = await (await api.request(`/api/events/${s.ev.event.slug}/admin`, { headers: { "x-admin-key": s.ev.adminKey } })).text();
    for (const t of [pub, admin]) expect(t).not.toContain("their-token");
    expect(JSON.parse(pub).ownNode).toBe(true);
    expect(JSON.parse(admin).ownNodeHost).toBe("fiber.example.com");
    const row = s.db.prepare("select node_token from events where id = ?").get(s.ev.event.id) as { node_token: string };
    expect(row.node_token).not.toContain("their-token");
  });
  it("is switched off when the site has no key to seal tokens with", () => {
    const s = setup();
    expect(() => s.makeEvent({ node: { url: "https://fiber.example.com/", token: "t" } })).toThrow(/switched off/);
  });
  it("tests the token before saving the event, and refuses one that could send money", async () => {
    const s = setup();
    s.app.ownNodeKey = KEY;
    const answering = (canSend: boolean) => (async (_u: string, init: RequestInit) => {
      const { method } = JSON.parse(String(init.body)) as { method: string };
      const risky = ["send_payment", "send_payment_with_router", "open_channel", "shutdown_channel", "update_channel", "backup", "disconnect_peer"].includes(method);
      const error = risky ? (canSend ? "Invalid invoice" : "Unauthorized") : method === "list_channels" ? null : "invoice not found";
      return new Response(JSON.stringify(error ? { id: 1, jsonrpc: "2.0", error: { code: -1, message: error } } : { id: 1, jsonrpc: "2.0", result: { channels: [] } }));
    }) as unknown as typeof fetch;
    s.app.connect = (url, token) => new FiberNode(url, token, answering(true));
    expect(await refused(s.app.checkOwnNode("https://fiber.example.com", "token-1234"))).toBe("bad_node");
    s.app.connect = (url, token) => new FiberNode(url, token, answering(false));
    expect(await refused(s.app.checkOwnNode("https://fiber.example.com", "token-1234"))).toBe("allowed");
  });
  it("if the server can't open the token, the node counts as unreachable: guests still get in, buyers are told it's offline", async () => {
    const s = setup(), own = new FakeFiber(s.clock.now);
    s.app.ownNodeKey = KEY;
    s.app.connect = () => own;
    const ev = s.makeEvent({ node: { url: "https://fiber.example.com/", token: "their-token" } });
    const g = s.guest(), o = await s.order(ev.event.slug, g);
    own.pay(o.hash);
    await s.app.tick();
    const t = s.app.ticketForOrder(o.id)!;
    const later = new Kofa(s.db, s.fiber, s.clock.now); // restarted without OWN_NODE_KEY
    const { gateCode } = await import("../shared/ticket.ts");
    const r = await later.scan(ev.gate.key, gateCode(t.id, g.signKey, g.secret, s.clock.now()));
    expect(r).toMatchObject({ result: "ok" });
    expect(await refused(later.createOrder(ev.event.slug, { pubkey: s.guest().pubkey, hash: s.guest().hash, device: "another-device-123" }))).toBe("node_offline");
    await later.tick(); // the watcher waits instead of failing
    expect(later.order(o.id).status).toBe("collecting");
  });
});
