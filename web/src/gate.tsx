import { useCallback, useEffect, useRef, useState } from "react";
import { readQr } from "../../shared/scan.ts";
import { parseGateCode } from "../../shared/ticket.ts";
import { checkOffline, type GatePack } from "../../shared/offline.ts";
import { api, ApiError, errorText, gateKey, saveGateKey, takeHash, timeSec, usePoll, type EventView } from "./lib.ts";
import { newKey, outcome } from "./wallet.ts";
import { Link, Loading, Notice } from "./ui.tsx";

interface Scan { result: "ok" | "used" | "invalid"; message: string; usedAt?: number; payment?: "paid" | "collecting"; replay?: boolean }
type Shown = { kind: "ok" | "no" | "unsure"; title: string; text: string; code: string };
declare class BarcodeDetector { constructor(o: { formats: string[] }); detect(s: CanvasImageSource): Promise<{ rawValue: string }[]> }

/** Camera loop. Reads at 1280x720 where the phone allows, which reads small or far-away codes better. */
function Camera({ paused, onCode }: { paused: boolean; onCode: (c: string) => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [problem, setProblem] = useState("");
  const pausedRef = useRef(paused), cb = useRef(onCode);
  pausedRef.current = paused;
  cb.current = onCode;
  useEffect(() => {
    if (!navigator.mediaDevices?.getUserMedia) return setProblem(location.protocol === "http:" && location.hostname !== "localhost" ? "The camera only works on a secure (https) address." : "This browser can't use the camera.");
    let stream: MediaStream | null = null, stop = false, t = 0;
    const canvas = document.createElement("canvas"), ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    const native = "BarcodeDetector" in window ? new BarcodeDetector({ formats: ["qr_code"] }) : null;
    const look = async () => {
      if (stop) return;
      const v = video.current;
      if (v && v.readyState >= 2 && !pausedRef.current) {
        try {
          let hit: string | null = null;
          if (native) hit = (await native.detect(v))[0]?.rawValue ?? null;
          if (!hit) {
            canvas.width = v.videoWidth; canvas.height = v.videoHeight;
            ctx.drawImage(v, 0, 0);
            hit = readQr(ctx.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height);
          }
          if (hit) cb.current(hit);
        } catch { /* one bad frame: try the next */ }
      }
      t = window.setTimeout(look, 150);
    };
    navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment", width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false }).then((s) => {
      if (stop) return s.getTracks().forEach((x) => x.stop());
      stream = s;
      video.current!.srcObject = s;
      void video.current!.play();
      void look();
    }, (e: Error) => setProblem(e.name === "NotAllowedError" ? "Camera permission was refused. Allow the camera for this site and reload." : "We couldn't start the camera."));
    return () => { stop = true; clearTimeout(t); stream?.getTracks().forEach((x) => x.stop()); };
  }, []);
  return problem ? <Notice kind="bad" title="No camera">{problem} You can still paste codes below.</Notice> : <div className="cam"><video ref={video} playsInline muted /><span className="aim" aria-hidden="true" /></div>;
}

/** Offline check-ins waiting to be sent, and the list they were checked against. Kept on this phone only. */
type Queued = { code: string; attempt: string; at: number; ticketId: string };
const PACK = "kofa.gate.pack", QUEUE = "kofa.gate.queue";
const PACK_GOOD_MS = 12 * 3_600_000;
const readJson = <T,>(k: string, d: T): T => { try { return (JSON.parse(localStorage.getItem(k) ?? "null") as T) ?? d; } catch { return d; } };
const writeJson = (k: string, v: unknown) => { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } };

export function GatePage() {
  const [saved, setSaved] = useState(true);
  const [key, setKey] = useState(() => {
    const k = takeHash();
    if (k && !saveGateKey(k)) queueMicrotask(() => setSaved(false));
    return k || gateKey();
  });
  const { data, error } = usePoll(key ? () => api<{ label: string; event: EventView; now: number }>("/gate", { headers: { "x-gate-key": key } }) : null, 60_000, [key]);
  const [shown, setShown] = useState<Shown | null>(null);
  const [busy, setBusy] = useState(false);
  const [count, setCount] = useState(0);
  const [typed, setTyped] = useState("");
  const last = useRef<{ code: string; at: number }>({ code: "", at: 0 });
  /**
   * Tickets whose last check got no clear answer, with the attempt id we sent. Asking again with the
   * same id lets the server say "that was you, let them in" instead of "already used". Server side, it
   * only counts for this gate and for two minutes, so we stop reusing it before then.
   */
  const unsure = useRef(new Map<string, { attempt: string; at: number }>());
  // Offline: the list from the server, and check-ins made without a connection.
  const [queue, setQueue] = useState<Queued[]>(() => readJson<Queued[]>(QUEUE, []));
  const [offline, setOffline] = useState(false);
  const [clash, setClash] = useState(0);
  const pack = useRef<GatePack | null>(readJson<GatePack | null>(PACK, null));
  const usedHere = useRef(new Set<string>(queue.map((q) => q.ticketId)));
  const savePack = useCallback(async () => {
    if (!key) return;
    try {
      const p = await api<GatePack>("/gate/pack", { headers: { "x-gate-key": key } });
      const old = pack.current;
      pack.current = p;
      if (old?.eventId !== p.eventId) usedHere.current = new Set(queue.map((q) => q.ticketId));
      writeJson(PACK, p);
    } catch { /* keep the last list */ }
  }, [key, queue]);
  useEffect(() => { void savePack(); const t = setInterval(() => void savePack(), 60_000); return () => clearInterval(t); }, [savePack]);
  // Send offline check-ins when the connection is back. Each is sent with the time it was scanned.
  useEffect(() => {
    if (!queue.length || !key) return;
    const t = setInterval(async () => {
      const q = queue[0];
      try {
        const r = await api<Scan>("/gate/scan", { body: { code: q.code, attempt: q.attempt, scannedAt: q.at }, headers: { "x-gate-key": key } });
        // "used" a moment before ours is this same check-in, sent before the connection dropped.
        if (r.result === "used" && !(r.usedAt && Math.abs(r.usedAt - q.at) < 120_000)) setClash((n) => n + 1);
      } catch (e) {
        if (!(e instanceof ApiError && outcome(e.status, e.code) === "no")) return; // still offline: keep it
      }
      setOffline(false);
      setQueue((all) => { const rest = all.filter((x) => x.attempt !== q.attempt); writeJson(QUEUE, rest); return rest; });
    }, 5000);
    return () => clearInterval(t);
  }, [queue, key]);

  const check = useCallback(async (code: string) => {
    const t = Date.now();
    if (busy || (code === last.current.code && t - last.current.at < 5000)) return;
    last.current = { code, at: t };
    const ticket = parseGateCode(code)?.ticketId ?? "";
    const before = unsure.current.get(ticket);
    const attempt = before && t - before.at < 90_000 ? before.attempt : newKey().slice(0, 32);
    setBusy(true);
    try {
      const r = await api<Scan>("/gate/scan", { body: { code, attempt }, headers: { "x-gate-key": key } });
      unsure.current.delete(ticket);
      setOffline(false);
      if (r.result === "ok") usedHere.current.add(ticket);
      if (r.result === "ok") { setCount((n) => n + 1); setShown({ kind: "ok", title: "Let them in", text: r.replay ? "Your last check went through; only the answer was lost." : r.payment === "paid" ? "Ticket checked. The organizer has been paid." : "Ticket checked. Payment is being collected.", code }); }
      else setShown({ kind: "no", title: r.result === "used" ? "Already used" : "Don't let in", text: r.result === "used" && r.usedAt ? `This ticket came in at ${timeSec(r.usedAt)}.` : r.message, code });
      navigator.vibrate?.(r.result === "ok" ? 80 : [60, 60, 60]);
    } catch (e) {
      if (e instanceof ApiError && e.status === 403) setKey("");
      else if (e instanceof ApiError && outcome(e.status, e.code) === "no") setShown({ kind: "no", title: "Don't let in", text: e.message, code });
      else if (pack.current && t - pack.current.at < PACK_GOOD_MS) {
        // No clear answer: check on this phone against the saved list, and send the check-in later.
        setOffline(true);
        const r = checkOffline(pack.current, code, t, usedHere.current);
        if (r.ok) {
          usedHere.current.add(r.ticketId);
          const item = { code, attempt, at: t, ticketId: r.ticketId };
          setQueue((all) => { const next = [...all, item]; if (!writeJson(QUEUE, next)) setShown({ kind: "no", title: "Phone storage is full", text: "This check-in can't be saved. Don't let them in until the connection is back.", code }); return next; });
          setCount((n) => n + 1);
          setShown({ kind: "ok", title: "Let them in", text: "Checked on this phone (no connection). It will be sent when the connection is back.", code });
          navigator.vibrate?.(80);
        } else {
          setShown({ kind: "no", title: r.reason === "already_used" ? "Already used" : "Don't let in", text: r.message, code });
          navigator.vibrate?.([60, 60, 60]);
        }
      } else {
        if (ticket) unsure.current.set(ticket, { attempt, at: before?.attempt === attempt ? before.at : t });
        setShown({ kind: "unsure", title: "Not checked", text: `${errorText(e)} Don't let them in yet. Check again.`, code });
      }
    } finally { setBusy(false); }
  }, [busy, key]);

  useEffect(() => {
    if (!shown || shown.kind === "unsure") return;
    const t = setTimeout(() => setShown(null), shown.kind === "ok" ? 2500 : 5000);
    return () => clearTimeout(t);
  }, [shown]);

  if (!key || error?.status === 403) return (
    <main className="wrap page narrow"><h1>Gate scanner</h1><Notice kind="bad" title="This scanner link isn't active">Ask the organizer for a gate link and open it on this phone.</Notice><p><Link href="/">Kofa home</Link></p></main>
  );
  if (!data && !pack.current) return <main className="wrap page">{error ? <Notice kind="bad" title="Can't reach Kofa">{error.message}</Notice> : <Loading what="the scanner" />}</main>;
  return (
    <main className="gate">
      <header className="gate-top"><div><span className="gate-brand">Kofa gate</span><b>{data?.event.title ?? "Offline"}</b><span>{data?.label ?? "Using the saved list"}</span></div><p><b>{count}</b> let in here</p></header>
      {!saved && <Notice kind="bad" title="This browser won't remember the gate link">Scanning works now, but keep the link: you'll need it again if this page reloads.</Notice>}
      {(offline || queue.length > 0) && <Notice kind={offline ? "bad" : "good"} title={offline ? "No connection: checking on this phone" : "Back online"}>{queue.length ? `${queue.length} check-in${queue.length === 1 ? "" : "s"} waiting to be sent. Keep this page open.` : "Everything is sent."} {pack.current ? `Ticket list saved ${timeSec(pack.current.at)}.` : ""}</Notice>}
      {clash > 0 && <Notice kind="bad" title={`${clash} ticket${clash === 1 ? " was" : "s were"} let in twice`}>While offline, another gate let the same ticket in. Tell the organizer.</Notice>}
      {data?.event.status === "cancelled" && <Notice kind="bad" title="This event was cancelled">Tickets will be refused.</Notice>}
      <Camera paused={busy || Boolean(shown)} onCode={check} />
      {busy && <p className="checking" role="status">Checking…</p>}
      <form className="paste" onSubmit={(e) => { e.preventDefault(); if (typed.trim()) { last.current.code = ""; void check(typed.trim()); setTyped(""); } }}>
        <label htmlFor="code">No camera? Paste a code</label>
        <div className="row"><input id="code" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="KF1.tkt_…" autoComplete="off" /><button className="btn">Check</button></div>
      </form>
      {shown && (
        <div className={`verdict ${shown.kind}`} role="alert" onClick={() => shown.kind !== "unsure" && setShown(null)}>
          <b>{shown.title}</b><p>{shown.text}</p>
          {shown.kind === "unsure" ? <div className="row"><button className="btn" onClick={() => { last.current.code = ""; void check(shown.code); }}>Check again</button><button className="btn ghost" onClick={() => setShown(null)}>Cancel</button></div> : <small>Tap for the next guest</small>}
        </div>
      )}
    </main>
  );
}
