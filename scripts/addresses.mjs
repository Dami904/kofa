import { fmt, wallet } from "./rpc.mjs";
for (const n of ["organizer", "guest"]) { const w = await wallet(n); console.log(`${n}: ${w.address}  balance ${fmt(w.onchain)}`); }
