import { URLS, rpc } from "./rpc.mjs";
for (const n of ["organizer", "guest"]) for (const c of (await rpc(URLS[n], "list_channels", {})).channels)
  console.log(n, c.state.state_name, Object.fromEntries(Object.entries(c).filter(([k]) => /balance/.test(k)).map(([k, v]) => [k, Number(v) / 1e8])), "enabled", c.enabled, "pending", c.pending_tlcs?.length);
