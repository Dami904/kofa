// Removes one safety check at a time, in a throwaway copy of the code, and confirms a test notices.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
const copy = "node_modules/.guards";
fs.rmSync(copy, { recursive: true, force: true });
for (const d of ["server", "shared", "scripts", "test"]) fs.cpSync(d, `${copy}/${d}`, { recursive: true });
fs.cpSync("web/public", `${copy}/web/public`, { recursive: true });
// A cut applies to server/core.ts unless it names another file; each file has the test that must notice.
const PAYOUT = "test/payout.test.ts";
const TESTS = { "server/core.ts": "test/core.test.ts", "scripts/channel-step.ts": "test/channel.test.ts", "server/site.ts": "test/site.test.ts", "server/api.ts": "test/core.test.ts" };
const CHANNEL = "scripts/channel-step.ts";
const cuts = [
  ["private events off the home page", `where status = 'live' and listed = 1 and`, `where status = 'live' and`],
  ["private events off the record", `where e.listed = 1`, `where 1 = 1`],
  ["money on its way isn't called locked", `iif(o.status = 'ticketed', o.amount, 0)`, `iif(o.status in ('ticketed','collecting','releasing'), o.amount, 0)`],
  ["refunds owed are shown", `iif(t.status = 'refund_owed', o.amount, 0)`, `0`],
  ["private addresses can't be guessed", `e.listed === false ? 12 : 3`, `3`],
  ["a database fault isn't 'not found'", `if (err instanceof Refusal && err.code === "not_found")`, `if (true)`, "server/site.ts"],
  ["a removed event isn't advertised", `if (e.listed < 0) return usual;`, ``, "server/site.ts"],
  ["only the website may name the visitor", `timingSafeEqual(digest(key), digest(opts.proxyKey))`, `true`, "server/api.ts"],
  ["a node that is down gets a rest", `channels.until = app.now() + 20_000;`, ``, "server/api.ts"],
  // Payouts (a fifth item names the test file when it isn't the usual one for that file).
  ["payout: only collected money", `where event_id = ? and status = 'paid'")`, `where event_id = ? and status in ('paid','ticketed')")`, "server/core.ts", PAYOUT],
  ["payout: sent money is spent", `and status in ('sending','paid')")`, `and status = 'paid'")`, "server/core.ts", PAYOUT],
  ["payout: room for the fee", `if (i.amount + maxFee > left)`, `if (i.amount > left)`, "server/core.ts", PAYOUT],
  ["payout: one invoice, one payout", `if (same) {`, `if (false as boolean && same) {`, "server/core.ts", PAYOUT],
  ["payout: not a ticket invoice", `if (this.db.prepare("select 1 from orders where hash = ?").get(i.hash))`, `if (false)`, "server/core.ts", PAYOUT],
  ["payout: testnet only", `if (i.currency !== "Fibt")`, `if (false)`, "server/core.ts", PAYOUT],
  ["payout: right coin", `if (assetOf(i.udt) !== asset) throw`, `if (false) throw`, "server/core.ts", PAYOUT],
  ["stablecoin: right coin's room", `balances(e.asset)`, `balances()`, "server/core.ts", "test/stablecoin.test.ts"],
  ["stablecoin: invoice in the event's coin", `lockMs: o.lock_ms, asset: e.asset })`, `lockMs: o.lock_ms })`, "server/core.ts", "test/stablecoin.test.ts"],
  ["stablecoin: totals kept apart", `totals: totalsByAsset.CKB,`, `totals: { ...totalsByAsset.CKB, paid: totalsByAsset.CKB.paid + totalsByAsset.RUSD.paid },`, "server/core.ts", "test/stablecoin.test.ts"],
  ["payout: an amount", `if (!(i.amount > 0))`, `if (false)`, "server/core.ts", PAYOUT],
  ["payout: time to pay", `if (i.expiresAt - this.now() < PAYOUT_MIN_LIFE_MS)`, `if (false)`, "server/core.ts", PAYOUT],
  ["payout: off without a key", `if (!this.payer) throw new Refusal("payouts_off"`, `if (false) throw new Refusal("payouts_off"`, "server/core.ts", PAYOUT],
  ["payout: unknown is not failed", `if (!(e instanceof FiberRefused)) throw e;`, `if (false) throw e;`, "server/core.ts", PAYOUT],
  ["payout: in flight is not failed", `if (!/already exists/i.test(e.message) && !(await this.payer.payment(p.hash))) return`, `return`, "server/core.ts", PAYOUT],
  ["payout: a refusal is checked with the node", `&& !(await this.payer.payment(p.hash))) return`, `) return`, "server/core.ts", PAYOUT],
  ["payout: on its way is not done", `if (seen?.status === "Success") this.endPayout(p, "paid"`, `if (seen && seen.status !== "Failed") this.endPayout(p, "paid"`, "server/core.ts", PAYOUT],
  ["payout: stuck alert", `if (slow.count) out.push`, `if (false) out.push`, "server/core.ts", PAYOUT],
  ["payout: own event only", `if (same.event_id !== eventId) throw`, `if (false) throw`, "server/core.ts", PAYOUT],
  // Passing a ticket on
  ["pass: only the holder offers", `if (sig === "bad_signature") throw new Refusal("bad_signature", "Only the phone holding this ticket can pass it on."`, `if (false) throw new Refusal("bad_signature", "Only the phone holding this ticket can pass it on."`, "server/core.ts", "test/pass.test.ts"],
  ["pass: old offers expire", `if (sig === "stale") throw new Refusal("stale", "That request is out of date. Please try again.", 400);\n    this.passable`, `this.passable`, "server/core.ts", "test/pass.test.ts"],
  ["pass: the link's code must match", `if (!offer || !crypto.timingSafeEqual(Buffer.from(offerOf(token)), Buffer.from(offer.offer)))`, `if (!offer)`, "server/core.ts", "test/pass.test.ts"],
  ["pass: a link works once", `this.db.prepare("delete from ticket_offers where ticket_id = ?").run(t.id);`, ``, "server/core.ts", "test/pass.test.ts"],
  ["pass: only live tickets", `if (t.status !== "valid" || e.status !== "live" || e.ends_at <= this.now()`, `if (e.status !== "live"`, "server/core.ts", "test/pass.test.ts"],
  ["pass: no reused keys", `if (this.db.prepare("select 1 from tickets where pubkey = ? union select 1 from orders where pubkey = ?").get(pubkey, pubkey))`, `if (false)`, "server/core.ts", "test/pass.test.ts"],
  ["pass: repeat claim only by the new phone", `if (t.pubkey === pubkey && t.pubkey !== o.pubkey) return t;`, `if (t.pubkey === pubkey) return t;`, "server/core.ts", "test/pass.test.ts"],
  // Fair draws
  ["draw: entries can't get in", `const status = !e.draw_at ? "valid" : !e.drawn_at ? "entry"`, `const status = !e.draw_at ? "valid" : !e.drawn_at ? "valid"`, "server/core.ts", "test/draw.test.ts"],
  ["draw: losers get their money back", `if (!win && this.move(o, ["ticketed"], "releasing", "not picked in the draw")) lost.push(o);`, ``, "server/core.ts", "test/draw.test.ts"],
  ["draw: only once the chain passed the draw time", `if (tip.timestamp < t) return null;`, ``, "server/core.ts", "test/draw.test.ts"],
  ["draw: the first block after, not a later one", `if ((await b.at(mid)).timestamp >= t) hi = mid; else lo = mid;`, `lo = mid;`, "server/core.ts", "test/draw.test.ts"],
  ["draw check: block made after entries closed", `if (p.block.timestamp < drawAt) return`, `if (false) return`, "shared/draw.ts", "test/draw.test.ts"],
  ["draw check: it is the first such block", `if (p.prev.timestamp >= drawAt) return`, `if (false) return`, "shared/draw.ts", "test/draw.test.ts"],
  ["draw check: the parent is the real parent", `|| p.block.parentHash.toLowerCase() !== p.prev.hash.toLowerCase()) return`, `) return`, "shared/draw.ts", "test/draw.test.ts"],
  ["draw: never twice", `if ((this.eventById(e.id)).drawn_at) return [];`, ``, "server/core.ts", "test/draw.test.ts"],
  ["draw: late payment with no seat goes back", `if (status === "not_picked") this.move(o, ["ticketed"], "releasing", "paid after the draw, no seat left");`, ``, "server/core.ts", "test/draw.test.ts"],
  ["draw: entries capped", `e.capacity * DRAW_ENTRIES_PER_SEAT`, `1e9`, "server/core.ts", "test/draw.test.ts"],
  ["draw: needs pay at the door", `if (e.mode !== "door") throw new Refusal("bad_draw"`, `if (false) throw new Refusal("bad_draw"`, "server/core.ts", "test/draw.test.ts"],
  ["draw: seed stays private until the draw", `if (!e.drawn_at) return { commit };`, `if (false) return { commit };`, "server/core.ts", "test/draw.test.ts"],
  ["draw: cancelling returns entries", `"update tickets set status = 'returned' where order_id = ? and status in ('valid','entry')"`, `"update tickets set status = 'returned' where order_id = ? and status = 'valid'"`, "server/core.ts", "test/draw.test.ts"],
  // The browser wallet and its hub
  ["hub: only WebSocket upgrades pass", `if ((req.headers.upgrade ?? "").toLowerCase() !== "websocket") return refuse`, `if (false) return refuse`, "server/hub.ts", "test/hub.test.ts"],
  ["hub: capped connections", `if (open >= max) {`, `if (false) {`, "server/hub.ts", "test/hub.test.ts"],
  ["hub: hint only for a ready channel to the organizer", `x.state.state_name === "ChannelReady" && x.enabled !== false && x.channel_outpoint && peerIdOf(x.pubkey) === organizerPeer`, `x.channel_outpoint`, "server/hub.ts", "test/hub.test.ts"],
  ["wallet page only: isolation and wider policy", `c.req.path === "/wallet" ? WALLET_HEADERS : HEADERS`, `WALLET_HEADERS`, "server/site.ts", "test/site.test.ts"],
  ["test wallet counts only its own channel", `private mine = (pubkey: string) => !this.organizerPeer || peerIdOf(pubkey) === this.organizerPeer;`, `private mine = (_pubkey: string) => true;`, "server/demo.ts", "test/hub.test.ts"],
  ["backup: no weak passphrase", `if (passphrase.length < 10) throw`, `if (false) throw`, "shared/walletkeys.ts", "test/walletkeys.test.ts"],
  ["backup: only a Kofa backup", `if (!t.startsWith(PREFIX)) throw`, `if (false) throw`, "shared/walletkeys.ts", "test/walletkeys.test.ts"],
  ["hub: room per address", "if ((byAddress.get(who) ?? 0) >= perAddress) return refuse", "if (false) return refuse", "server/hub.ts", "test/hub.test.ts"],
  ["hub: quiet connections closed", "up.setTimeout(idleMs); socket.setTimeout?.(idleMs);", "", "server/hub.ts", "test/hub.test.ts"],
  ["wallet: failed only when Fiber says so", `if (status === "Failed") return`, `if (status === "Failed" || status === "Created") return`, "shared/walletpay.ts", "test/walletpay.test.ts"],
  ["wallet: locked only after a few looks", `status === "Inflight" && look >= 3`, `status === "Inflight"`, "shared/walletpay.ts", "test/walletpay.test.ts"],
  ["wallet: lost answer is not a failure", "sendFailed && /not found/i.test(lookupError)", "sendFailed", "shared/walletpay.ts", "test/walletpay.test.ts"],
  ["wallet: no closing while money is locked", "if (locked > 0) return", "if (false) return", "shared/walletpay.ts", "test/walletpay.test.ts"],
  ["wallet: no closing while paying", "if (paying > 0) return", "if (false) return", "shared/walletpay.ts", "test/walletpay.test.ts"],
  ["wallet: route needs both channels", "if (!payee || !myChannel || !hubToOrganizer || payee === hubPubkey) return null;", "if (!payee) return null;", "shared/walletpay.ts", "test/walletpay.test.ts"],
  // Offline gate
  ["offline: old check-ins refused", `scannedAt < this.now() - OFFLINE_MAX_MS`, `false`, "server/core.ts", "test/offline.test.ts"],
  ["offline: QR checked at scan time", `const sig = verifyGateCode(c, t.pubkey, when);`, `const sig = verifyGateCode(c, t.pubkey, this.now());`, "server/core.ts", "test/offline.test.ts"],
  ["offline: list only for its event", `where t.event_id = ? and t.status in ('valid','used')`, `where t.status in ('valid','used')`, "server/core.ts", "test/offline.test.ts"],
  ["a hidden event stays hidden", `where id = ? and listed >= 0`, `where id = ?`],
  ["capacity check", `if (this.seatsTaken(e.id) >= (live.draw_at && !live.drawn_at ? e.capacity * DRAW_ENTRIES_PER_SEAT : e.capacity))`, `if (false)`],
  ["device limit", `>= e.per_device)`, `>= 999)`],
  ["room check", `+ o.amount > room`, `+ o.amount > Infinity`],
  ["ticket before payment", `if (inv.status === "Received") return this.issue(o);`, `return this.issue(o);`],
  ["cheap invoice check", `if (inv.amount !== o.amount)`, `if (false)`],
  ["cancel before freeing seat", `return void this.move(o, ["waiting"], "releasing", "not paid in time");`, `return void this.move(o, ["waiting"], "expired", "x");`],
  ["signature check", `if (sig === "bad_signature") return no`, `if (false) return no`],
  ["stale QR check", `if (sig === "stale") return no`, `if (false) return no`],
  ["secret check", `raw.length !== 32 || hashSecret(raw) !== o.hash`, `false`],
  ["lock still there", `if (inv === null || (inv &&`, `if (false && (inv &&`],
  ["double request", `if (same) return same;`, ``],
  ["unpaid deadline", `inv.status === "Expired" || late`, `inv.status === "Expired"`],
  ["collect deadline", ` || now > o.pay_by + LONGEST_LOCK_MS`, ``],
  ["status must match to move", ' and status in (${from.map(() => "?").join(",")})`).run(to, this.now(), o.id, ...from)', "`).run(to, this.now(), o.id)"],
  ["own gates only", ` and event_id = ?").run(gateId, eventId)`, `").run(gateId)`],
  ["secret forgotten", `this.db.prepare("update orders set secret = null where id = ?").run(o.id)`, `0`],
  ["stuck money is reported", `(status in ('releasing','collecting') and updated_at < ?)`, `(0 and updated_at < ?)`],
  ["key used for two events", `if (same && same.event_id !== e.id)`, `if (false)`],
  ["single use", `where id = ? and status = 'valid'").run(at, gate.label, t.id).changes) return false;`, `where id = ?").run(at, gate.label, t.id).changes) return false;`],
  ["other event", `if (t.event_id !== event.id)`, `if (false)`],
  ["secret saved at scan", `this.db.prepare("update orders set secret = ? where id = ?").run(secret, o.id);`, ``],
  ["revoked gate", ` and revoked = 0`, ``],
  ["gate rechecked mid-scan", `this.asGate(gateKey); // checked again`, `// checked again`],
  ["release no-shows", `        this.closeFinishedEvents();`, ``],
  ["scan replay only for the same gate", ` || a.gate_id !== gateId`, ``],
  ["scan replay expires", ` || this.now() - a.at > REPLAY_MS`, ``],
  ["one event per key", `if (had) return { event: had, adminKey: e.adminKey! };`, ``],
  ["gate key stays with its event", `had.event_id !== eventId || had.revoked`, `false`],
  ["scan replay only for its own ticket", ` || a.ticket_id !== ticketId`, ``],
  ["weak event keys refused", `if (e.adminKey !== undefined && !strong(e.adminKey))`, `if (false)`],
  ["weak gate keys refused", `if (chosen !== undefined && !strong(chosen))`, `if (false)`],
  ["key repeats refused", ` && new Set(k).size >= 16`, ``],
  ["lost is flagged", `if (inv?.status !== "Received" || now > o.pay_by + LONGEST_LOCK_MS) {`, `if (false) {`],
  ["hand back needs the ticket's key", `throw new Refusal("forbidden", "Only the phone`, `void new Refusal("forbidden", "Only the phone`],
  ["hand back needs a fresh request", `if (t.status === "given_back") return;\n    if (sig === "stale") throw`, `if (t.status === "given_back") return;\n    if (false) throw`],
  ["hand back only before the scan", `set status = 'given_back' where id = ? and status in ('valid','entry')`, `set status = 'given_back' where id = ?`],
  ["hand back not for pay now", `if (o.mode !== "door") throw`, `if (false) throw`],
  ["channel: ready means done", `normal.some((c) => c.state.state_name === "ChannelReady")`, `false`, CHANNEL],
  ["channel: opening in progress counts", `[...normal, ...pending]`, `[...normal]`, CHANNEL],
  ["channel: one asker", `if (!d.intent.create({ at })) return "waiting";`, `d.intent.create({ at });`, CHANNEL],
  ["channel: lost answer not repeated", `  if (asked) {\n`, `  if (false as boolean && asked) {\n`, CHANNEL],
  ["channel: old failures ignored", `>= asked.at - 60_000`, `>= 0`, CHANNEL],
  ["hosted: volume required", `if (!disk) return`, `if (false) return`, CHANNEL],
];
// `--check`: only confirm every cut still matches the code once, without running tests (seconds, not minutes).
if (process.argv.includes("--check")) {
  let bad = 0;
  for (const [name, from, , file = "server/core.ts"] of cuts) {
    const n = fs.readFileSync(file, "utf8").split(from).length - 1;
    if (n !== 1) { bad++; console.log(`found ${n} times: ${name}`); }
  }
  fs.rmSync(copy, { recursive: true, force: true });
  console.log(bad ? `${bad} cuts need fixing` : `all ${cuts.length} cuts match once`);
  process.exit(bad ? 1 : 0);
}
// A crash is not a catch: only count runs where tests really ran and at least one failed.
const run = (...tests) => {
  const r = spawnSync(process.execPath, ["node_modules/vitest/vitest.mjs", "run", "--root", copy, ...tests], { encoding: "utf8", timeout: 180_000, env: { ...process.env, NO_COLOR: "1" } });
  const count = (w) => Number(new RegExp(`Tests .*?(\\d+) ${w}`).exec(r.stdout)?.[1] ?? 0);
  return { passed: count("passed"), failed: count("failed"), out: r.stdout + r.stderr };
};
const base = run(...new Set([...Object.values(TESTS), PAYOUT, "test/stablecoin.test.ts", "test/pass.test.ts", "test/draw.test.ts", "test/offline.test.ts"]));
if (!base.passed || base.failed) { console.error(`Tests must pass before this check means anything.\n${base.out}`); process.exit(1); }
console.log(`${base.passed} tests pass with every check in place`);
let missed = 0;
try {
  for (const [name, from, to, file = "server/core.ts", tests = TESTS[file]] of cuts) {
    const f = `${copy}/${file}`, src = fs.readFileSync(file, "utf8");
    if (src.split(from).length !== 2) throw new Error("not found exactly once: " + name);
    fs.writeFileSync(f, src.replace(from, () => to));
    const r = run(tests);
    fs.writeFileSync(f, src);
    if (!r.passed && !r.failed) throw new Error(`tests did not run for "${name}"\n${r.out}`);
    const caught = r.failed > 0;
    if (!caught) missed++;
    console.log(caught ? `caught (${r.failed} failed)` : "MISSED", "-", name);
  }
} finally { fs.rmSync(copy, { recursive: true, force: true }); }
process.exitCode = missed ? 1 : 0;
console.log(missed ? `${missed} missed` : "every removed check was caught");
