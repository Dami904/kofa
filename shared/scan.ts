import jsQR from "jsqr";

/** Averages each small square of pixels. Removes grain from dark rooms and cheap cameras. */
function shrink(px: Uint8ClampedArray, w: number, h: number, by: number) {
  const W = Math.floor(w / by), H = Math.floor(h / by), out = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let s = 0;
    for (let j = 0; j < by; j++) for (let i = 0; i < by; i++) {
      const k = ((y * by + j) * w + x * by + i) * 4;
      s += px[k] * 0.3 + px[k + 1] * 0.59 + px[k + 2] * 0.11;
    }
    const k = (y * W + x) * 4;
    out[k] = out[k + 1] = out[k + 2] = s / (by * by);
    out[k + 3] = 255;
  }
  return { px: out, w: W, h: H };
}

/** Reads a QR from one camera frame: smoothed first when the frame is big enough, then as it is. */
export function readQr(px: Uint8ClampedArray, w: number, h: number): string | null {
  if (w >= 960) {
    const s = shrink(px, w, h, 2);
    const hit = jsQR(s.px, s.w, s.h, { inversionAttempts: "dontInvert" });
    if (hit) return hit.data;
  }
  return jsQR(px, w, h, { inversionAttempts: "dontInvert" })?.data ?? null;
}
