// Proves on the running nodes that the server's tokens can do their job and nothing more.
import { Refused } from "./channel-step.ts";
import { RIGHTS, mint, ownerToken } from "./tokens.mjs";
import { URLS, rpc } from "./rpc.mjs";
const O = URLS.organizer, G = URLS.guest, hash = `0x${"44".repeat(32)}`;
const org = mint("organizer", RIGHTS.organizer), guest = mint("guest", RIGHTS.guest), payout = mint("payout", RIGHTS.payout);
let bad = 0;
async function t(want, what, url, method, params, token) {
  const err = await rpc(url, method, params, token).then(() => null, (x) => x);
  const e = err?.message ?? "";
  const got = /unauthorized/i.test(e) ? "refused" : err && !(err instanceof Refused) ? "no answer" : "allowed"; // only the node's own reply counts
  if (got !== want) bad++;
  console.log(got === want ? "ok  " : "BAD ", got.padEnd(8), what, e && got === "allowed" ? `(reached the node: ${e.slice(0, 60)})` : "");
}
// None of these can move money: each has missing or made-up details.
await t("refused", "no token reads channels", O, "list_channels", {}, "");
await t("refused", "no token on the demo wallet", G, "list_channels", {}, "");
await t("refused", "demo wallet's token on the organizer's node", O, "list_channels", {}, guest);
await t("refused", "expired owner token", O, "list_channels", {}, mint("organizer", ['read("channels")'], -1));
await t("allowed", "organizer token reads channels", O, "list_channels", {}, org);
await t("allowed", "organizer token reads an invoice", O, "get_invoice", { payment_hash: hash }, org);
await t("allowed", "organizer token collects", O, "settle_invoice", { payment_hash: hash, payment_preimage: hash }, org);
await t("allowed", "organizer token cancels", O, "cancel_invoice", { payment_hash: hash }, org);
await t("refused", "organizer token sends a payment", O, "send_payment", { dry_run: true }, org);
await t("refused", "organizer token sends by route", O, "send_payment_with_router", {}, org);
await t("refused", "organizer token closes a channel", O, "shutdown_channel", {}, org);
await t("refused", "organizer token opens a channel", O, "open_channel", {}, org);
await t("refused", "organizer token changes a channel", O, "update_channel", {}, org);
await t("refused", "organizer token makes a backup", O, "backup", {}, org);
await t("refused", "organizer token disconnects a peer", O, "disconnect_peer", {}, org);
await t("allowed", "demo token pays", G, "send_payment", { dry_run: true }, guest);
await t("refused", "demo token closes a channel", G, "shutdown_channel", {}, guest);
await t("refused", "demo token makes invoices", G, "new_invoice", {}, guest);
await t("allowed", "demo token reads the node's identity (the hub address)", G, "node_info", undefined, guest);
await t("refused", "demo token makes a backup", G, "backup", {}, guest);
await t("allowed", "payout token pays", O, "send_payment", { dry_run: true }, payout);
await t("allowed", "payout token checks a payment", O, "get_payment", { payment_hash: hash }, payout);
await t("refused", "payout token makes invoices", O, "new_invoice", {}, payout);
await t("refused", "payout token collects locked money", O, "settle_invoice", { payment_hash: hash, payment_preimage: hash }, payout);
await t("refused", "payout token cancels a lock", O, "cancel_invoice", { payment_hash: hash }, payout);
await t("refused", "payout token opens a channel", O, "open_channel", {}, payout);
await t("refused", "payout token closes a channel", O, "shutdown_channel", {}, payout);
await t("refused", "payout token reads channels", O, "list_channels", {}, payout);
await t("refused", "payout token on the demo wallet", G, "send_payment", { dry_run: true }, payout);
await t("allowed", "short owner token works for our scripts", O, "node_info", undefined, ownerToken("organizer"));
console.log(bad ? `${bad} WRONG` : "PASS tokens do their job and nothing more");
process.exitCode = bad ? 1 : 0;
