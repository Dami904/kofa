// An organizer's own Fiber node: Kofa's server calls an address a stranger typed in, so every call is fenced in.
// Measured behaviour is in docs/API_NOTES.md ("An organizer's own Fiber node").
import crypto from "node:crypto";
import dns from "node:dns";
import net from "node:net";
import { Agent, fetch as undiciFetch } from "undici";
import { FiberRefused } from "./fiber.ts";
import { Refusal } from "./core.ts";

// Kofa's own network and other places a stranger's address must never lead.
const PRIVATE = new net.BlockList();
for (const [a, n] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 3]] as const) PRIVATE.addSubnet(a, n, "ipv4");
for (const [a, n] of [["::", 128], ["::1", 128], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8], ["2001:db8::", 32], ["64:ff9b::", 96], ["2002::", 16], ["64:ff9b:1::", 48]] as const) PRIVATE.addSubnet(a, n, "ipv6");

export function isPrivateAddress(ip: string): boolean {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)?.[1];
  if (mapped) return isPrivateAddress(mapped);
  const hexMapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(ip); // the same, written in hex: ::ffff:7f00:1
  if (hexMapped) {
    const [a, b] = [parseInt(hexMapped[1], 16), parseInt(hexMapped[2], 16)];
    return isPrivateAddress(`${a >> 8}.${a & 255}.${b >> 8}.${b & 255}`);
  }
  const kind = net.isIP(ip);
  if (!kind) return true; // not an address at all: refuse
  return PRIVATE.check(ip, kind === 4 ? "ipv4" : "ipv6");
}

/** The cleaned-up address, or a refusal saying what's wrong with it. `local` allows this computer, for testing only. */
export function checkNodeUrl(raw: string, local: boolean): string {
  let u: URL;
  try { u = new URL(raw); } catch { throw new Refusal("bad_node", "That node address isn't valid. It should look like https://your-node.example.com:8227", 400); }
  if (u.protocol !== "https:" && !(local && u.protocol === "http:")) throw new Refusal("bad_node", "The node address must start with https://", 400);
  if (u.username || u.password) throw new Refusal("bad_node", "Put the token in its own box, not a password in the address.", 400);
  const host = u.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (!local && (host === "localhost" || host.endsWith(".localhost") || (net.isIP(host) && isPrivateAddress(host))))
    throw new Refusal("bad_node", "That address is a private one. Kofa can only reach a node that's on the internet.", 400);
  u.hash = "";
  return u.toString();
}

/** Refuses a name if any address it resolved to is private, so a name can't lead inside even with mixed answers. */
export function vetResolved(host: string, list: { address: string }[], local: boolean): Error | null {
  const bad = list.find((a) => isPrivateAddress(a.address));
  if (bad && !local) return Object.assign(new Error(`refused private address for ${host}`), { code: "EPRIVATE" });
  return null;
}

/** Connections that check the address a name really resolved to, every time, so a name can't be pointed inside later. */
export function fencedAgent(local: boolean): Agent {
  return new Agent({
    connect: {
      lookup: (host, opts, done) => dns.lookup(host, { ...opts, all: true }, (err, list) => {
        if (err) return done(err, "", 4);
        const refused = vetResolved(host, list, local);
        if (refused) return done(refused, "", 4);
        if ((opts as { all?: boolean }).all) return (done as unknown as (e: null, l: dns.LookupAddress[]) => void)(null, list);
        done(null, list[0].address, list[0].family);
      }),
    },
    maxResponseSize: 1_000_000,
  });
}

/** A fetch that only goes through the fenced connections above. */
export function fencedFetch(local: boolean): typeof fetch {
  const dispatcher = fencedAgent(local);
  return (async (url: string, init: RequestInit) => {
    // An address written as numbers never goes through the name lookup, so it's checked here.
    const host = new URL(url).hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "");
    if (!local && (net.isIP(host) ? isPrivateAddress(host) : host === "localhost" || host.endsWith(".localhost"))) throw new Error(`refused private address ${host}`);
    return undiciFetch(url, { ...(init as object), dispatcher });
  }) as unknown as typeof fetch;
}

export type Probe = "ok" | "unreachable" | "too_powerful" | "needs_invoices" | "needs_channels";
const NOT_ALLOWED = /unauthorized/i;
/**
 * What the token can do, found by asking its node things that change nothing: a made-up invoice can't be paid, and
 * hashes that don't exist can't be read or cancelled. Kofa refuses a token that could send money from the node.
 */
export async function probeNode(call: (method: string, params?: unknown) => Promise<unknown>): Promise<Probe> {
  const ask = async (method: string, params?: unknown): Promise<"yes" | "no" | "down"> => {
    try { await call(method, params); return "yes"; } catch (e) {
      if (!(e instanceof FiberRefused)) return "down";
      return NOT_ALLOWED.test(e.message) ? "no" : "yes"; // any other refusal means the node let us try
    }
  };
  const none = `0x${"00".repeat(32)}`;
  const send = await ask("send_payment", { invoice: "fibt1notarealinvoice", dry_run: true });
  if (send === "down") return "unreachable";
  if (send === "yes") return "too_powerful";
  // Nor may it touch channels, back up the node's keys, or drop peers. Empty details: none of these can do anything.
  for (const m of ["send_payment_with_router", "open_channel", "shutdown_channel", "update_channel", "backup", "disconnect_peer"])
    if ((await ask(m, {})) === "yes") return "too_powerful";
  if ((await ask("get_invoice", { payment_hash: none })) !== "yes" || (await ask("cancel_invoice", { payment_hash: none })) !== "yes") return "needs_invoices";
  if ((await ask("list_channels", {})) !== "yes") return "needs_channels";
  return "ok";
}

/** Tokens are kept sealed with a key from the server's settings, so a copy of the database alone can't use them. */
export function sealToken(token: string, key: Buffer): string {
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv("aes-256-gcm", key, iv);
  const body = Buffer.concat([c.update(token, "utf8"), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]).toString("base64");
}
export function openToken(sealed: string, key: Buffer): string {
  const b = Buffer.from(sealed, "base64"), d = crypto.createDecipheriv("aes-256-gcm", key, b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28));
  return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString("utf8");
}
