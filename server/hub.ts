// Browsers can't open raw TCP connections, so a Fiber node running in a guest's browser reaches our hub node over
// WebSocket. The site passes WebSocket upgrades straight through to the hub's p2p port (Fiber nodes accept WebSocket
// on the same port). Nothing is read or changed on the way: the Fiber protocol is encrypted end to end.
import type http from "node:http";
import crypto from "node:crypto";
import net from "node:net";
import type { Duplex } from "node:stream";
import { assetOf, type Asset } from "../shared/asset.ts";
import { log } from "./log.ts";

const refuse = (socket: Duplex, code: number, why: string) => {
  socket.end(`HTTP/1.1 ${code} ${why}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
};

export interface ProxyLimits {
  /** Browsers connected at once, in all. */
  max?: number;
  /** Connections at once from one address. */
  perAddress?: number;
  /** A connection with no traffic either way for this long is closed. Fiber nodes ping each other well within it. */
  idleMs?: number;
  /** How long to wait for the hub to answer before telling the browser it's unreachable. */
  connectMs?: number;
  /** Behind our host's proxy: take the visitor's address from `x-real-ip`, which the host sets itself. */
  trustProxy?: boolean;
}

/** Pass every WebSocket upgrade on `server` to the hub, within the limits. */
export function proxyUpgrades(server: http.Server, hub: { host: string; port: number }, limits: ProxyLimits = {}) {
  const { max = 500, perAddress = 8, idleMs = 15 * 60_000, connectMs = 5_000, trustProxy = false } = limits;
  let open = 0;
  const byAddress = new Map<string, number>();
  server.on("upgrade", (req: http.IncomingMessage, socket: Duplex & { setTimeout?: (ms: number) => void }, head: Buffer) => {
    // A second error event with no listener would crash the whole server, so every error listener stays on.
    socket.on("error", () => {});
    if ((req.headers.upgrade ?? "").toLowerCase() !== "websocket") return refuse(socket, 400, "Bad Request");
    const who = String((trustProxy && req.headers["x-real-ip"]) || req.socket.remoteAddress || "unknown");
    if (open >= max) { log.warn("hub_full", { open }); return refuse(socket, 503, "Service Unavailable"); }
    if ((byAddress.get(who) ?? 0) >= perAddress) return refuse(socket, 429, "Too Many Requests");
    open++;
    byAddress.set(who, (byAddress.get(who) ?? 0) + 1);
    let counted = true;
    const done = () => {
      if (!counted) return;
      counted = false;
      open--;
      const n = (byAddress.get(who) ?? 1) - 1;
      if (n > 0) byAddress.set(who, n); else byAddress.delete(who);
    };
    const up = net.connect(hub.port, hub.host);
    up.setTimeout(connectMs);
    let joined = false;
    up.once("connect", () => {
      joined = true;
      up.setTimeout(idleMs); socket.setTimeout?.(idleMs);
      const lines = [`${req.method} ${req.url} HTTP/1.1`];
      for (let i = 0; i < req.rawHeaders.length; i += 2) lines.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`);
      up.write(lines.join("\r\n") + "\r\n\r\n");
      if (head.length) up.write(head);
      socket.pipe(up).pipe(socket);
    });
    const unreachable = (why: string) => { log.warn("hub_unreachable", { error: why, hub: `${hub.host}:${hub.port}` }); refuse(socket, 502, "Bad Gateway"); };
    up.on("timeout", () => {
      if (!joined) unreachable("no answer in time");
      up.destroy();
      socket.destroy();
    });
    socket.on("timeout", () => { up.destroy(); socket.destroy(); });
    up.on("error", (e) => {
      if (!joined) unreachable(e.message);
      else { log.info("hub_link_dropped", { error: e.message }); socket.destroy(); }
      done();
    });
    up.on("close", () => { if (joined) socket.destroy(); done(); });
    socket.on("error", () => up.destroy());
    socket.on("close", () => { up.destroy(); done(); });
  });
}

/** The address a browser node dials: secure WebSocket on the site's own public name, plain on a local one. */
export function hubAddress(host: string, peerId: string): string {
  const [name, port] = host.split(":");
  const local = /^(127\.|localhost$|\[?::1)/.test(name);
  const where = /^\d+\.\d+\.\d+\.\d+$/.test(name) ? `/ip4/${name}` : `/dns4/${name}`;
  return local ? `${where}/tcp/${port ?? 80}/ws/p2p/${peerId}` : `${where}/tcp/${port ?? 443}/wss/p2p/${peerId}`;
}

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
/** A node's p2p id from its public key: a sha256 multihash in base58, as Fiber makes it. */
export function peerIdOf(pubkeyHex: string): string {
  const bytes = Buffer.concat([Buffer.from([0x12, 0x20]), crypto.createHash("sha256").update(Buffer.from(pubkeyHex, "hex")).digest()]);
  let n = BigInt("0x" + bytes.toString("hex")), out = "";
  while (n > 0n) { out = B58[Number(n % 58n)] + out; n /= 58n; }
  return out;
}
/** Smallest channel a browser should open to the hub: about 100 CKB of it is the on-chain reserve. */
export const HUB_MIN_CKB = 300;
/** The hub accepts RUSD channels of 10 RUSD or more by itself (its `udt_whitelist` `auto_accept_amount`). */
export const HUB_MIN_RUSD = 10;

/** Tells a browser wallet's payment to go hub -> organizer over this channel. The organizer's node isn't announced on the
 * network map, so without this a new wallet finds no route. Fiber's own `hop_hints` on `send_payment`. */
export interface HopHint { pubkey: string; channel_outpoint: string; fee_rate: string; tlc_expiry_delta: string }
export function hintFrom(hubPubkey: string, organizerPeer: string, channels: { pubkey: string; channel_outpoint?: string | null; enabled?: boolean; state: { state_name: string }; tlc_fee_proportional_millionths?: string; tlc_expiry_delta?: string; funding_udt_type_script?: unknown }[], asset: Asset = "CKB"): HopHint | null {
  // Each channel holds one coin: a payment in one coin can only cross a channel in that coin.
  const c = channels.find((x) => x.state.state_name === "ChannelReady" && x.enabled !== false && x.channel_outpoint && peerIdOf(x.pubkey) === organizerPeer && assetOf(x.funding_udt_type_script as never) === asset);
  if (!c) return null;
  return { pubkey: hubPubkey, channel_outpoint: c.channel_outpoint!, fee_rate: c.tlc_fee_proportional_millionths ?? "0x3e8", tlc_expiry_delta: c.tlc_expiry_delta ?? "0xdbba00" };
}
