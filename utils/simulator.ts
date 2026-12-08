/**
 * Off-chain auction simulator built on the Bidder class.
 * Plays the role of the contract (bulletin board, proof verification, tally) so the protocol
 * can be tested end to end without a blockchain.
 */
import { Address } from "viem";
import { G1Point } from "./math";
import { Bidder } from "./bidder";
import {
  BidderRegistration, bitsToPrice, computeY, lastDecidingPosition, prevDecidingPosition, tally, verifyReveal,
} from "./protocol";
import { ProofContext, TAGS, bitBranches, keyBranches, roundBranches, verifyOr } from "./nizk";

/** Full public transcript of one auction run. */
export type AuctionTranscript = {
  c: number;
  registrations: BidderRegistration[];
  b: G1Point[][];       // b[k][j] = b_ij of V_{k+1}; b[k][0] = b_i0
  T: number[];          // T_j = AND_i d_ij = bit j of the winning bid; T[0] = 0 (virtual)
  jStar: number;        // last deciding position
  winningPrice: number;
};

/** Context used by the simulator: Hardhat's chain id, a dummy contract, one address per bidder. */
export function simulatorContext(k: number): ProofContext {
  return {
    chainId: 31337n,
    contract: "0x00000000000000000000000000000000000000a1",
    bidder: `0x${(k + 1).toString(16).padStart(40, "0")}` as Address,
  };
}

/**
 * Simulate Phases 2–4: register (verifying π_key, π_bit), run c rounds (verifying π_ij),
 * then let every bidder that believes it won reveal r_ij*. Throws on any invalid proof.
 * Returns the transcript, the Bidder objects, and the indices whose reveal verified.
 */
export function runAuction(bids: number[], c: number) {
  if (bids.length < 2) throw new Error("Need at least 2 bidders");

  // Phase 2: register in order; the index is the registration order.
  const bidders = bids.map((p) => new Bidder(p, c));
  bidders.forEach((v, k) => {
    v.setContext(simulatorContext(k));
    v.setIndex(k);
  });
  const registrations = bidders.map((v) => v.registrationPoints);

  bidders.forEach((v, k) => {
    const reg = registrations[k];
    const ctx = v.context;
    const { keyProofs, bitProofs } = v.registrationProofs();
    reg.X.forEach((X, j) => {
      if (!verifyOr(TAGS.KEY, ctx, j, 0, keyBranches(j, X, reg.R[j], reg.b0), keyProofs[j])) {
        throw new Error(`Invalid key proof: bidder ${k}, j = ${j}`);
      }
    });
    reg.epsilon.forEach((eps, idx) => {
      if (!verifyOr(TAGS.BIT, ctx, idx + 1, 0, bitBranches(eps), bitProofs[idx])) {
        throw new Error(`Invalid bit proof: bidder ${k}, j = ${idx + 1}`);
      }
    });
  });

  // Phase 3: rounds j = 1 … c.
  const column = (j: number) => registrations.map((reg) => reg.X[j]);
  const b: G1Point[][] = registrations.map((reg) => [reg.b0]);
  const T: number[] = [0];
  for (let j = 1; j <= c; j++) {
    const p = prevDecidingPosition(T, j); // the contract's lastDeciding
    const Xj = column(j);
    const Xp = column(p);
    const round = bidders.map((v, k) => {
      const sub = v.roundPoints(j, Xj, Xp, T);
      const reg = registrations[k];
      const ok = verifyOr(TAGS.ROUND, v.context, j, p, roundBranches({
        eps: reg.epsilon[j - 1],
        Xj: reg.X[j], Rj: reg.R[j], Yj: computeY(Xj, k), bj: sub.b,
        Xp: reg.X[p], Rp: reg.R[p], Yp: computeY(Xp, k), bp: b[k][p],
      }), sub.proof);
      if (!ok) throw new Error(`Invalid round proof: bidder ${k}, j = ${j}`);
      return sub.b;
    });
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
