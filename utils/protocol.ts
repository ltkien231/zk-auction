/**
 * Core protocol functions for the reverse auction (min: the lowest bid wins), Stage-2-only,
 * without NIZK proofs.
 *
 * Reverse auction (as in SBRAC): d_ij = p_ij ∨ d_i(←j), with d_i0 = 0 (everyone starts in the
 * race); d_ij = 0 iff V_i is still in the race and its bit is 0.
 *   - d_ij = 0: 0-cryptogram b_ij = x_ij·R_ij (does not cancel)
 *   - d_ij = 1: 1-cryptogram b_ij = x_ij·Y_ij (cancels in the sum)
 * So Σ_i b_ij = O iff every d_ij = 1, and the AV-net computes T_j = AND_i d_ij, which is bit j of
 * the winning (lowest) bid. T_j = 0 marks a deciding position; T_0 = 0 (virtual).
 *
 * Everything here is pure: no function mutates its arguments. Bidder state across rounds
 * (the d history) is kept by the Bidder class in bidder.ts.
 * Variable names follow the paper; additive EC notation.
 *
 * Indexing conventions:
 *   - Bit positions j ∈ [1, c], j = 1 is the MSB. j = 0 is the virtual deciding position.
 *   - Values that exist for j ∈ [0, c] (x, r, X, R, d, T) are stored at index j (length c + 1).
 *   - Values that exist only for j ∈ [1, c] (p_ij, α, β, ε) are stored at index j − 1 (length c).
 *   - Bidders are stored in registration order; array index k corresponds to V_{k+1}.
 */
import { G_POINT, G_ZERO } from "./constants";
import { G1Point, randomScalar, scalarMul, pointAdd, pointSub, intToBitsMSB } from "./math";

// ─── Types ───────────────────────────────────────────────────────────────────

/** Bit commitment ε_ij = (E_ij, A_ij, B_ij) = ((α·β + p)·G, α·G, β·G). */
export type Epsilon = { E: G1Point; A: G1Point; B: G1Point };

/** Secrets of bidder V_i, fixed at creation. */
export type BidderSecret = {
  readonly p: number;                 // bid
  readonly pBits: readonly number[];  // p_ij at index j − 1 (length c)
  readonly alpha: readonly bigint[];  // α_ij at index j − 1 (length c)
  readonly beta: readonly bigint[];   // β_ij at index j − 1 (length c)
  readonly x: readonly bigint[];      // x_ij at index j, j ∈ [0, c]
  readonly r: readonly bigint[];      // r_ij at index j, j ∈ [0, c]
};

/** Data V_i publishes at registration (Phase 2). */
export type BidderRegistration = {
  readonly epsilon: readonly Epsilon[]; // ε_ij at index j − 1 (length c)
  readonly X: readonly G1Point[];       // X_ij at index j, j ∈ [0, c]
  readonly R: readonly G1Point[];       // R_ij at index j, j ∈ [0, c]
  readonly b0: G1Point;                 // virtual 0-cryptogram b_i0 = x_i0·R_i0 (d_i0 = 0)
};

/** Largest c for which a bid fits exactly in a JS number. */
export const MAX_BIT_LENGTH = 53;

// ─── Primitives ──────────────────────────────────────────────────────────────

/** ε_ij = ((α·β + p)·G, α·G, β·G). */
export function commitBit(pBit: number, alpha: bigint, beta: bigint): Epsilon {
  return {
    E: pointAdd(scalarMul(G_POINT, alpha * beta), pBit === 1 ? G_POINT : G_ZERO),
    A: scalarMul(G_POINT, alpha),
    B: scalarMul(G_POINT, beta),
  };
}

/** Which bit ε encodes, given α (test helper): 0 if E = α·B, 1 if E − G = α·B, else null. */
export function openBit(eps: Epsilon, alpha: bigint): 0 | 1 | null {
  if (!scalarMul(G_POINT, alpha).equals(eps.A)) return null;
  const aB = scalarMul(eps.B, alpha);
  if (eps.E.equals(aB)) return 0;
  if (pointSub(eps.E, G_POINT).equals(aB)) return 1;
  return null;
}

/** Y_ij = Σ_{k<i} X_kj − Σ_{k>i} X_kj. `Xj[k]` = X_kj for a fixed j; i is an array index. */
export function computeY(Xj: readonly G1Point[], i: number): G1Point {
  let Y = G_ZERO;
  for (let k = 0; k < Xj.length; k++) {
    if (k < i) Y = pointAdd(Y, Xj[k]);
    else if (k > i) Y = pointSub(Y, Xj[k]);
  }
  return Y;
}

/**
 * Q_ij = 2·Σ_{k<i} X_kj + X_ij, the value the contract hashes at registration (Y_ij = Q_ij − S_j).
 * Only the X_kj of bidders registered before V_i (and V_i itself) are used.
 */
export function computeQ(Xj: readonly G1Point[], i: number): G1Point {
  let P = G_ZERO;
  for (let k = 0; k < i; k++) P = pointAdd(P, Xj[k]);
  return pointAdd(pointAdd(P, P), Xj[i]);
}

/** ←j: largest k < j with T_k = 0, i.e. the latest deciding position (T[0] = 0, so the result is at least 0). */
export function prevDecidingPosition(T: readonly number[], j: number): number {
  for (let k = j - 1; k > 0; k--) if (T[k] === 0) return k;
  return 0;
}

/** j*: last deciding position in T_0 … T_{T.length−1}. */
export const lastDecidingPosition = (T: readonly number[]): number => prevDecidingPosition(T, T.length);

/** d_ij = p_ij ∨ d_i(←j): 0 iff still in the race and the bit is 0. */
export const computeD = (pBit: number, dPrev: number): number => pBit | dPrev;

/** b_ij = x_ij·R_ij (0-cryptogram) if d_ij = 0, else x_ij·Y_ij (1-cryptogram). */
export function cryptogram(d: number, x: bigint, R: G1Point, Y: G1Point): G1Point {
  return d === 0 ? scalarMul(R, x) : scalarMul(Y, x);
}

/** T_j = AND_i d_ij: 1 if Σ_i b_ij = O (all 1-cryptograms), else 0. */
export function tally(bs: readonly G1Point[]): number {
  return bs.reduce(pointAdd, G_ZERO).equals(G_ZERO) ? 1 : 0;
}

/** Winning (lowest) price from T_1 … T_c (MSB-first; T[0] is ignored). */
export function bitsToPrice(T: readonly number[]): number {
  let price = 0;
  for (let j = 1; j < T.length; j++) price = price * 2 + T[j];
  return price;
}

/** Largest allowed bid: a winning bid of 2^c − 1 (all ones) would have no deciding position. */
export const maxBid = (c: number): number => 2 ** c - 2;

/** Winner reveal check: R_ij* = r·G and b_ij* = r·X_ij*. */
export function verifyReveal(X: G1Point, R: G1Point, b: G1Point, r: bigint): boolean {
  return scalarMul(G_POINT, r).equals(R) && scalarMul(X, r).equals(b);
}

// ─── Bidder steps ────────────────────────────────────────────────────────────

/** Phase 2 (client side): sample secrets and build the registration data. */
export function createBidder(p: number, c: number): { secret: BidderSecret; reg: BidderRegistration } {
  if (!Number.isInteger(c) || c < 1 || c > MAX_BIT_LENGTH) {
    throw new Error(`Bit length must be an integer in [1, ${MAX_BIT_LENGTH}], got ${c}`);
  }
  if (!Number.isInteger(p) || p < 1 || p > maxBid(c)) {
    throw new Error(`Bid must be an integer in [1, 2^${c} - 2], got ${p}`);
  }
  const pBits = intToBitsMSB(p, c);
  const alpha = pBits.map(() => randomScalar());
  const beta  = pBits.map(() => randomScalar());
  const epsilon = pBits.map((bit, k) => commitBit(bit, alpha[k], beta[k]));

  const x = Array.from({ length: c + 1 }, () => randomScalar());
  const r = Array.from({ length: c + 1 }, () => randomScalar());
  const X = x.map((s) => scalarMul(G_POINT, s));
  const R = r.map((s) => scalarMul(G_POINT, s));
  const b0 = scalarMul(R[0], x[0]);

  return {
    secret: { p, pBits, alpha, beta, x, r },
    reg: { epsilon, X, R, b0 },
  };
}

/**
 * Phase 3 (client side), round j: compute d_ij and b_ij.
 * @param secret  the bidder's secrets
 * @param i       the bidder's index (registration order)
 * @param Xj      X_kj of every bidder k for this j
 * @param R_ij    the bidder's own R_ij
 * @param dPrev   d_i(←j), the bidder's d at the previous deciding position
 * @param j       bit position, j ∈ [1, c]
 */
export function computeRound(
  secret: BidderSecret,
  i: number,
  Xj: readonly G1Point[],
  R_ij: G1Point,
  dPrev: number,
  j: number,
): { d: number; b: G1Point } {
  const d = computeD(secret.pBits[j - 1], dPrev);
  return { d, b: cryptogram(d, secret.x[j], R_ij, computeY(Xj, i)) };
}
