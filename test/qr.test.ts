import crypto from "node:crypto";
import QRCode from "qrcode";
import { describe, expect, it } from "vitest";
import { readQr } from "../shared/scan.ts";
import { gateCode, ticketKeys } from "../shared/ticket.ts";

/** Draws the ticket's QR as a poor phone camera might see it, then reads it the way the gate page will. */
function photo(text: string, o: { size: number; blur?: number; noise?: number; dim?: number; tilt?: number; turn?: number; hd?: boolean }) {
  const qr = QRCode.create(text, { errorCorrectionLevel: "M" }), n = qr.modules.size, [W, H] = o.hd ? [1280, 720] : [640, 480];
  const dark = (x: number, y: number) => x >= 0 && y >= 0 && x < n && y < n && qr.modules.get(Math.floor(y), Math.floor(x));
  let g = new Float64Array(W * H);
  const a = ((o.turn ?? 0) * Math.PI) / 180, scale = n / o.size;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const dx = x - W / 2, dy = y - H / 2, p = 1 + ((o.tilt ?? 0) * dx) / W; // tilt: one side is further away
    const u = (dx * Math.cos(a) + dy * Math.sin(a)) * scale * p + n / 2, v = (-dx * Math.sin(a) + dy * Math.cos(a)) * scale * p + n / 2;
    g[y * W + x] = dark(u, v) ? 20 : 235;
  }
  for (let r = 0; r < (o.blur ?? 0); r++) {
    const b = g.slice();
    for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) { let s = 0; for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) s += g[(y + j) * W + x + i]; b[y * W + x] = s / 9; }
    g = b;
  }
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff) - 0.5;
  const px = new Uint8ClampedArray(W * H * 4);
  g.forEach((v, i) => px.set(Array(3).fill((v + rnd() * (o.noise ?? 0)) * (o.dim ?? 1)).concat(255), i * 4));
  return readQr(px, W, H);
}

describe("the gate camera reads our QR", () => {
  const k = ticketKeys(crypto.createHash("sha256").update("qr test").digest());
  const code = gateCode("tkt_abcdefghijklmnop", k.signKey, k.secret, 1_800_000_000_000);
  it.each([
    ["straight on", { size: 360 }],
    ["small, held far away", { size: 220 }],
    ["blurry", { size: 360, blur: 2 }],
    ["grainy, in a dark room", { size: 360, noise: 90, dim: 0.35 }],
    ["turned sideways", { size: 320, turn: 90 }],
    ["turned and tilted", { size: 330, turn: 20, tilt: 0.25 }],
    // At 640x480 this one fails, so the gate page must ask the camera for 1280x720.
    ["all at once, on a 1280x720 camera", { hd: true, size: 600, turn: 10, tilt: 0.15, blur: 2, noise: 50, dim: 0.6 }],
  ])("%s", { timeout: 30_000 }, (_, view) => expect(photo(code, view)).toBe(code));
});
