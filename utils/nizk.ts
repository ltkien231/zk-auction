/**
 * NIZK proofs (Fiat-Shamir) for the auction: generic OR-of-AND discrete-log equality proofs
 * (CDS composition of Chaum-Pedersen / Schnorr), plus the statement builders.
 *
 * Mirrors contracts/NIZK.sol (verifier) and the _keyBranches / _bitBranches / _roundBranches /
 * _loseBranches builders in contracts/Auction.sol. Branch order, equation order and the hash encoding must
 * stay identical on both sides.
 *
 * A statement is a list of branches; a branch is a list of equations `pub = w·base` over the
 * branch's witnesses w = 0, 1, …. A proof holds per branch b a challenge e[b] and responses z[b][w].
 * Verification recomputes t = z[b][w]·base − e[b]·pub for every equation and checks
 *   Σ_b e[b] ≡ H(tag, chainId, contract, bidder, j, aux, [base, pub]…, [t]…)  (mod r).
 */
import { Address, Hex, encodeAbiParameters, keccak256, toBytes } from "viem";
import { Fr, G_POINT, G_ZERO } from "./constants";
import { G1Point, pointSub, pointToViem, randomScalar } from "./math";
import type { Epsilon } from "./protocol";

// ─── Types ───────────────────────────────────────────────────────────────────

export type Eq = { base: G1Point; pub: G1Point; w: number };
export type Branch = Eq[];
export type OrProof = { e: bigint[]; z: bigint[][] };

/** Binds a proof to one chain, one contract and one bidder address. */
export type ProofContext = { chainId: bigint; contract: Address; bidder: Address };

export const R_ORDER = Fr.ORDER;

export const TAGS = {
  KEY: keccak256(toBytes("KEY")),
  BIT: keccak256(toBytes("BIT")),
  ROUND: keccak256(toBytes("ROUND")),
  LOSE: keccak256(toBytes("LOSE")),
} as const;

// ─── Helpers ─────────────────────────────────────────────────────────────────

const mod = (a: bigint) => ((a % R_ORDER) + R_ORDER) % R_ORDER;

/** s·P for a secret scalar (constant time). Accepts 0 (noble's multiply rejects it). */
function mulSecret(P: G1Point, s: bigint): G1Point {
  const k = mod(s);
  return k === 0n ? G_ZERO : P.multiply(k);
}

/**
 * s·P for a public scalar (variable time, ~2.4× faster). Only for values that appear in the
 * proof anyway: challenges, responses, and the random values of simulated branches.
 */
function mulPublic(P: G1Point, s: bigint): G1Point {
  return P.multiplyUnsafe(mod(s));
}

const witnessCount = (branch: Branch) => branch.reduce((m, eq) => Math.max(m, eq.w + 1), 0);

const POINT_COMPONENTS = [
  { name: "x_a", type: "bytes32" }, { name: "x_b", type: "bytes32" },
  { name: "y_a", type: "bytes32" }, { name: "y_b", type: "bytes32" },
] as const;

const CHALLENGE_ABI = [
  { type: "bytes32" }, { type: "uint256" }, { type: "address" }, { type: "address" },
  { type: "uint256" }, { type: "uint256" },
  { type: "tuple[]", components: POINT_COMPONENTS },
  { type: "tuple[]", components: POINT_COMPONENTS },
] as const;

/** Fiat-Shamir challenge; same encoding as NIZK.verify: abi.encode(tag, chainid, this, bidder, j, aux, pts, ts). */
export function challenge(
  tag: Hex, ctx: ProofContext, j: number, aux: number, branches: Branch[], ts: G1Point[],
): bigint {
  const pts = branches.flatMap((br) => br.flatMap((eq) => [eq.base, eq.pub]));
  const encoded = encodeAbiParameters(CHALLENGE_ABI, [
    tag, ctx.chainId, ctx.contract, ctx.bidder, BigInt(j), BigInt(aux),
    pts.map(pointToViem), ts.map(pointToViem),
  ]);
  return BigInt(keccak256(encoded)) % R_ORDER;
}

// ─── Generic prover / verifier ───────────────────────────────────────────────

/**
 * Prove that branch `real` holds with `witnesses` (indexed by witness number of that branch).
 * Other branches are simulated. The prover does not check the witnesses: an invalid witness
 * gives a proof that fails verification.
 */
export function proveOr(
  tag: Hex, ctx: ProofContext, j: number, aux: number,
  branches: Branch[], real: number, witnesses: readonly bigint[],
): OrProof {
  if (real < 0 || real >= branches.length) throw new Error(`Invalid real branch ${real}`);
  if (witnesses.length !== witnessCount(branches[real])) throw new Error("Wrong number of witnesses");

  const e: bigint[] = branches.map(() => 0n);
  const z: bigint[][] = branches.map((br) => Array.from({ length: witnessCount(br) }, () => 0n));
  const k = witnesses.map(() => randomScalar());

  // Simulated branches: random challenge and responses.
  branches.forEach((br, b) => {
    if (b === real) return;
    e[b] = randomScalar();
    z[b] = z[b].map(() => randomScalar());
  });

  const ts: G1Point[] = [];
  branches.forEach((br, b) => {
    for (const eq of br) {
      ts.push(b === real
        ? mulSecret(eq.base, k[eq.w])
        : pointSub(mulPublic(eq.base, z[b][eq.w]), mulPublic(eq.pub, e[b])));
    }
  });

  const h = challenge(tag, ctx, j, aux, branches, ts);
  e[real] = mod(h - e.reduce((s, x, b) => (b === real ? s : s + x), 0n));
  z[real] = k.map((kw, w) => mod(kw + e[real] * witnesses[w]));
  return { e, z };
}

/** Verify an OR proof; mirrors NIZK.verify in Solidity. */
export function verifyOr(
  tag: Hex, ctx: ProofContext, j: number, aux: number, branches: Branch[], proof: OrProof,
): boolean {
  if (proof.e.length !== branches.length || proof.z.length !== branches.length) return false;
  if (branches.some((br, b) => proof.z[b].length !== witnessCount(br))) return false;

  const ts: G1Point[] = [];
  let sumE = 0n;
  for (let b = 0; b < branches.length; b++) {
    const e = proof.e[b];
    if (e < 0n || e >= R_ORDER) return false;
    sumE = mod(sumE + e);
    for (const eq of branches[b]) {
      const z = proof.z[b][eq.w];
      if (z < 0n || z >= R_ORDER) return false;
      ts.push(pointSub(mulPublic(eq.base, z), mulPublic(eq.pub, e)));
    }
  }
  return sumE === challenge(tag, ctx, j, aux, branches, ts);
}

// ─── Statements (must match Auction.sol) ─────────────────────────────────────

/** π_key(j): X_j = x·G ∧ R_j = r·G; for j = 0 also b_0 = x·R_0 (π_0). Witnesses (x, r). */
export function keyBranches(j: number, X: G1Point, R: G1Point, b0: G1Point): Branch[] {
  const br: Branch = [{ base: G_POINT, pub: X, w: 0 }, { base: G_POINT, pub: R, w: 1 }];
  if (j === 0) br.push({ base: R, pub: b0, w: 0 });
  return [br];
}

/** π_bit: [A = α·G ∧ E = α·B] ∨ [A = α·G ∧ E − G = α·B]. Witness α. Branch index = bit. */
export function bitBranches(eps: Epsilon): Branch[] {
  return [
    [{ base: G_POINT, pub: eps.A, w: 0 }, { base: eps.B, pub: eps.E, w: 0 }],
    [{ base: G_POINT, pub: eps.A, w: 0 }, { base: eps.B, pub: pointSub(eps.E, G_POINT), w: 0 }],
  ];
}

/** Public inputs of π_ij; p = ←j. */
export type RoundStatement = {
  eps: Epsilon;
  Xj: G1Point; Rj: G1Point; Yj: G1Point; bj: G1Point;
  Xp: G1Point; Rp: G1Point; Yp: G1Point; bp: G1Point;
};

/**
 * π_ij for d_ij = p_ij ∨ d_i(←j), witnesses (x_j, x_p, α_j). x·R is the 0-cryptogram, x·Y the
 * 1-cryptogram:
 *   0: in race (d_p = 0), p_ij = 0 → d = 0    b_j = x_j·R_j, b_p = x_p·R_p, ε_j encodes 0
 *   1: in race (d_p = 0), p_ij = 1 → d = 1    b_j = x_j·Y_j, b_p = x_p·R_p, ε_j encodes 1
 *   2: already lost (d_p = 1) → d = 1           b_j = x_j·Y_j, b_p = x_p·Y_p
 */
export function roundBranches(s: RoundStatement): Branch[] {
  const { eps } = s;
  return [
    [
      { base: G_POINT, pub: s.Xj, w: 0 }, { base: s.Rj, pub: s.bj, w: 0 },
      { base: G_POINT, pub: s.Xp, w: 1 }, { base: s.Rp, pub: s.bp, w: 1 },
      { base: G_POINT, pub: eps.A, w: 2 }, { base: eps.B, pub: eps.E, w: 2 },
    ],
    [
      { base: G_POINT, pub: s.Xj, w: 0 }, { base: s.Yj, pub: s.bj, w: 0 },
      { base: G_POINT, pub: s.Xp, w: 1 }, { base: s.Rp, pub: s.bp, w: 1 },
      { base: G_POINT, pub: eps.A, w: 2 }, { base: eps.B, pub: pointSub(eps.E, G_POINT), w: 2 },
    ],
    [
      { base: G_POINT, pub: s.Xj, w: 0 }, { base: s.Yj, pub: s.bj, w: 0 },
      { base: G_POINT, pub: s.Xp, w: 1 }, { base: s.Yp, pub: s.bp, w: 1 },
    ],
  ];
}

/** Which branch of π_ij is real, from p_ij and d_i(←j). */
export const roundBranchIndex = (pBit: number, dPrev: number): number => (dPrev === 1 ? 2 : pBit === 0 ? 0 : 1);

/**
 * π_lose at the last deciding position j*: X_j* = x·G ∧ b_j* = x·Y_j*. Witness x_ij*.
 * Shows that b_ij* is a 1-cryptogram (d_ij* = 1); only a loser can prove it.
 */
export function loseBranches(X: G1Point, Y: G1Point, b: G1Point): Branch[] {
  return [[{ base: G_POINT, pub: X, w: 0 }, { base: Y, pub: b, w: 0 }]];
}
