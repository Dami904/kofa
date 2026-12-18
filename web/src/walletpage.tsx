// "Your wallet in this browser": a real Fiber node on the guest's own device, connected to Kofa's always-on hub.
import { useEffect, useRef, useState } from "react";
import { openBackup, sealBackup } from "../../shared/walletkeys.ts";
import { OFFERED, type Asset } from "../../shared/asset.ts";
import { BrowserWallet, forget, plainError, saveKeys, savedKeys, type Hub, type Tab, type WalletState } from "./fibernode.ts";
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
      <PageHead eyebrow="Wallet" title="Your wallet" lead="Pay for tickets from this device. Your money stays yours: Kofa can't move it." />
      <div className="wrap page wallet">
        {!crossOriginIsolated && <Notice kind="bad" title="Open this page fresh" action={<button className="btn go" onClick={() => location.reload()}>Reload</button>}>Reload to open your wallet.</Notice>}
        {err && <Notice kind="bad" title="The wallet hit a problem">{err}</Notice>}
        {!hub && !err && <Loading what="the wallet" />}
        {hub && !w && (
          <section className="panel">
            <h2>{savedKeys() ? "Starting your wallet" : "Start a wallet here"}</h2>
            <button className="btn go" disabled={starting || !crossOriginIsolated} onClick={() => void start(hub)}>{starting ? "Starting… (a few seconds)" : savedKeys() ? "Start my wallet" : "Make my wallet"}</button>
            <Restore />
          </section>
        )}
        {w && !s && <Loading what="your balance" />}
        {w && s && hub && <Wallet w={w} s={s} hub={hub} />}
        <details className="more panel">
          <summary>Good to know</summary>
          <p>Your phone can be off at the gate. If the event never happens, your money comes back to you. You can take out what's left any time.</p>
          <p>This is the test network: use free test CKB only.</p>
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
    try { await w.openTab(Number(amount || most)); setMsg({ kind: "good", text: "Done. It's ready in about a minute." }); } catch (e) { setMsg({ kind: "bad", text: plainError(e) }); } finally { setBusy(""); }
  };
  return (
    <>
      <section className="panel walletstate" aria-live="polite">
        <div className="tiles">
          <div className="tile"><span className="k">Ready to spend</span><strong>{s.channel?.ready ? ckb(s.channel.spendable) : "–"}</strong></div>
          <div className="tile"><span className="k">Locked for tickets</span><strong>{s.channel ? ckb(s.channel.locked) : "–"}</strong></div>
          <div className="tile"><span className="k">In your wallet</span><strong>{s.onchain === null ? "…" : ckb(s.onchain)}</strong></div>
        </div>
        <p className={`dot ${s.hubConnected ? "on" : ""}`}>{s.hubConnected ? "Online" : "Connecting…"}</p>
      </section>
      <PayRequest w={w} tabs={{ CKB: s.channel, RUSD: s.rusd.channel }} route={s.route} open={{ CKB: true, RUSD: Boolean(hub.hints?.RUSD) }} />
      {!orderParam() && s.channel?.ready && s.route?.checked && !s.route.ready && <Notice title="Getting ready to pay">{learning(s.route.known)}</Notice>}
      {!s.channel && (
        <section className="panel">
          <h2>1. Add test CKB</h2>
          <p>Send test CKB to your wallet's own address: <a className="btn line small" href={`/fund?to=${s.address}`}>Fund from my JoyID wallet</a>, or get it free from the <a href={FAUCET} target="_blank" rel="noreferrer">Nervos faucet</a> by pasting the address there.</p>
          <div className="addr"><Qr text={s.address} label="Your CKB address" /><code className="mono wrapall">{s.address}</code><Copy text={s.address}>Copy address</Copy></div>
          <h2>2. Move CKB to spend on tickets</h2>
          <p>At least {hub.minCkb} CKB. About 100 of it is set aside while it's open, and comes back to you.</p>
          <div className="row">
            <label className="field">CKB to put in<input inputMode="numeric" value={amount} placeholder={most > 0 ? String(most) : String(hub.minCkb)} onChange={(e) => setAmount(e.target.value.replace(/[^\d]/g, ""))} /></label>
            <button className="btn go" disabled={busy === "open" || (s.onchain ?? 0) < hub.minCkb + 100} onClick={open}>{busy === "open" ? "Moving…" : "Move to spend"}</button>
          </div>
          {(s.onchain ?? 0) < hub.minCkb + 100 && <p className="fine">You need at least {hub.minCkb + 100} CKB in your wallet first.</p>}
        </section>
      )}
      {s.channel && !s.channel.ready && <Notice title="Almost ready">Usually about a minute. You can leave this page open.</Notice>}
      {msg && !(msg.kind === "good" && s.channel?.ready) && <Notice kind={msg.kind}>{msg.text}</Notice>}
      {s.channel?.ready && (OFFERED.includes("RUSD") || s.rusd.channel) && <RusdTab w={w} s={s} hub={hub} />}
      {s.channel?.ready && <CloseTab w={w} asset="CKB" locked={s.channel.locked} />}
      {s.rusd.channel?.ready && <CloseTab w={w} asset="RUSD" locked={s.rusd.channel.locked} />}
      <Backup w={w} />
    </>
  );
}

/** Arrived from a ticket's payment page with ?pay=<order>: pay it from this wallet, then go back. */
/** What the wallet is doing while it learns the network map, in plain words. */
const learning = (_known: number) => "Your wallet is getting ready to pay for the first time. This takes a few minutes and only happens once on this device. Keep this page open.";

function PayRequest({ w, tabs, route, open }: { w: BrowserWallet; tabs: Record<Asset, Tab | null>; route: WalletState["route"]; open: Record<Asset, boolean> }) {
  const routeReady = !route || route.ready;
  const id = orderParam();
  const [o, setO] = useState<OrderView | null>(null);
  const [state, setState] = useState<"" | "paying" | "done" | "unknown" | string>("");
  const busy = useRef(false);
  useEffect(() => { if (id) api<OrderView>(`/orders/${id}`).then(setO, (e) => setState(errorText(e))); }, [id]);
  if (!id) return null;
  if (!o) return state ? <Notice kind="bad">{state}</Notice> : <Loading what="the order to pay" />;
  const back = `/pay/${o.id}`;
  // Each coin has its own channel: an RUSD ticket is paid from the RUSD channel.
  const asset: Asset = o.event.asset ?? "CKB";
  const ready = Boolean(tabs[asset]?.ready), spendable = tabs[asset]?.spendable ?? 0;
  const total = o.amountCkb + (o.deposit?.amountCkb ?? 0);
  const pay = async () => {
    if (!o.invoice || busy.current) return;
    busy.current = true;
    setState("paying");
    try {
      // Ask again for the route to the organizer: the hub may have opened its channel since this page loaded.
      // The hint is the hub's private channel to Kofa's node: no use when the organizer's own node is paid.
      const hint = o.event.ownNode ? undefined : await api<Hub>("/hub").then((h) => h.hints?.[asset] ?? (asset === "CKB" ? (h.hint ?? null) : null), () => undefined);
      let r = await w.pay(o.invoice, hint);
      // A deposit event has a second invoice: both are needed for the ticket. If one fails, both return in time.
      if (r.ok === true && o.deposit?.invoice) r = await w.pay(o.deposit.invoice, hint);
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
      <h2>Pay {ckb(total, o.event.asset)} for {o.event.title}</h2>
      {!open[asset] ? <p>Paying in {asset} from this wallet isn't available yet. Nothing was taken.</p> : <>
        <p>{o.event.mode === "door" ? "The money is locked, not sent. The organizer gets it only when you're scanned in." : "The organizer gets it right away."}</p>
        <button className="btn go wide" disabled={!ready || !routeReady || spendable < total || ["paying", "done", "unknown"].includes(state)} onClick={pay}>
          {state === "paying" ? "Paying… (up to a minute on a new wallet)" : state === "done" ? "Done. Taking you back…" : `Pay ${ckb(total, asset)}`}
        </button>
        {!ready && <p className="fine">{asset === "CKB" ? "Move CKB to spend first (below)." : `Move ${asset} to spend first (below).`}</p>}
        {ready && !routeReady && state !== "paying" && <p className="fine">{route?.checked ? `Getting ready to pay. ${learning(route.known)}` : "Checking your wallet is ready to pay…"}</p>}
        {ready && spendable < total && <p className="fine">Not enough ready to spend.</p>}
        {state === "unknown" && <Notice title="We can't tell yet if it went through" action={<a className="btn line" href={back}>Check the order</a>}>Don't pay again. The order page asks the organizer's node, and shows your ticket as soon as the money is locked.</Notice>}
        {state && !["paying", "done", "unknown"].includes(state) && <Notice kind="bad">{state}</Notice>}
      </>}
      <p><a href={back}>← Back to the order</a></p>
    </section>
  );
}

/** RUSD, a US-dollar stablecoin, needs its own channel to the hub, funded with RUSD at this wallet's address. */
function RusdTab({ w, s, hub }: { w: BrowserWallet; s: WalletState; hub: Hub }) {
  const [amount, setAmount] = useState("");
  const [msg, setMsg] = useState<{ kind: "bad" | "good"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const min = hub.minRusd ?? 10, have = s.rusd.onchain ?? 0, tab = s.rusd.channel;
  // No point locking RUSD in a channel the hub can't pass on: offer it once the hub has its own RUSD route.
  if (!tab && !hub.hints?.RUSD) return <details className="more panel"><summary>Pay in RUSD (US-dollar stablecoin)</summary><p>Coming soon.</p></details>;
  const open = async () => {
    setBusy(true);
    setMsg(null);
    try { await w.openTab(Number(amount || Math.floor(have)), "RUSD"); setMsg({ kind: "good", text: "Done. It's ready in about a minute." }); } catch (e) { setMsg({ kind: "bad", text: plainError(e) }); } finally { setBusy(false); }
  };
  return (
    <details className="more panel" open={Boolean(tab) || have > 0}>
      <summary>Pay in RUSD (US-dollar stablecoin)</summary>
      {tab ? <div className="tiles">
        <div className="tile"><span className="k">RUSD ready to spend</span><strong>{tab.ready ? ckb(tab.spendable, "RUSD") : "Opening…"}</strong></div>
        <div className="tile"><span className="k">RUSD locked for tickets</span><strong>{ckb(tab.locked, "RUSD")}</strong></div>
      </div> : <>
        <p>Some events are priced in RUSD. Your wallet needs a second channel to the hub, in RUSD.</p>
        <p>1. Get test RUSD in your JoyID wallet from the Stable++ faucet, then send it from JoyID's wallet page to your Kofa address above. You have <strong>{s.rusd.onchain === null ? "…" : ckb(have, "RUSD")}</strong> here now.</p>
        <p>2. Open the RUSD channel. It also uses some of the CKB at your address to hold the RUSD; that comes back when it closes.</p>
        <div className="row">
          <label className="field">RUSD to put in<input inputMode="numeric" value={amount} placeholder={String(Math.max(min, Math.floor(have)))} onChange={(e) => setAmount(e.target.value.replace(/[^\d]/g, ""))} /></label>
          <button className="btn go" disabled={busy || have < min} onClick={open}>{busy ? "Opening…" : "Open my RUSD channel"}</button>
        </div>
        {have < min && <p className="fine">Needs at least {min} RUSD at your address.</p>}
      </>}
      {msg && !(msg.kind === "good" && tab?.ready) && <Notice kind={msg.kind}>{msg.text}</Notice>}
    </details>
  );
}

function CloseTab({ w, asset, locked }: { w: BrowserWallet; asset: Asset; locked: number }) {
  const [sure, setSure] = useState(false);
  const [msg, setMsg] = useState<{ kind: "bad" | "good"; text: string } | null>(null);
  const close = async () => {
    setMsg(null);
    try { await w.closeTab(asset); setMsg({ kind: "good", text: `Closing. Your ${asset} returns to your own address once the chain confirms it, in a minute or two.` }); } catch (e) { setMsg({ kind: "bad", text: plainError(e) }); } finally { setSure(false); }
  };
  return (
    <details className="more panel">
      <summary>{asset === "CKB" ? "Close my channel" : `Close my ${asset} channel`}</summary>
      <p>Moves everything ready to spend back into your wallet. You can move more in any time.</p>
      {locked > 0 ? <p className="fine">{ckb(locked, asset)} is locked for a ticket right now. Close after the event, or hand the ticket back first.</p>
        : !sure ? <button className="btn line small" onClick={() => setSure(true)}>Take it out</button>
        : <div className="row"><button className="btn bad small" onClick={close}>Yes, take it out</button><button className="btn line small" onClick={() => setSure(false)}>Cancel</button></div>}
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
