import { describe, expect, it } from "vitest";
import { addressFromSecret } from "../scripts/address.mjs";
import { ckbAddress, lockArgs, newKeys, openBackup, sealBackup } from "../shared/walletkeys.ts";

const hex = (s: string) => Uint8Array.from(Buffer.from(s, "hex"));

describe("the browser wallet's keys", () => {
  it("gives the same CKB testnet address as our node tools, and the faucet paid it", () => {
    // The test key used for the browser node test on 18 December; the faucet's 10,000 CKB arrived at this address.
    const k = hex("c794abdd4325ee3f63f78abca479d45b949a05f0a770861050f9a6b20cb13430");
    expect(ckbAddress(k)).toBe("ckt1qzda0cr08m85hc8jlnfp3zer7xulejywt49kt2rr0vthywaa50xwsq2m0p7enck0hpqgtep0jey9nkhn0p47hwsc98sed");
    expect(lockArgs(k)).toBe("0x5b787d99e2cfb84085e42f964859daf3786bebba");
    for (let i = 0; i < 5; i++) { const n = newKeys(); expect(ckbAddress(n.ckb)).toBe(addressFromSecret(Buffer.from(n.ckb))); }
  });
  it("makes two separate random keys", () => {
    const a = newKeys(), b = newKeys();
    expect(a.ckb).toHaveLength(32);
    expect(a.node).toHaveLength(32);
    expect(Buffer.from(a.ckb).equals(Buffer.from(a.node))).toBe(false);
    expect(Buffer.from(a.ckb).equals(Buffer.from(b.ckb))).toBe(false);
  });
  it("a backup opens only with its passphrase, and gives back exactly the keys", async () => {
    const k = newKeys(), text = await sealBackup(k, "correct horse battery");
    expect(text).toMatch(/^kofa-wallet-1\./);
    expect(text).not.toContain(Buffer.from(k.ckb).toString("hex"));
    const back = await openBackup(text, "correct horse battery");
    expect(Buffer.from(back.ckb).equals(Buffer.from(k.ckb))).toBe(true);
    expect(Buffer.from(back.node).equals(Buffer.from(k.node))).toBe(true);
    await expect(openBackup(text, "wrong")).rejects.toThrow(/passphrase/);
  }, 60_000); // the passphrase is stretched on purpose: slow, especially when every test file runs at once
  it("refuses a backup that was changed, and a weak passphrase", async () => {
    const text = await sealBackup(newKeys(), "correct horse battery");
    const bad = text.slice(0, -4) + (text.endsWith("AAAA") ? "BBBB" : "AAAA");
    await expect(openBackup(bad, "correct horse battery")).rejects.toThrow();
    await expect(openBackup("hello", "x")).rejects.toThrow("That isn't a Kofa wallet backup.");
    await expect(sealBackup(newKeys(), "short")).rejects.toThrow(/at least/);
  }, 60_000);
});
