// Sends CKB on the test network from a connected wallet to an address. Loaded only on the funding page.
import { ccc } from "@ckb-ccc/ccc";

export { ccc };
export const testnet = () => new ccc.ClientPublicTestnet();

/** The JoyID wallet, on the test network. Signing happens in JoyID's own window; Kofa never sees the keys. */
export const joyId = (client: ccc.Client) => new ccc.JoyId.CkbSigner(client, "Kofa", `${location.origin}/icon.svg`);

/** Builds one transfer and has the wallet sign it. Nothing leaves the wallet yet. */
export async function signCkb(signer: ccc.Signer, to: string, ckb: number): Promise<ccc.Transaction> {
  const { script } = await ccc.Address.fromString(to, signer.client);
  const tx = ccc.Transaction.from({ outputs: [{ lock: script, capacity: ccc.fixedPointFrom(String(ckb)) }], outputsData: ["0x"] });
  await tx.completeInputsByCapacity(signer);
  await tx.completeFeeBy(signer);
  return signer.signTransaction(tx);
}
/** Sends a signed transfer. The hash comes back once a CKB node accepts it into its pool, not once it's on chain. */
export const broadcast = (client: ccc.Client, signed: ccc.Transaction): Promise<string> => client.sendTransaction(signed);
/** Where a sent transfer is: "pending", "proposed", "committed", "rejected", "unknown", or null if the node has none. */
export async function txStatus(client: ccc.Client, hash: string): Promise<string | null> {
  return (await client.getTransaction(hash))?.status ?? null;
}
/** Whether a string is a real CKB address (its checksum included). */
export async function isAddress(client: ccc.Client, address: string): Promise<boolean> {
  try { await ccc.Address.fromString(address, client); return true; } catch { return false; }
}

/** CKB at an address, on chain. */
export async function balanceOf(client: ccc.Client, address: string): Promise<number> {
  const { script } = await ccc.Address.fromString(address, client);
  return Number(await client.getBalance([script])) / 1e8;
}
