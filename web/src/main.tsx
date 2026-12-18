import "@fontsource-variable/archivo/wdth.css";
import "./style.css";
import { lazy, StrictMode, Suspense, useEffect, useState, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { EventPage, PayPage } from "./buy.tsx";
import { GatePage } from "./gate.tsx";
import { Home } from "./home.tsx";
import { HowPage } from "./how.tsx";
import { ManagePage, NewEventPage } from "./organize.tsx";
import { RecordPage } from "./record.tsx";
import { OrganizersPage } from "./organizers.tsx";
import { PricingPage } from "./pricing.tsx";
import { TermsPage } from "./terms.tsx";
import { TrustPage } from "./trust.tsx";
import { ClaimPage, TicketPage, TicketsPage } from "./ticket.tsx";
import { Footer, Header, Problem } from "./ui.tsx";
// The wallet page, and the Fiber engine behind it, load only when someone opens it.
const WalletPage = lazy(() => import("./walletpage.tsx").then((m) => ({ default: m.WalletPage })));
const ProofPage = lazy(() => import("./proof.tsx").then((m) => ({ default: m.ProofPage })));
const FundPage = lazy(() => import("./fundpage.tsx").then((m) => ({ default: m.FundPage })));

function page(path: string): [ReactElement, string, boolean?] {
  const [, a, b] = path.split("/");
  if (!a) return [<Home />, "Kofa: tickets paid at the door"];
  if (a === "e" && b) return [<EventPage key={b} slug={b} />, "Event"];
  if (a === "pay" && b) return [<PayPage key={b} id={b} />, "Pay"];
  if (a === "t" && b) return [<TicketPage key={b} id={b} />, "Your ticket"];
  if (a === "claim" && b) return [<ClaimPage key={b} id={b} />, "A ticket for you"];
  if (a === "tickets") return [<TicketsPage />, "My tickets"];
  if (a === "gate") return [<GatePage />, "Gate scanner", true];
  if (a === "new") return [<NewEventPage />, "Sell tickets"];
  if (a === "manage" && b) return [<ManagePage key={b} slug={b} />, "Dashboard"];
  if (a === "record") return [<RecordPage />, "Where the money is"];
  if (a === "pricing") return [<PricingPage />, "Pricing"];
  if (a === "organizers") return [<OrganizersPage />, "For organizers"];
  if (a === "trust") return [<TrustPage />, "Trust and safety"];
  if (a === "terms") return [<TermsPage />, "Terms and privacy"];
  if (a === "proof") return [<Suspense fallback={<main className="wrap page"><p className="loading" role="status">Loading…</p></main>}><ProofPage /></Suspense>, "Public proof"];
  if (a === "how") return [<HowPage />, "How it works"];
  if (a === "wallet") return [<Suspense fallback={<main className="wrap page"><p className="loading" role="status">Loading the wallet…</p></main>}><WalletPage /></Suspense>, "Your wallet"];
  if (a === "fund") return [<Suspense fallback={<main className="wrap page"><p className="loading" role="status">Loading…</p></main>}><FundPage /></Suspense>, "Fund my wallet"];
  return [<Problem title="Page not found" text="This address doesn't go anywhere." />, "Not found"];
}

function App() {
  const [path, setPath] = useState(location.pathname);
  useEffect(() => {
    const on = () => setPath(location.pathname);
    addEventListener("popstate", on);
    return () => removeEventListener("popstate", on);
  }, []);
  // The wallet page needs a page load of its own (the server sends it isolated). Reached by an in-app link, load it.
  useEffect(() => {
    // And the funding page must not be isolated, or JoyID's window can't report back. Either way, one fresh load fixes it.
    if ((path === "/wallet") === crossOriginIsolated || !["/wallet", "/fund"].includes(path) || sessionStorage.getItem("kofa.walletReload") === location.href) return;
    sessionStorage.setItem("kofa.walletReload", location.href);
    location.reload();
  }, [path]);
  const [el, title, bare] = page(path);
  useEffect(() => { document.title = title.startsWith("Kofa") ? title : `${title} · Kofa`; }, [title]);
  return bare ? el : <><a className="skip" href="#main">Skip to content</a><Header /><div id="main">{el}</div><Footer /></>;
}
createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>);
