// Removes one safety check at a time, in a throwaway copy of the code, and confirms a test notices.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
const copy = "node_modules/.guards";
fs.rmSync(copy, { recursive: true, force: true });
for (const d of ["server", "shared", "scripts", "test"]) fs.cpSync(d, `${copy}/${d}`, { recursive: true });
fs.cpSync("web/public", `${copy}/web/public`, { recursive: true });
// A cut applies to server/core.ts unless it names another file; each file has the test that must notice.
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
  ["a hidden event stays hidden", `where id = ? and listed >= 0`, `where id = ?`],
  ["capacity check", `if (this.seatsTaken(e.id) >= e.capacity)`, `if (false)`],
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
  ["hand back needs a fresh request", `if (sig === "stale") throw`, `if (false) throw`],
  ["hand back only before the scan", `set status = 'given_back' where id = ? and status = 'valid'`, `set status = 'given_back' where id = ?`],
  ["hand back not for pay now", `if (o.mode !== "door") throw`, `if (false) throw`],
  ["channel: ready means done", `normal.some((c) => c.state.state_name === "ChannelReady")`, `false`, CHANNEL],
  ["channel: opening in progress counts", `[...normal, ...pending]`, `[...normal]`, CHANNEL],
  ["channel: one asker", `if (!d.intent.create({ at })) return "waiting";`, `d.intent.create({ at });`, CHANNEL],
  ["channel: lost answer not repeated", `  if (asked) {\n`, `  if (false as boolean && asked) {\n`, CHANNEL],
  ["channel: old failures ignored", `>= asked.at - 60_000`, `>= 0`, CHANNEL],
  ["hosted: volume required", `if (!disk) return`, `if (false) return`, CHANNEL],
];
// A crash is not a catch: only count runs where tests really ran and at least one failed.
const run = (...tests) => {
  const r = spawnSync(process.execPath, ["node_modules/vitest/vitest.mjs", "run", "--root", copy, ...tests], { encoding: "utf8", timeout: 180_000, env: { ...process.env, NO_COLOR: "1" } });
  const count = (w) => Number(new RegExp(`Tests .*?(\\d+) ${w}`).exec(r.stdout)?.[1] ?? 0);
  return { passed: count("passed"), failed: count("failed"), out: r.stdout + r.stderr };
};
const base = run(...new Set(Object.values(TESTS)));
if (!base.passed || base.failed) { console.error(`Tests must pass before this check means anything.\n${base.out}`); process.exit(1); }
console.log(`${base.passed} tests pass with every check in place`);
let missed = 0;
try {
  for (const [name, from, to, file = "server/core.ts"] of cuts) {
    const f = `${copy}/${file}`, src = fs.readFileSync(file, "utf8");
    if (src.split(from).length !== 2) throw new Error("not found exactly once: " + name);
    fs.writeFileSync(f, src.replace(from, () => to));
    const r = run(TESTS[file]);
    fs.writeFileSync(f, src);
    if (!r.passed && !r.failed) throw new Error(`tests did not run for "${name}"\n${r.out}`);
    const caught = r.failed > 0;
    if (!caught) missed++;
    console.log(caught ? `caught (${r.failed} failed)` : "MISSED", "-", name);
  }
} finally { fs.rmSync(copy, { recursive: true, force: true }); }
process.exitCode = missed ? 1 : 0;
console.log(missed ? `${missed} missed` : "every removed check was caught");
