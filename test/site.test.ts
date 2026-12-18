import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { buildApi } from "../server/api.ts";
import { buildSite, FUND_CSP, walletCsp } from "../server/site.ts";
import { setup } from "./fake.ts";

describe("the website", () => {
  let site: ReturnType<typeof buildSite>, dist: string;
  beforeAll(() => {
    dist = fs.mkdtempSync(path.join(os.tmpdir(), "kofa-dist-"));
    fs.mkdirSync(path.join(dist, "assets"));
    fs.writeFileSync(path.join(dist, "index.html"), `<title>Kofa</title><meta name="description" content="x" />`);
    fs.writeFileSync(path.join(dist, "assets/app-1.js"), "1");
    site = buildSite(buildApi(setup().app), dist);
  });

  it("opens every page address, so a shared link or a refresh works", async () => {
    for (const p of ["/", "/e/some-event", "/t/tkt_x", "/gate", "/manage/x"]) {
      const r = await site.request(p);
      expect(r.status).toBe(200);
      expect(await r.text()).toContain("Kofa");
      expect(r.headers.get("cache-control")).toBe("no-cache");
    }
  });
  it("serves the browser wallet page isolated, with just the extra rights the Fiber engine needs", async () => {
    const r = await site.request("/wallet");
    expect(r.status).toBe(200);
    expect(r.headers.get("cross-origin-opener-policy")).toBe("same-origin");
    expect(r.headers.get("cross-origin-embedder-policy")).toBe("require-corp");
    const csp = r.headers.get("content-security-policy")!;
    expect(csp).toContain("'wasm-unsafe-eval'");
    expect(csp).toContain("worker-src 'self' blob:");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).not.toContain("unsafe-inline");
    // Every other page keeps the strict policy and no isolation.
    const home = await site.request("/");
    expect(home.headers.get("cross-origin-embedder-policy")).toBeNull();
    expect(home.headers.get("content-security-policy")).not.toContain("wasm");
    const asset = await site.request("/assets/app-1.js");
    expect(asset.headers.get("cross-origin-resource-policy")).toBe("same-origin");
  });
  it("serves the funding page not isolated, allowed to reach only the CKB test network and JoyID's service", async () => {
    const r = await site.request("/fund?to=ckt1x");
    expect(r.status).toBe(200);
    expect(r.headers.get("cross-origin-opener-policy")).toBeNull();
    expect(r.headers.get("content-security-policy")).toBe(FUND_CSP);
    expect(FUND_CSP).not.toMatch(/script-src|unsafe/);
    expect((await site.request("/")).headers.get("content-security-policy")).not.toContain("joyid");
    expect((await site.request("/")).headers.get("content-security-policy")).not.toContain("cota");
  });
  it("vercel.json gives the wallet page the same headers as the server", () => {
    const v = JSON.parse(fs.readFileSync("vercel.json", "utf8")) as { routes: { src?: string; headers?: Record<string, string> }[] };
    const w = v.routes.find((r) => r.src === "/wallet")!;
    expect(w.headers!["cross-origin-embedder-policy"]).toBe("require-corp");
    expect(w.headers!["cross-origin-opener-policy"]).toBe("same-origin");
    // Vercel can't pass WebSockets on, so there the wallet dials the backend's own address.
    expect(w.headers!["content-security-policy"]).toBe(walletCsp("wss://kofa-api-production.up.railway.app"));
    expect(v.routes.some((r) => r.src?.includes("wallet") && (r as { dest?: string }).dest === "/index.html")).toBe(true);
    // The funding page gets its own wider policy, and no isolation, so JoyID's window can report back.
    const f = v.routes.find((r) => r.src === "/fund")!;
    expect(f.headers!["content-security-policy"]).toBe(FUND_CSP);
    expect(f.headers!["cross-origin-opener-policy"]).toBeUndefined();
  });
  it("gives a shared event link its own title and picture, safely", async () => {
    const s = setup(), { event } = s.makeEvent({ title: `Jazz "$&" <script>alert(1)</script>`, venue: "Freedom Park" });
    const at = (p: string, trustProxy = true) => buildSite(buildApi(s.app), dist, { app: s.app, trustProxy }).request(p, { headers: { host: "kofa.example", "x-forwarded-proto": "https" } });
    const r = await at(`/e/${event.slug}`), html = await r.text();
    expect(r.status).toBe(200);
    expect(html).toContain("<title>Jazz &quot;$&amp;&quot; &lt;script&gt;alert(1)&lt;/script&gt; · Kofa</title>");
    expect(html).toContain('property="og:title" content="Jazz &quot;$&amp;&quot;');
    expect(html).toContain('content="https://kofa.example/og.png"');
    expect(html).toContain("Freedom Park");
    expect(html).not.toContain("<script>alert");
    expect(await (await at(`/e/${event.slug}`, false)).text()).toContain('content="http://kofa.example/og.png"');
  });
  it("asks search engines to stay out of private pages", async () => {
    fs.copyFileSync(path.join(import.meta.dirname, "../web/public/robots.txt"), path.join(dist, "robots.txt"));
    const r = await site.request("/robots.txt"), lines = (await r.text()).split(/\r?\n/);
    expect(r.status).toBe(200);
    for (const p of ["/api/", "/gate", "/manage/", "/pay/", "/t/", "/tickets"]) expect(lines).toContain(`Disallow: ${p}`);
  });
  it("serves the agent files as files, not as the app", async () => {
    fs.mkdirSync(path.join(dist, ".well-known"), { recursive: true });
    for (const f of [".well-known/agent.json", "skill.md"]) fs.copyFileSync(path.join(import.meta.dirname, "../web/public", f), path.join(dist, f));
    const card = await site.request("/.well-known/agent.json");
    expect(card.status).toBe(200);
    expect(((await card.json()) as { skill: string }).skill).toBe("/skill.md");
    const skill = await site.request("/skill.md");
    expect(skill.status).toBe(200);
    expect(await skill.text()).toContain("POST /api/events/{slug}/buy");
  });
  it("doesn't mistake a database fault for a missing event", async () => {
    const s = setup(), { event } = s.makeEvent(), lines: string[] = [];
    const spy = vi.spyOn(console, "error").mockImplementation((x) => void lines.push(String(x)));
    vi.spyOn(s.app, "event").mockImplementation(() => { throw new Error("database is locked"); });
    process.env.LOG = "on";
    try {
      const r = await buildSite(buildApi(s.app), dist, { app: s.app }).request(`/e/${event.slug}`);
      expect(r.status).toBe(200);
      expect(lines.join()).toContain("database is locked");
    } finally {
      process.env.LOG = "off";
      spy.mockRestore();
    }
  });
  it("stops advertising an event the site has taken down", async () => {
    const s = setup(), { event } = s.makeEvent({ title: "Nasty Night" });
    s.app.hide(event.slug);
    const r = await buildSite(buildApi(s.app), dist, { app: s.app }).request(`/e/${event.slug}`);
    expect(await r.text()).not.toContain("Nasty Night");
  });
  it("says 'not found' to robots and link previews for addresses that don't exist", async () => {
    const s = setup(), full = buildSite(buildApi(s.app), dist, { app: s.app });
    for (const p of ["/nope", "/e/no-such-event"]) {
      const r = await full.request(p);
      expect(r.status).toBe(404);
      expect(await r.text()).toContain("Kofa"); // people still get the page that explains it
    }
    for (const p of ["/", "/how", "/record", "/new", "/tickets", "/gate", "/t/x", "/pay/x", "/manage/x"]) expect((await full.request(p)).status).toBe(200);
  });
  it("serves files for a long time, and says so when one is missing", async () => {
    expect((await site.request("/assets/app-1.js")).headers.get("cache-control")).toContain("immutable");
    expect((await site.request("/assets/gone.js")).status).toBe(404);
  });
  it("keeps API answers as API answers", async () => {
    const r = await site.request("/api/nothing");
    expect(r.status).toBe(404);
    expect(await r.json()).toMatchObject({ error: "not_found" });
  });
  it("blocks outside scripts, framing and leaking private links to other sites", async () => {
    for (const p of ["/", "/api/events"]) {
      const h = (await site.request(p)).headers;
      expect(h.get("content-security-policy")).toContain("default-src 'self'");
      expect(h.get("content-security-policy")).toContain("frame-ancestors 'none'");
      expect(h.get("referrer-policy")).toBe("no-referrer");
      expect(h.get("x-content-type-options")).toBe("nosniff");
    }
  });
});
