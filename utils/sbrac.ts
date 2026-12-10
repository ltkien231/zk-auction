/**
 * Client for contracts/SBRAC.sol, the reimplementation of SBRAC (Chen et al., JISA 2022) used for the
 * attack tests (test/SBRAC.ts) and the gas comparison (scripts/sbrac-gas.ts). Follows Section 4.3 and
 * the Remark / Table 2 of the paper, on BLS12-381 in additive notation.
 */
import { encodeAbiParameters, keccak256, toBytes } from "viem";
import { G_POINT, G_ZERO, G1Point, ProofContext, R_ORDER, intToBitsMSB, pointAdd, pointToViem, proveOr, randomScalar, scalarMul } from "./index";

/** Bit length l of a bid; must match SBRAC.L. */
export const SBRAC_L = 16;
const L = SBRAC_L;

export const SBRAC_TAG_ROUND = keccak256(toBytes("SBRAC_ROUND"));
const mod = (a: bigint) => ((a % R_ORDER) + R_ORDER) % R_ORDER;

// ─── SBRAC client (Section 4.3 and the Remark of the paper) ─────────────────

const POINT = {
  type: "tuple",
  components: [
    { name: "x_a", type: "bytes32" }, { name: "x_b", type: "bytes32" },
    { name: "y_a", type: "bytes32" }, { name: "y_b", type: "bytes32" },
  ],
} as const;
const U256 = { type: "uint256" } as const;
const hashToScalar = (types: readonly any[], values: readonly any[]) =>
  BigInt(keccak256(encodeAbiParameters(types, values as any))) % R_ORDER;

/** a·P + b·Q, allowing zero scalars. */
const lin = (P: G1Point, a: bigint, Q: G1Point, b: bigint) => {
  const t = (p: G1Point, s: bigint) => (mod(s) === 0n ? G_ZERO : p.multiplyUnsafe(mod(s)));
  return pointAdd(t(P, a), t(Q, b));
};

export type SbracMode = "paper" | "strict";

/**
 * One SBRAC bidder. `p` is the committed bid; `submitted` is the bid whose bits the bidder actually
 * uses in the rounds (equal to `p` for an honest bidder). The race logic is the paper's: submit e = x·T
 * for bit 1 and e = s·T for bit 0; once a 1 meets a price bit 0 the bidder has lost and submits x·T.
 */
export class SbracBidder {
  readonly x: bigint[] = [];
  readonly s: bigint[] = [];
  readonly X: G1Point[] = [];
  readonly S: G1Point[] = [];
  readonly comwit = randomScalar();
  readonly bits: number[];
  inRace = true;
  index = 0;
  private lastD = 0;

  constructor(readonly p: number, H: G1Point, readonly submitted = p) {
    for (let j = 0; j < L; j++) {
      this.x.push(randomScalar());
      this.s.push(randomScalar());
      this.X.push(scalarMul(G_POINT, this.x[j]));
      this.S.push(scalarMul(G_POINT, this.s[j]));
    }
    this.bits = intToBitsMSB(submitted, L);
    this.combid = pointAdd(scalarMul(G_POINT, BigInt(p)), scalarMul(H, this.comwit));
  }
  readonly combid: G1Point;

  /** AddBidder arguments; i is the index the contract will assign (registration order, 1-based). */
  registration(i: number) {
    this.index = i;
    const proofs = this.X.map((Xj, k) => {
      const j = k + 1;
      const c1 = randomScalar(), c2 = randomScalar();
      const A1 = scalarMul(G_POINT, c1), A2 = scalarMul(G_POINT, c2);
      const h = hashToScalar([POINT, POINT, POINT, POINT, POINT, U256, U256],
        [pointToViem(G_POINT), pointToViem(A1), pointToViem(A2), pointToViem(Xj), pointToViem(this.S[k]), BigInt(i), BigInt(j)]);
      return { A1: pointToViem(A1), A2: pointToViem(A2), r1: mod(c1 - this.x[k] * h), r2: mod(c2 - this.s[k] * h) };
    });
    return [pointToViem(this.combid), this.X.map(pointToViem), this.S.map(pointToViem), proofs] as const;
  }

  /** The bit d_ij this bidder submits in round j, and the exponent k with e_ij = k·T_ij. */
  next(j: number) {
    const d = this.inRace ? this.bits[j - 1] : 1;
    this.lastD = d;
    return { d, k: d === 1 ? this.x[j - 1] : this.s[j - 1], real: d === 1 ? 0 : 1 };
  }

  /** After round j: a bidder in the race that submitted 1 while the price bit is 0 has lost. */
  update(priceBit: number) {
    if (this.inRace && this.lastD === 1 && priceBit === 0) this.inRace = false;
  }
}

/** Proof of Table 2 for e = k·T: branch 0 is "e = T^x" (w1 real), branch 1 is "e = T^s" (w2 real). */
export function paperProof(v: SbracBidder, j: number, T: G1Point, e: G1Point, k: bigint, real: number) {
  const c = randomScalar();
  const hash = (w1: G1Point, w2: G1Point) => hashToScalar(
    [POINT, POINT, POINT, POINT, POINT, POINT, U256, U256],
    [pointToViem(G_POINT), pointToViem(v.X[j - 1]), pointToViem(v.S[j - 1]), pointToViem(e),
      pointToViem(w1), pointToViem(w2), BigInt(v.index), BigInt(j)]);
  if (real === 0) {
    const k2 = randomScalar(), h2 = randomScalar();
    const w1 = scalarMul(T, c), w2 = lin(T, k2, e, h2);
    const h1 = mod(hash(w1, w2) - h2);
    return { w1: pointToViem(w1), w2: pointToViem(w2), k1: mod(c - k * h1), k2, h1, h2 };
  }
  const k1 = randomScalar(), h1 = randomScalar();
  const w1 = lin(T, k1, e, h1), w2 = scalarMul(T, c);
  const h2 = mod(hash(w1, w2) - h1);
  return { w1: pointToViem(w1), w2: pointToViem(w2), k1, k2: mod(c - k * h2), h1, h2 };
}

/** Sound OR proof [X = x·G ∧ e = x·T] ∨ [S = s·G ∧ e = s·T] (strict mode). */
export function strictProof(v: SbracBidder, ctx: ProofContext, j: number, T: G1Point, e: G1Point, k: bigint, real: number) {
  const branches = [
    [{ base: G_POINT, pub: v.X[j - 1], w: 0 }, { base: T, pub: e, w: 0 }],
    [{ base: G_POINT, pub: v.S[j - 1], w: 0 }, { base: T, pub: e, w: 0 }],
  ];
  return proveOr(SBRAC_TAG_ROUND, ctx, j, 0, branches, real, [k]);
}

