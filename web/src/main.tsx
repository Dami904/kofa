import "@fontsource-variable/archivo/wdth.css";
import "./style.css";
import { StrictMode, useEffect, useState, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { EventPage, PayPage } from "./buy.tsx";
import { GatePage } from "./gate.tsx";
import { Home } from "./home.tsx";
import { HowPage } from "./how.tsx";
import { ManagePage, NewEventPage } from "./organize.tsx";
import { RecordPage } from "./record.tsx";
import { ClaimPage, TicketPage, TicketsPage } from "./ticket.tsx";
import { Footer, Header, Problem } from "./ui.tsx";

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
  if (a === "how") return [<HowPage />, "How it works"];
  return [<Problem title="Page not found" text="This address doesn't go anywhere." />, "Not found"];
}

function App() {
  const [path, setPath] = useState(location.pathname);
  useEffect(() => {
    const on = () => setPath(location.pathname);
    addEventListener("popstate", on);
    return () => removeEventListener("popstate", on);
  }, []);
  const [el, title, bare] = page(path);
  useEffect(() => { document.title = title.startsWith("Kofa") ? title : `${title} · Kofa`; }, [title]);
  return bare ? el : <><a className="skip" href="#main">Skip to content</a><Header /><div id="main">{el}</div><Footer /></>;
}
createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>);
