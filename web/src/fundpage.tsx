// "Fund from my wallet": the guest connects JoyID and sends CKB to their browser wallet's own address.
// An ordinary page on purpose: JoyID's window reports back to the page that opened it, which the sealed-off
// wallet page doesn't allow. The address comes in the link; it's public, like any CKB address.
import { useEffect, useRef, useState } from "react";
import { FUND_MIN, fundProblem, pendingKey, pendingState, runFund, type Pending } from "../../shared/fund.ts";
import { ckb } from "./lib.ts";
import { Notice, PageHead } from "./ui.tsx";

type Tx = typeof import("./fundtx.ts");
const EXPLORER = "https://pudge.explorer.nervos.org/transaction/";
const readPending = (to: string): Pending | null => { try { return JSON.parse(localStorage.getItem(pendingKey(to)) ?? "null") as Pending | null; } catch { return null; } };

export function FundPage() {
  const to = new URLSearchParams(location.search).get("to") ?? "";
  const [tx, setTx] = useState<Tx | null>(null);
  const [signer, setSigner] = useState<import("./fundtx.ts").ccc.Signer | null>(null);
  const [from, setFrom] = useState<{ address: string; balance: number } | null>(null);
  const [target, setTarget] = useState<number | null>(null);
  /** The address looked right but isn't one (a wrong character fails its checksum): never send to it. */
  const [badTo, setBadTo] = useState(false);
  const [amount, setAmount] = useState(String(FUND_MIN + 100));
  const [state, setState] = useState<{ step: "" | "connecting" | "sending" | "sent" | "failed" | "unknown"; text?: string; hash?: string }>({ step: "" });
  const lock = useRef({ busy: false });
  /** A signed send saved on this device (by this visit or an earlier one) that the chain hasn't settled yet. */
  const [pending, setPending] = useState<Pending | null>(() => readPending(to));
  const bad = fundProblem(to, Number(amount));
  const client = useRef<import("./fundtx.ts").ccc.Client | null>(null);

  useEffect(() => { void import("./fundtx.ts").then((m) => { client.current = m.testnet(); setTx(m); }); }, []);
  // Watch the browser wallet's address, so the guest sees the CKB arrive (and, after a lost answer, whether it did).
  useEffect(() => {
    if (!tx || !client.current || fundProblem(to, FUND_MIN)) return;
    let on = true;
    void tx.isAddress(client.current, to).then((ok) => on && setBadTo(!ok));
    const look = async () => {
      try { const b = await tx.balanceOf(client.current!, to); if (on) setTarget(b); } catch (e) { console.warn("kofa_fund_balance", String(e)); } // a slow node: look again
      // A send saved earlier: ask the chain about it, and keep Send off until it's settled.
      const p = readPending(to);
      if (!p) return;
      let status: string | null = null;
      try { status = await tx.txStatus(client.current!, p.hash); } catch (e) { console.warn("kofa_fund_status", { hash: p.hash, error: String(e) }); return; }
      const now = pendingState(p, status, Date.now());
      if (now === "sent" || now === "dropped") {
        console.info("kofa_fund_settled", { hash: p.hash, outcome: now });
        localStorage.removeItem(pendingKey(to));
        if (on) { setPending(null); setState(now === "sent" ? { step: "sent", hash: p.hash } : { step: "" }); }
      }
    };
    void look();
    const t = setInterval(look, 6000);
    return () => { on = false; clearInterval(t); };
  }, [tx, to]);

  const connect = async () => {
    if (!tx || !client.current) return;
    setState({ step: "connecting" });
    try {
      const s = tx.joyId(client.current);
      await s.connect();
      const address = await s.getRecommendedAddress();
      setSigner(s);
      setFrom({ address, balance: Number(await s.getBalance()) / 1e8 });
      setState({ step: "" });
    } catch (e) {
      console.warn("kofa_fund_connect", String(e));
      setState({ step: "failed", text: `JoyID didn't connect: ${e instanceof Error ? e.message : String(e)}` });
    }
  };
  const send = async () => {
    if (!tx || !signer || bad || pending || readPending(to)) return;
    const ckbOut = Number(amount);
    let signed: Awaited<ReturnType<Tx["signCkb"]>> | null = null;
    setState({ step: "sending" });
    const r = await runFund(lock.current, {
      sign: async () => { signed = await tx.signCkb(signer, to, ckbOut); return signed.hash(); },
      // Saved before sending: a lost answer or a reload then checks this hash instead of sending again.
      save: (hash) => { const p = { to, hash, amount: ckbOut, at: Date.now() }; localStorage.setItem(pendingKey(to), JSON.stringify(p)); setPending(p); },
      broadcast: () => tx.broadcast(signer.client, signed!),
    });
    if (r.step === "busy") return;
    if (r.step !== "sent") console.error("kofa_fund", { to, amount: ckbOut, ...r });
    else console.info("kofa_fund", { to, amount: ckbOut, hash: r.hash });
    setState(r.step === "failed" ? { step: "failed", text: r.error } : r.step === "unknown" ? { step: "unknown", text: r.error, hash: r.hash } : { step: "sent", hash: r.hash });
  };

  if (fundProblem(to, FUND_MIN)) return <main className="wrap page"><Notice kind="bad" title="No wallet to fund">{fundProblem(to, FUND_MIN)}</Notice></main>;
  if (badTo) return <main className="wrap page"><Notice kind="bad" title="No wallet to fund">That address has a mistake in it. Open this page from your Kofa wallet's "Fund" button.</Notice></main>;
  const done = ["sending", "sent", "unknown"].includes(state.step) || Boolean(pending);
  return (
    <main className="wrap page fund">
      <PageHead eyebrow="Your wallet" title="Fund from my wallet" lead="Send test CKB from your JoyID wallet to your Kofa wallet in this browser. You approve it in JoyID; Kofa never sees your keys." />
      <section className="panel">
        <p className="fine">To your Kofa wallet</p>
        <code className="mono wrapall">{to}</code>
        <p>It has <strong>{target === null ? "…" : ckb(target)}</strong> on chain now.</p>
      </section>
      <section className="panel">
        {!signer ? <>
          <h2>1. Connect JoyID</h2>
          <p>JoyID opens in a new window. Test network only: use test CKB from the <a href="https://faucet.nervos.org" target="_blank" rel="noreferrer">Nervos faucet</a>.</p>
          <button className="btn go" disabled={!tx || state.step === "connecting"} onClick={connect}>{!tx ? "Loading…" : state.step === "connecting" ? "Waiting for JoyID…" : "Connect JoyID"}</button>
        </> : <>
          <h2>2. Send</h2>
          <p className="fine">From {from ? `${from.address.slice(0, 14)}…${from.address.slice(-6)}, which has ${ckb(from.balance)}` : "your JoyID wallet"}</p>
          <div className="row">
            <label className="field">CKB to send<input inputMode="numeric" value={amount} disabled={done} onChange={(e) => setAmount(e.target.value.replace(/[^\d]/g, ""))} /></label>
            <button className="btn go" disabled={Boolean(bad) || done} onClick={send}>{state.step === "sending" ? "Approve in JoyID…" : `Send ${amount || 0} CKB`}</button>
          </div>
          {bad && amount && <p className="fine">{bad}</p>}
        </>}
        {state.step === "failed" && <Notice kind="bad">{state.text} Nothing was sent.</Notice>}
        {(state.step === "unknown" || (pending && (state.step === "" || state.step === "failed"))) && <Notice title="We can't tell yet if it was sent">JoyID signed {pending ? `${pending.amount} CKB` : "it"}, and we're asking the chain whether it arrived. Don't send again: this page checks every few seconds{pending ? <>, and you can <a href={EXPLORER + pending.hash} target="_blank" rel="noreferrer">look it up on the explorer</a></> : null}.{state.text ? ` (${state.text})` : ""}</Notice>}
        {state.step === "sent" && <Notice kind="good" title="Sent">It arrives in about a minute. <a href={EXPLORER + state.hash} target="_blank" rel="noreferrer">See it on the explorer</a>.</Notice>}
      </section>
      <p><a href="/wallet">← Back to my wallet</a></p>
    </main>
  );
}
