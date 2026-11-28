/**
 * Off-chain auction simulator built on the Bidder class.
 * Plays the role of the contract (bulletin board + tally) so the protocol can be
 * tested end to end without a blockchain.
 */
import { G1Point } from "./math";
import { Bidder } from "./bidder";
import { BidderRegistration, bitsToPrice, lastDecidingPosition, tally, verifyReveal } from "./protocol";

/** Full public transcript of one auction run. */
export type AuctionTranscript = {
  c: number;
  registrations: BidderRegistration[];
  b: G1Point[][];       // b[k][j] = b_ij of V_{k+1}; b[k][0] = b_i0
  T: number[];          // T_j, T[0] = 1 (virtual)
  jStar: number;        // last deciding position
  winningPrice: number;
};

/**
 * Simulate Phases 2–4: register, run c rounds, then let every bidder that believes it won
 * reveal r_ij*. Returns the transcript, the Bidder objects, and the indices whose reveal
 * verified (more than one on a tie).
 */
export function runAuction(bids: number[], c: number) {
  if (bids.length < 2) throw new Error("Need at least 2 bidders");

  // Phase 2: register in order; the index is the registration order.
  const bidders = bids.map((p) => new Bidder(p, c));
  bidders.forEach((v, k) => v.setIndex(k));
  const registrations = bidders.map((v) => v.registrationPoints);

  // Phase 3: rounds j = 1 … c.
  const b: G1Point[][] = registrations.map((reg) => [reg.b0]);
  const T: number[] = [1];
  for (let j = 1; j <= c; j++) {
    const Xj = registrations.map((reg) => reg.X[j]);
    const round = bidders.map((v) => v.cryptogramPoint(j, Xj, T));
    round.forEach((bij, k) => b[k].push(bij));
    T.push(tally(round));
  }

  const jStar = lastDecidingPosition(T);
  const transcript: AuctionTranscript = { c, registrations, b, T, jStar, winningPrice: bitsToPrice(T) };

  // Phase 4: claimants reveal r_ij*; the "contract" verifies against the transcript.
  const winners = bidders
    .map((v, k) => {
      if (!v.isWinner(jStar)) return -1;
      const ok = verifyReveal(registrations[k].X[jStar], registrations[k].R[jStar], b[k][jStar], v.reveal(jStar));
      return ok ? k : -1;
    })
    .filter((k) => k >= 0);

  return { transcript, bidders, winners };
}
