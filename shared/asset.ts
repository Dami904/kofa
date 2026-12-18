// The coins a ticket can be priced in. Both have 8 decimals: amounts are kept in base units (1 = 0.00000001).

export type Asset = "CKB" | "RUSD";
export const ASSETS: readonly Asset[] = ["CKB", "RUSD"];
/** The coins the site offers. RUSD works on the server and in the wallet's code, but is switched off until test RUSD
 * can be had and an RUSD payment has been tried live (docs/LIMITATIONS.md). Add "RUSD" here to switch it on. */
export const OFFERED: readonly Asset[] = ["CKB"];
export const UNIT = 100_000_000;

export interface Script { code_hash: string; hash_type: "type" | "data" | "data1" | "data2"; args: string }
/**
 * RUSD is Stable++'s US-dollar stablecoin, on Fiber's testnet token list (the node's `udt_cfg_infos`).
 * `molecule` is how an invoice names it (its `udt_script` attribute), checked on our node on 18 December.
 */
export const RUSD = {
  script: { code_hash: "0x1142755a044bf2ee358cba9f2da187ce928c91cd4dc8692ded0337efa677d21a", hash_type: "type", args: "0x878fcc6f1f08d48e87bb1c3b3d5083f23f8a39c5d5c764f253b55b998526439b" } as Script,
  molecule: "0x550000001000000030000000310000001142755a044bf2ee358cba9f2da187ce928c91cd4dc8692ded0337efa677d21a0120000000878fcc6f1f08d48e87bb1c3b3d5083f23f8a39c5d5c764f253b55b998526439b",
};

/** The token script for an asset; null means plain CKB. */
export const udtOf = (a: Asset): Script | null => (a === "RUSD" ? RUSD.script : null);
/** Which asset an invoice or channel token is, from its script or molecule; null when it is a token we don't take. */
export function assetOf(udt: Script | string | null | undefined): Asset | null {
  if (!udt) return "CKB";
  if (typeof udt === "string") return udt.toLowerCase() === RUSD.molecule ? "RUSD" : null;
  const r = RUSD.script;
  return udt.code_hash.toLowerCase() === r.code_hash && udt.hash_type === r.hash_type && udt.args.toLowerCase() === r.args ? "RUSD" : null;
}
/** "5 CKB", "2.5 RUSD". */
export const money = (base: number, a: Asset) => `${(base / UNIT).toLocaleString("en", { maximumFractionDigits: 8 })} ${a}`;
