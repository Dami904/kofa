// "Your wallet in this browser": a real Fiber node on the guest's own device, connected to Kofa's always-on hub.
import { useEffect, useRef, useState } from "react";
import { openBackup, sealBackup } from "../../shared/walletkeys.ts";
import { BrowserWallet, forget, plainError, saveKeys, savedKeys, type Hub, type WalletState } from "./fibernode.ts";
import { api, ApiError, ckb, errorText, type OrderView } from "./lib.ts";
import { Copy, Link, Loading, Notice, PageHead, Problem, Qr } from "./ui.tsx";

const FAUCET = "https://faucet.nervos.org";
const orderParam = () => new URLSearchParams(location.search).get("pay");

export function WalletPage() {
  const [hub, setHub] = useState<Hub | null | "off">(null);
  const [w, setW] = useState<BrowserWallet | null>(null);
  const [starting, setStarting] = useState(false);
  const [err, setErr] = useState("");
  const [s, setS] = useState<WalletState | null>(null);
  const started = useRef(false);

  useEffect(() => {
    api<Hub>("/hub").then(setHub, (e) => (e instanceof ApiError && e.status === 404 ? setHub("off") : setErr(errorText(e))));
  }, []);
  const start = async (h: Hub) => {
    if (started.current) return;
    started.current = true;
    setStarting(true);
    setErr("");
    try { setW(await BrowserWallet.start(h)); } catch (e) { started.current = false; setErr(e instanceof Error ? e.message : String(e)); } finally { setStarting(false); }
  };
  // A wallet made here before starts by itself.
  useEffect(() => { if (hub && hub !== "off" && savedKeys() && crossOriginIsolated) void start(hub); }, [hub]);
  useEffect(() => {
    if (!w) return;
    let on = true;
    const look = async () => { try { const x = await w.state(); if (on) setS(x); } catch { /* next look */ } };
    void look();
    const t = setInterval(look, 3000);
    return () => { on = false; clearInterval(t); };
  }, [w]);

  if (hub === "off") return <Problem title="Not available here" text="Paying from a wallet in this browser isn't switched on for this copy of Kofa." />;
  return (
    <main>
      <PageHead eyebrow="Your wallet" title="A Fiber wallet in this browser" lead="A real Fiber node runs on this device. Your money stays yours: Kofa can't move it." />
      <div className="wrap page wallet">
        {!crossOriginIsolated && <Notice kind="bad" title="Open this page fresh" action={<button className="btn go" onClick={() => location.reload()}>Reload</button>}>The wallet needs a page load of its own.</Notice>}
        {err && <Notice kind="bad" title="The wallet hit a problem">{err}</Notice>}
        {!hub && !err && <Loading what="the wallet" />}
        {hub && !w && (
          <section className="panel">
            <h2>{savedKeys() ? "Starting your wallet" : "Start a wallet here"}</h2>
            <p>The first start downloads the Fiber engine (about 7 MB), then it's saved on this device. Works on phones, tablets and computers.</p>
            <button className="btn go" disabled={starting || !crossOriginIsolated} onClick={() => void start(hub)}>{starting ? "Starting… (a few seconds)" : savedKeys() ? "Start my wallet" : "Make my wallet"}</button>
            <Restore />
          </section>
        )}
        {w && !s && <Loading what="your balance" />}
        {w && s && hub && <Wallet w={w} s={s} hub={hub} />}
        <details className="more panel">
          <summary>How it stays safe when your phone sleeps</summary>
          <p>Your wallet opens one channel to Kofa's hub, a Fiber node that never sleeps. When you buy a ticket paid at the door, the money is locked between your wallet and the hub, and the hub holds the same lock with the organizer. At the gate, the hub and the organizer settle it between themselves, so your phone can be off. Your wallet catches up the next time you open this page.</p>
          <p>If the event never happens, the lock runs out and the money stays in your channel. Close the channel any time and what's left returns to your own CKB address.</p>
          <p>This is the CKB test network: use free test CKB only.</p>
        </details>
      </div>
    </main>
  );
}

function Wallet({ w, s, hub }: { w: BrowserWallet; s: WalletState; hub: Hub }) {
  const [amount, setAmount] = useState("");
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState<{ kind: "bad" | "good"; text: string } | null>(null);
  const most = s.onchain === null ? 0 : Math.floor(s.onchain - 100);
  const open = async () => {
    setBusy("open");
    setMsg(null);
    try { await w.openTab(Number(amount || most)); setMsg({ kind: "good", text: "Opening. The CKB chain confirms it in about a minute." }); } catch (e) { setMsg({ kind: "bad", text: plainError(e) }); } finally { setBusy(""); }
  };
  return (
    <>
      <section className="panel walletstate" aria-live="polite">
        <div className="tiles">
          <div className="tile"><span className="k">Ready to spend</span><strong>{s.channel?.ready ? ckb(s.channel.spendable) : "–"}</strong></div>
          <div className="tile"><span className="k">Locked for tickets</span><strong>{s.channel ? ckb(s.channel.locked) : "–"}</strong></div>
          <div className="tile"><span className="k">On chain, at your address</span><strong>{s.onchain === null ? "…" : ckb(s.onchain)}</strong></div>
        </div>
        <p className={`dot ${s.hubConnected ? "on" : ""}`}>{s.hubConnected ? "Connected to Kofa's hub" : "Connecting to Kofa's hub…"}</p>
      </section>
      <PayRequest w={w} ready={Boolean(s.channel?.ready)} spendable={s.channel?.spendable ?? 0} />
      {!s.channel && (
        <section className="panel">
          <h2>1. Add test CKB</h2>
          <p>Send test CKB to your wallet's own address. On the test network it's free from the <a href={FAUCET} target="_blank" rel="noreferrer">Nervos faucet</a>: paste the address there.</p>
          <div className="addr"><Qr text={s.address} label="Your CKB address" /><code className="mono wrapall">{s.address}</code><Copy text={s.address}>Copy address</Copy></div>
          <h2>2. Open your channel to the hub</h2>
          <p>Put in at least {hub.minCkb} CKB; about 100 of it is a reserve every channel keeps, and comes back when it closes.</p>
          <div className="row">
            <label className="field">CKB to put in<input inputMode="numeric" value={amount} placeholder={most > 0 ? String(most) : String(hub.minCkb)} onChange={(e) => setAmount(e.target.value.replace(/[^\d]/g, ""))} /></label>
            <button className="btn go" disabled={busy === "open" || (s.onchain ?? 0) < hub.minCkb + 100} onClick={open}>{busy === "open" ? "Opening…" : "Open my channel"}</button>
          </div>
          {(s.onchain ?? 0) < hub.minCkb + 100 && <p className="fine">Needs {hub.minCkb + 100} CKB at your address (the extra pays the network and keeps the change usable).</p>}
        </section>
      )}
      {s.channel && !s.channel.ready && <Notice title="Your channel is opening">Waiting for the CKB chain to confirm it ({s.channel.state}). Usually about a minute; you can leave this page open.</Notice>}
      {msg && !(msg.kind === "good" && s.channel?.ready) && <Notice kind={msg.kind}>{msg.text}</Notice>}
      {s.channel?.ready && <CloseTab w={w} locked={s.channel.locked} />}
      <Backup w={w} />
    </>
  );
}

/** Arrived from a ticket's payment page with ?pay=<order>: pay it from this wallet, then go back. */
function PayRequest({ w, ready, spendable }: { w: BrowserWallet; ready: boolean; spendable: number }) {
  const id = orderParam();
  const [o, setO] = useState<OrderView | null>(null);
  const [state, setState] = useState<"" | "paying" | "done" | "unknown" | string>("");
  const busy = useRef(false);
  useEffect(() => { if (id) api<OrderView>(`/orders/${id}`).then(setO, (e) => setState(errorText(e))); }, [id]);
  if (!id) return null;
  if (!o) return state ? <Notice kind="bad">{state}</Notice> : <Loading what="the order to pay" />;
  const back = `/pay/${o.id}`;
  const pay = async () => {
    if (!o.invoice || busy.current) return;
    busy.current = true;
    setState("paying");
    try {
      // Ask again for the route to the organizer: the hub may have opened its channel since this page loaded.
      const hint = await api<Hub>("/hub").then((h) => h.hint ?? null, () => null);
      const r = await w.pay(o.invoice, hint);
      if (r.ok === true) { setState("done"); setTimeout(() => { location.href = back; }, 1200); }
      else if (r.ok === "unknown") setState("unknown");
      else { console.error("kofa_pay", { orderId: o.id, error: r.error }); setState(r.error); }
    } catch (e) {
      console.error("kofa_pay", { orderId: o.id, error: String(e) });
      setState("unknown");
    } finally {
      busy.current = false;
    }
  };
  if (o.status !== "waiting" || !o.invoice) return <Notice title="Nothing to pay here" action={<a className="btn line" href={back}>Back to the order</a>}>This order isn't waiting for a payment.</Notice>;
  return (
    <section className="panel payask">
      <h2>Pay {ckb(o.amountCkb, o.event.asset)} for {o.event.title}</h2>
      {o.event.asset !== "CKB" ? <p>This wallet pays in CKB only for now. Use another Fiber wallet for {o.event.asset}.</p> : <>
        <p>{o.event.mode === "door" ? "The money is locked, not sent. The organizer gets it only when you're scanned in." : "The organizer gets it right away."}</p>
        <button className="btn go wide" disabled={!ready || spendable < o.amountCkb || ["paying", "done", "unknown"].includes(state)} onClick={pay}>
          {state === "paying" ? "Paying… (up to a minute on a new wallet)" : state === "done" ? "Done. Taking you back…" : `Pay ${ckb(o.amountCkb)}`}
        </button>
        {!ready && <p className="fine">Open your channel below first.</p>}
        {ready && spendable < o.amountCkb && <p className="fine">Not enough in your channel.</p>}
        {state === "unknown" && <Notice title="We can't tell yet if it went through" action={<a className="btn line" href={back}>Check the order</a>}>Don't pay again. The order page asks the organizer's node, and shows your ticket as soon as the money is locked.</Notice>}
        {state && !["paying", "done", "unknown"].includes(state) && <Notice kind="bad">{state}</Notice>}
      </>}
      <p><a href={back}>← Back to the order</a></p>
    </section>
  );
}

function CloseTab({ w, locked }: { w: BrowserWallet; locked: number }) {
  const [sure, setSure] = useState(false);
  const [msg, setMsg] = useState<{ kind: "bad" | "good"; text: string } | null>(null);
  const close = async () => {
    setMsg(null);
    try { await w.closeTab(); setMsg({ kind: "good", text: "Closing. Your CKB returns to your own address once the chain confirms it, in a minute or two." }); } catch (e) { setMsg({ kind: "bad", text: plainError(e) }); } finally { setSure(false); }
  };
  return (
    <details className="more panel">
      <summary>Close my channel</summary>
      <p>Sends everything in your channel, and its reserve, back to your own CKB address. You can open a new one any time.</p>
      {locked > 0 ? <p className="fine">{ckb(locked)} is locked for a ticket right now. Close after the event, or hand the ticket back first.</p>
        : !sure ? <button className="btn line small" onClick={() => setSure(true)}>Close my channel</button>
        : <div className="row"><button className="btn bad small" onClick={close}>Yes, close it</button><button className="btn line small" onClick={() => setSure(false)}>Cancel</button></div>}
      {msg && <Notice kind={msg.kind}>{msg.text}</Notice>}
    </details>
  );
}

function Backup({ w }: { w: BrowserWallet }) {
  const [pass, setPass] = useState("");
  const [text, setText] = useState("");
  const [err, setErr] = useState("");
  const [moved, setMoved] = useState(false);
  const make = async () => { setErr(""); try { setText(await sealBackup(w.keys, pass)); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } };
  return (
    <details className="more panel">
      <summary>Back up, or move to another device</summary>
      <p>Your backup holds the keys to this wallet, locked with a passphrase only you know. Kofa never sees either.</p>
      <div className="row"><label className="field">Passphrase<input type="password" autoComplete="new-password" value={pass} onChange={(e) => setPass(e.target.value)} /></label><button className="btn line" onClick={make} disabled={pass.length < 10}>Make backup</button></div>
      {err && <Notice kind="bad">{err}</Notice>}
      {text && <><textarea className="mono" readOnly rows={3} value={text} /><div className="row"><Copy text={text}>Copy backup</Copy><a className="btn line" download="kofa-wallet-backup.txt" href={`data:text/plain;charset=utf-8,${encodeURIComponent(text)}`}>Download</a></div></>}
      <p><strong>One device at a time.</strong> Running the same wallet on two devices can lose money. After you restore it on another device, forget it here:</p>
      {!moved ? <button className="btn line small" onClick={() => setMoved(true)}>I've restored it elsewhere: forget it here</button>
        : <div className="row"><button className="btn bad small" onClick={async () => { await w.stop().catch(() => {}); await forget(); location.href = "/wallet"; }}>Yes, forget this wallet on this device</button><button className="btn line small" onClick={() => setMoved(false)}>Cancel</button></div>}
    </details>
  );
}

function Restore() {
  const [text, setText] = useState("");
  const [pass, setPass] = useState("");
  const [err, setErr] = useState("");
  if (savedKeys()) return null;
  const go = async () => {
    setErr("");
    try { saveKeys(await openBackup(text, pass)); location.reload(); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
  };
  return (
    <details className="more">
      <summary>Restore from a backup instead</summary>
      <label className="field">Backup<textarea className="mono" rows={3} value={text} onChange={(e) => setText(e.target.value)} /></label>
      <div className="row"><label className="field">Passphrase<input type="password" autoComplete="current-password" value={pass} onChange={(e) => setPass(e.target.value)} /></label><button className="btn line" onClick={go} disabled={!text || !pass}>Restore</button></div>
      {err && <Notice kind="bad">{err}</Notice>}
      <p className="fine">Then forget it on the old device. <Link href="/how">How it works</Link></p>
    </details>
  );
}
