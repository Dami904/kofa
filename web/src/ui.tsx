import QRCode from "qrcode";
import { useMemo, useState, type AnchorHTMLAttributes, type ReactNode } from "react";
import { go } from "./lib.ts";
import type { Cover } from "../../shared/covers.ts";

export function Link({ href = "/", ...p }: AnchorHTMLAttributes<HTMLAnchorElement>) {
  return <a href={href} {...p} onClick={(e) => {
    p.onClick?.(e);
    if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey || e.button || p.target) return;
    e.preventDefault();
    go(href);
  }} />;
}

/** A Hausa gatehouse: two horns on the roofline and a door standing open. */
export const Mark = () => (
  <svg className="mark" viewBox="0 0 32 32" aria-hidden="true">
    <path d="M2 30V9l4-8 4 8h12l4-8 4 8v21H21V17H11v13z" fill="currentColor" />
    <path className="mark-leaf" d="M11 17l7-3v19l-7-3z" />
  </svg>
);

export function Header() {
  const at = location.pathname;
  const link = (href: string, words: string) => <Link href={href} aria-current={at === href ? "page" : undefined}>{words}</Link>;
  return (
    <header className="top">
      <div className="wrap top-in">
        <Link href="/" className="brand"><Mark />Kofa</Link>
        <nav aria-label="Main">
          {link("/#events", "Events")}
          {link("/how", "How it works")}
          {link("/record", "Money")}
          {link("/tickets", "My tickets")}
          <a href="/wallet" aria-current={at === "/wallet" ? "page" : undefined}>Wallet</a>
        </nav>
        <Link href="/new" className="btn small">Sell tickets</Link>
      </div>
    </header>
  );
}
const OUT: [string, string][] = [["Fiber Network", "https://www.fiber.world"], ["Fiber docs", "https://docs.fiber.world"], ["Nervos CKB", "https://www.nervos.org"], ["Testnet faucet", "https://faucet.nervos.org"]];

export function Footer() {
  return (
    <footer className="foot">
      <Trim />
      <div className="wrap">
        <div className="foot-top">
          <div className="foot-about">
            <p className="brand"><Mark />Kofa</p>
            <p>Event tickets that get paid at the door. Your money is locked when you buy, and released when you walk in.</p>
            <p className="chip"><i aria-hidden="true" />Fiber testnet. Every CKB here is test money.</p>
          </div>
          <nav aria-label="Footer" className="foot-cols">
            <div><h2>Guests</h2><Link href="/#events">Find an event</Link><Link href="/tickets">My tickets</Link><Link href="/how">How it works</Link></div>
            <div><h2>Organizers</h2><Link href="/new">Sell tickets</Link><Link href="/organizers">For organizers</Link><Link href="/pricing">Pricing</Link><Link href="/record">Where the money is</Link></div>
            <div><h2>Built on</h2>{OUT.map(([words, href]) => <a key={href} href={href} target="_blank" rel="noreferrer">{words}</a>)}</div>
          </nav>
        </div>
        <div className="foot-base"><Link href="/trust">Trust and safety</Link><Link href="/terms">Terms and privacy</Link><a href="https://github.com/Dami904/kofa" target="_blank" rel="noreferrer">Source code</a><a href="#top" onClick={(e) => { e.preventDefault(); scrollTo({ top: 0, behavior: "smooth" }); }}>Back to top ↑</a></div>
        <p className="wordmark" aria-hidden="true">KOFA</p>
      </div>
    </footer>
  );
}
/** The title band at the top of an inner page. */
/** An event picture. They are our own files, so nothing is fetched from anywhere else. */
export const Pic = ({ cover, className = "pic" }: { cover: Cover; className?: string }) => (
  <img className={className} src={`/img/${cover}.jpg`} alt="" width={1000} height={667} loading="lazy" decoding="async" />
);
export const PageHead = ({ eyebrow, title, lead, children, cover }: { eyebrow: string; title: ReactNode; lead?: ReactNode; children?: ReactNode; cover?: Cover }) => (
  <header className={cover ? "pagehead has-pic" : "pagehead"}>
    {cover && <Pic cover={cover} className="pagehead-pic" />}
    <div className="wrap pagehead-in">
      <div><p className="eyebrow">{eyebrow}</p><h1>{title}</h1>{lead && <p className="lead">{lead}</p>}</div>
      {children}
    </div>
  </header>
);
/** Stitched band, like the edge of an embroidered robe. */
export const Trim = () => (
  <svg className="trim" aria-hidden="true" width="100%" height="20">
    <defs><pattern id="trim" width="40" height="20" patternUnits="userSpaceOnUse"><path d="M0 20L10 0l10 20zM20 20L30 0l10 20z" fill="currentColor" /><path d="M6 20l4-8 4 8zM26 20l4-8 4 8z" className="trim-in" /></pattern></defs>
    <rect width="100%" height="20" fill="url(#trim)" />
  </svg>
);

/** The door itself. Shut while the money is locked, open once the guest is in. */
export function Door({ open, sign }: { open: boolean; sign: ReactNode }) {
  return (
    <div className={`door ${open ? "is-open" : ""}`}>
      <svg className="door-wall" viewBox="0 0 400 440" aria-hidden="true">
        <path d="M14 440V84L44 8l30 76h52l24-44 24 44h52l24-44 24 44h52l30-76 30 76v356z" className="wall" />
        <g className="relief">
          {[0, 1].map((side) => (
            <g key={side} transform={side ? "translate(400 0) scale(-1 1)" : undefined}>
              <path d="M30 116h62M30 124h62" />
              {[0, 1, 2].map((i) => (
                <g key={i} transform={`translate(61 ${176 + i * 92})`}>
                  <path d="M0-38L30 0 0 38-30 0zM0-20L16 0 0 20-16 0z" />
                  <path d="M-30-38Q0-8 30-38M-30 38Q0 8 30 38" />
                </g>
              ))}
            </g>
          ))}
          <path d="M112 112h176M112 120h176" />
        </g>
        <path d="M112 440V148h176v292z" className="doorway" />
        <path d="M126 440V162h148v278z" className="inside" />
      </svg>
      <div className="leaf-space"><div className="leaf">
        <svg viewBox="0 0 148 278" preserveAspectRatio="none" aria-hidden="true">
          <rect width="148" height="278" className="wood" />
          <path d="M37 0v278M74 0v278M111 0v278" className="plank" />
          {[26, 252].map((y) => <g key={y}><rect y={y - 9} width="148" height="18" className="iron" />{[18, 55, 93, 130].map((x) => <circle key={x} cx={x} cy={y} r="4" className="stud" />)}</g>)}
        </svg>
        <div className="leaf-sign">{sign}</div>
      </div></div>
    </div>
  );
}

export function Qr({ text, label, level = "M" }: { text: string; label: string; level?: "L" | "M" }) {
  const { size, path } = useMemo(() => {
    const { size, data } = QRCode.create(text, { errorCorrectionLevel: level }).modules;
    let path = "";
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (data[y * size + x]) path += `M${x} ${y}h1v1h-1z`;
    return { size, path };
  }, [text, level]);
  return <svg className="qr" role="img" aria-label={label} viewBox={`-3 -3 ${size + 6} ${size + 6}`} shapeRendering="crispEdges"><rect x="-3" y="-3" width={size + 6} height={size + 6} fill="#fff" /><path d={path} fill="#000" /></svg>;
}

export function Copy({ text, children, className = "btn line" }: { text: string | (() => string); children: ReactNode; className?: string }) {
  const [state, set] = useState<"" | "Copied" | "Couldn't copy">("");
  return <button type="button" className={className} onClick={async () => {
    try { await navigator.clipboard.writeText(typeof text === "string" ? text : text()); set("Copied"); } catch { set("Couldn't copy"); }
    setTimeout(() => set(""), 2000);
  }}><span aria-live="polite">{state || children}</span></button>;
}

/** The phone's own share sheet where there is one, otherwise copies the link. */
export function Share({ title, url }: { title: string; url: string }) {
  if (!("share" in navigator)) return <Copy text={url}>Copy link to share</Copy>;
  return <button type="button" className="btn line" onClick={() => void navigator.share({ title, url }).catch(() => {})}>Share this event</button>;
}

export const Notice = ({ kind = "info", title, children, action }: { kind?: "info" | "bad" | "good"; title?: string; children?: ReactNode; action?: ReactNode }) => (
  <div className={`notice ${kind}`} role={kind === "bad" ? "alert" : "status"}><div>{title && <strong>{title}</strong>}{children && <p>{children}</p>}</div>{action}</div>
);
export const Loading = ({ what }: { what: string }) => <p className="loading" role="status">Loading {what}…</p>;
export const Problem = ({ title, text, onRetry }: { title: string; text: string; onRetry?: () => void }) => (
  <main className="wrap narrow page lost"><Door open={false} sign={<b>Closed</b>} /><h1>{title}</h1><p className="lead">{text}</p><p className="row">{onRetry && <button className="btn" onClick={onRetry}>Try again</button>}<Link className="btn line" href="/#events">See events</Link></p></main>
);
