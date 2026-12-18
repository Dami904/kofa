// One server for everything: /api answers questions, any other address gets the web pages.
import fs from "node:fs";
import path from "node:path";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono, type Context } from "hono";
import { Refusal, type Kofa } from "./core.ts";
import { log } from "./log.ts";

const HEADERS = {
  // Only our own scripts, styles and fonts. Private links and ticket secrets live in these pages.
  "content-security-policy": "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
  "permissions-policy": "camera=(self), microphone=(), geolocation=()",
};

/** The browser wallet page runs Fiber's WebAssembly engine in workers it makes from memory, and needs cross-origin
 * isolation for SharedArrayBuffer. Only that page gets these. It talks to a public CKB node and to the hub. */
export const walletCsp = (hub = "") =>
  `default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; connect-src 'self' https://testnet.ckbapp.dev${hub ? " " + hub : ""}; img-src 'self' data: blob:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`;
/** The funding page talks to the public CKB test network and JoyID's service. Not isolated: JoyID's window reports back. */
export const FUND_CSP = "default-src 'self'; connect-src 'self' https://testnet.ckb.dev wss://testnet.ckb.dev https://testnet.ckbapp.dev https://cota.nervina.dev; img-src 'self' data: blob:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
const FUND_HEADERS = { ...HEADERS, "content-security-policy": FUND_CSP };
const WALLET_HEADERS = { ...HEADERS, "content-security-policy": walletCsp(), "cross-origin-opener-policy": "same-origin", "cross-origin-embedder-policy": "require-corp" };

const escape = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
const PAGES = new Set(["", "e", "pay", "t", "tickets", "gate", "new", "manage", "how", "record", "claim", "wallet", "fund", "proof", "pricing", "organizers", "trust", "terms"]);

/** What a chat app or a search engine sees. They don't run our scripts, so this has to be in the page itself. */
function describePage(app: Kofa, at: string) {
  const [, a, slug, more] = at.split("/");
  const usual = { found: PAGES.has(a) && more === undefined, title: "Kofa: tickets paid at the door", text: "Your money stays yours until you're through the door. Event tickets on Fiber Network." };
  if (a !== "e") return usual;
  try {
    const e = app.event(slug ?? "");
    // Taken down by whoever runs the site: don't keep advertising its name in link previews.
    if (e.listed < 0) return usual;
    return { found: more === undefined, title: `${e.title} · Kofa`, text: `${e.price / 100_000_000} CKB, ${e.venue}, by ${e.organizer}. ${e.mode === "door" ? "Your payment is locked when you buy and paid when you walk in." : "Tickets on Kofa."}` };
  } catch (err) {
    if (err instanceof Refusal && err.code === "not_found") return { ...usual, found: false };
    log.error("site_describe", err, { path: at });
    return usual;
  }
}

export function buildSite(api: Hono, dist: string, opts: { app?: Kofa; trustProxy?: boolean } = {}) {
  const site = new Hono();
  const origin = (c: Context) => `${opts.trustProxy && c.req.header("x-forwarded-proto") === "https" ? "https" : "http"}://${c.req.header("host") ?? "localhost"}`;
  site.use(async (c, next) => {
    await next();
    for (const [k, v] of Object.entries(c.req.path === "/wallet" ? WALLET_HEADERS : c.req.path === "/fund" ? FUND_HEADERS : HEADERS)) c.res.headers.set(k, v);
    // Lets the isolated wallet page load our own files; nobody else's page can embed them.
    if (c.req.path.startsWith("/assets/")) c.res.headers.set("cross-origin-resource-policy", "same-origin");
  });
  site.all("/api/*", (c) => api.fetch(c.req.raw, c.env));
  site.use("/assets/*", serveStatic({ root: dist, onFound: (_, c) => void c.header("cache-control", "public, max-age=31536000, immutable") }));
  site.get("/assets/*", (c) => c.text("Not found", 404));
  // Event pictures: the same few files, changed only when we choose new ones.
  site.use("/img/*", serveStatic({ root: dist, onFound: (_, c) => void c.header("cache-control", "public, max-age=604800") }));
  // "/" skips this on purpose: the page itself must never be cached, or an update would not reach people.
  site.use("*", serveStatic({ root: dist, rewriteRequestPath: (p) => (p === "/" ? "/nothing-here" : p) }));
  const index = path.join(dist, "index.html");
  site.get("*", (c) => {
    if (!fs.existsSync(index)) return c.text("The web pages aren't built yet. Run `pnpm build`.", 503);
    const html = fs.readFileSync(index, "utf8");
    if (!opts.app) return c.html(html, 200, { "cache-control": "no-cache" });
    const page = describePage(opts.app, c.req.path), title = escape(page.title), text = escape(page.text);
    const tags = `<title>${title}</title><meta property="og:type" content="website" /><meta property="og:site_name" content="Kofa" /><meta property="og:title" content="${title}" /><meta property="og:description" content="${text}" /><meta property="og:image" content="${escape(origin(c))}/og.png" /><meta name="twitter:card" content="summary_large_image" />`;
    // Functions, not strings: in a plain replacement "$&" in an event name would mean something.
    const full = html.replace(/<title>.*?<\/title>/, () => tags).replace(/<meta name="description"[^>]*>/, () => `<meta name="description" content="${text}" />`);
    return c.html(full, page.found ? 200 : 404, { "cache-control": "no-cache" });
  });
  return site;
}
