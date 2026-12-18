// Fair draws for events with more people than seats. Anyone can repeat the draw from what the event page publishes.
//
// 1. When the event is made, the server picks a random seed and publishes only its fingerprint (the commitment).
// 2. Entries close at the draw time. The draw uses the first CKB block made after that moment, which nobody could know
//    before. The server publishes the seed, that block, its parent (made before entries closed, which proves it is the
//    first), and every entry (as a fingerprint of its ticket id).
// 3. Each entry's score is a hash of seed + block hash + entry. The lowest scores win.
// The server can't steer the result: it chose the seed before the block existed, the seed must match the commitment,
// and the block is fixed by the draw time, so there is no block to choose. Anyone can look both blocks up by number.
import { sha256 } from "@noble/hashes/sha2.js";
import { toHex } from "./ticket.ts";

const enc = new TextEncoder();
const h = (s: string) => toHex(sha256(enc.encode(s)));

export const drawCommit = (seed: string) => h(`kofa:draw-commit:v1:${seed}`);
/** What the public list shows for a ticket. Its holder can find themselves; nobody else learns the ticket id. */
export const entryOf = (ticketId: string) => h(`kofa:entry:v1:${ticketId}`);
const score = (seed: string, block: string, entry: string) => h(`kofa:draw:v1:${seed}:${block.toLowerCase()}:${entry}`);

/** The winning entries, best first. */
export function pickWinners(seed: string, blockHash: string, entries: string[], seats: number): string[] {
  return [...new Set(entries)]
    .map((e) => ({ e, s: score(seed, blockHash, e) }))
    .sort((a, b) => (a.s < b.s ? -1 : a.s > b.s ? 1 : 0))
    .slice(0, Math.max(0, seats))
    .map((x) => x.e);
}

export interface Block { number: number; hash: string; parentHash: string; timestamp: number }
export interface DrawProof { commit: string; seed: string; block: Block; prev: Block; seats: number; entries: string[]; winners: string[] }
/** Checks a published draw: the seed matches what was promised, and the winners follow from it. */
export function checkDraw(p: DrawProof, drawAt: number): string | null {
  if (drawCommit(p.seed) !== p.commit) return "The seed doesn't match the fingerprint published before the draw.";
  if (p.block.timestamp < drawAt) return "The block used was made before entries closed.";
  if (!p.prev || p.prev.number !== p.block.number - 1 || p.block.parentHash.toLowerCase() !== p.prev.hash.toLowerCase()) return "The block's parent doesn't match.";
  if (p.prev.timestamp >= drawAt) return "The block used isn't the first block made after entries closed.";
  const again = pickWinners(p.seed, p.block.hash, p.entries, p.seats);
  if (again.length !== p.winners.length || again.some((w, i) => w !== p.winners[i])) return "The winners don't follow from the seed and the block.";
  return null;
}
