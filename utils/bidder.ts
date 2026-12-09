import { Hex, encodeAbiParameters, keccak256 } from "viem";
import { BIT_LENGTH, CURVE } from "./constants";
import { G1Point, G1PointViem, pointToViem, viemToPoint } from "./math";
import {
  BidderSecret, BidderRegistration, Epsilon, computeQ, computeRound, computeY, createBidder, prevDecidingPosition,
} from "./protocol";
import {
  OrProof, ProofContext, TAGS, bitBranches, keyBranches, loseBranches, proveOr, roundBranches, roundBranchIndex,
} from "./nizk";

/** Viem-encoded ε_ij = (E_ij, A_ij, B_ij). */
export type EpsilonViem = { E: G1PointViem; A: G1PointViem; B: G1PointViem };

/** Registration data (Phase 2) in viem format, ready for addBidder. */
export type RegistrationViem = {
  epsilon: EpsilonViem[];  // ε_ij at index j − 1, j ∈ [1, c]
  X: G1PointViem[];        // X_ij at index j, j ∈ [0, c]
  R: G1PointViem[];        // R_ij at index j, j ∈ [0, c]
  b0: G1PointViem;         // virtual 0-cryptogram b_i0 (d_i0 = 0)
  keyProofs: OrProof[];    // π_key at index j, j ∈ [0, c] (j = 0 includes π_0)
  bitProofs: OrProof[];    // π_bit at index j − 1, j ∈ [1, c]
};

/** Keys of one bidder at one position j (contract struct Keys): X_ij, R_ij, Q_ij. */
export type KeysViem = { X: G1PointViem; R: G1PointViem; Q: G1PointViem };
/**
 * Opening of the contract's stored hashes at one position p (contract struct Opening):
 * keys, keccak256(abi.encode(ε_ip)) (zero for p = 0) and b_ip.
 */
export type OpeningViem = { keys: KeysViem; epsilonHash: Hex; b: G1PointViem };

/** One round's submission as points. */
export type RoundSubmission = { b: G1Point; epsilon: Epsilon; proof: OrProof };
/** One round's submission in viem format: submitCryptogram(j, b, epsilon, keys, prev, proof). */
export type RoundSubmissionViem = {
  b: G1PointViem; epsilon: EpsilonViem; keys: KeysViem; prev: OpeningViem; proof: OrProof;
};

const POINT_ABI = [
  { name: "x_a", type: "bytes32" }, { name: "x_b", type: "bytes32" },
  { name: "y_a", type: "bytes32" }, { name: "y_b", type: "bytes32" },
] as const;
/** ABI of the contract struct Epsilon, for abi.encode(ε_ij). */
export const EPSILON_ABI = [{
  type: "tuple",
  components: [
    { name: "E", type: "tuple", components: POINT_ABI },
    { name: "A", type: "tuple", components: POINT_ABI },
    { name: "B", type: "tuple", components: POINT_ABI },
  ],
}] as const;

const ZERO_HASH: Hex = `0x${"00".repeat(32)}`;

/** keccak256(abi.encode(ε_ij)), as stored by the contract inside keyHash[i][j]. */
export const epsilonHash = (e: EpsilonViem): Hex => keccak256(encodeAbiParameters(EPSILON_ABI, [e]));

/** A BidderAdded event as decoded by viem (only the fields used here). */
export type BidderAddedLog = { args: { index?: bigint; X?: readonly G1PointViem[] } };

/**
 * X columns from the contract's BidderAdded events: cols[j][i] = X_ij for j ∈ [0, c], bidders in
 * registration order. The contract stores only hashes of the keys, so this replaces a storage getter.
 */
export function xColumns(logs: readonly BidderAddedLog[]): G1Point[][] {
  const rows: G1Point[][] = [];
  for (const { args } of logs) {
    if (args.index === undefined || args.X === undefined) throw new Error("Incomplete BidderAdded event");
    rows[Number(args.index)] = args.X.map((p) => viemToPoint(p));
  }
  if (rows.length === 0) return [];
  for (let i = 0; i < rows.length; i++) if (!rows[i]) throw new Error(`Missing BidderAdded event for index ${i}`);
  return rows[0].map((_, j) => rows.map((row) => row[j]));
}

/** A G1 point as returned by the contract (named struct or flat 4-tuple). */
type ViemPointLike = Parameters<typeof viemToPoint>[0];
/** A G1 point in contract format or already decoded. */
export type PointLike = ViemPointLike | G1Point;

const toPoint = (p: PointLike): G1Point =>
  p instanceof CURVE.G1.Point ? p : viemToPoint(p as ViemPointLike);

export const epsilonToViem = (e: Epsilon): EpsilonViem => ({
  E: pointToViem(e.E), A: pointToViem(e.A), B: pointToViem(e.B),
});

/**
 * Client-side bidder V_i. Stateful wrapper around the pure functions in protocol.ts and nizk.ts.
 * Secrets (α, β, x, r) and the d history stay private; only public values are exposed.
 */
export class Bidder {
  readonly p: number;
  readonly c: number;
  private readonly secret: BidderSecret;
  private readonly reg: BidderRegistration;
  /** d_ij submitted so far, at index j; d[0] = 0 (virtual position: in the race). */
  private readonly d: number[] = [0];
  /** b_ij submitted so far, at index j; b[0] = b_i0. */
  private readonly b: G1Point[];
  private _i: number | undefined;
  private _ctx: ProofContext | undefined;
  private _registration: RegistrationViem | undefined;

  /**
   * @param p  bid, integer in [1, 2^c − 2] (reverse auction: the lowest bid wins)
   * @param c  bid bit-length (defaults to BIT_LENGTH)
   */
  constructor(p: number, c: number = BIT_LENGTH) {
    const { secret, reg } = createBidder(p, c);
    this.p = p;
    this.c = c;
    this.secret = secret;
    this.reg = reg;
    this.b = [reg.b0];
  }

  // ─── Context and index ────────────────────────────────────────────────────

  /** Bind proofs to a chain, contract and bidder address. Must be set before generating proofs. */
  setContext(ctx: ProofContext) {
    if (this._ctx !== undefined) throw new Error("Context already set");
    this._ctx = ctx;
  }

  get context(): ProofContext {
    if (this._ctx === undefined) throw new Error("Context not set: call setContext first");
    return this._ctx;
  }

  /** Set i (0-based array index = registration order) after addBidder. Can be set only once. */
  setIndex(i: number) {
    if (this._i !== undefined && this._i !== i) throw new Error("Index already set");
    if (!Number.isInteger(i) || i < 0) throw new Error(`Invalid index ${i}`);
    this._i = i;
  }

  get index(): number {
    if (this._i === undefined) throw new Error("Index not set: call setIndex after registration");
    return this._i;
  }

  // ─── Phase 2: registration ────────────────────────────────────────────────

  /** Registration data as decoded points (no proofs). */
  get registrationPoints(): BidderRegistration {
    return this.reg;
  }

  /** π_key for j ∈ [0, c] and π_bit for j ∈ [1, c]. */
  registrationProofs(): { keyProofs: OrProof[]; bitProofs: OrProof[] } {
    const ctx = this.context;
    const { x, r, alpha, pBits } = this.secret;
    const keyProofs = this.reg.X.map((X, j) =>
      proveOr(TAGS.KEY, ctx, j, 0, keyBranches(j, X, this.reg.R[j], this.reg.b0), 0, [x[j], r[j]]),
    );
    const bitProofs = this.reg.epsilon.map((eps, k) =>
      proveOr(TAGS.BIT, ctx, k + 1, 0, bitBranches(eps), pBits[k], [alpha[k]]),
    );
    return { keyProofs, bitProofs };
  }

  /** Registration data with proofs in viem format, for addBidder. Generated once and cached. */
  get registration(): RegistrationViem {
    if (this._registration === undefined) {
      this._registration = {
        epsilon: this.reg.epsilon.map(epsilonToViem),
        X: this.reg.X.map(pointToViem),
        R: this.reg.R.map(pointToViem),
        b0: pointToViem(this.reg.b0),
        ...this.registrationProofs(),
      };
    }
    return this._registration;
  }

  // ─── Phase 3: one cryptogram + proof per round ────────────────────────────

  /**
   * Compute b_ij and π_ij for round j. Rounds must be called in order j = 1, 2, …, c.
   * @param j   bit position, j ∈ [1, c]
   * @param Xj  X_kj of every bidder k, in registration order (xColumns(BidderAdded events)[j])
   * @param Xp  X_kp of every bidder k for p = ←j (column at lastDeciding)
   * @param T   winning-bit history T_0 … T_{j−1}, with T_0 = 0
   * Pass decoded points when calling for many bidders, to decode each column once.
   */
  roundPoints(j: number, Xj: readonly PointLike[], Xp: readonly PointLike[], T: readonly number[]): RoundSubmission {
    if (j < 1 || j > this.c) throw new Error(`Bit position ${j} outside [1, ${this.c}]`);
    if (this.d.length !== j) throw new Error(`Round ${j} out of order: expected round ${this.d.length}`);
    if (T[0] !== 0) throw new Error("T[0] must be 0 (virtual deciding position)");
    if (T.length < j) throw new Error(`T history must contain T_0 … T_${j - 1}`);
    const i = this.index;
    const ctx = this.context;
    if (Xj.length <= i || Xp.length <= i) throw new Error(`Column too short for bidder index ${i}`);

    const p = prevDecidingPosition(T, j);
    const colJ = Xj.map(toPoint);
    const colP = Xp.map(toPoint);
    if (!colJ[i].equals(this.reg.X[j])) throw new Error(`Xj[${i}] is not this bidder's X_ij`);
    if (!colP[i].equals(this.reg.X[p])) throw new Error(`Xp[${i}] is not this bidder's X_i(←j), ←j = ${p}`);

    const dPrev = this.d[p];
    const { d, b } = computeRound(this.secret, i, colJ, this.reg.R[j], dPrev, j);
    const eps = this.reg.epsilon[j - 1];

    const branches = roundBranches({
      eps,
      Xj: this.reg.X[j], Rj: this.reg.R[j], Yj: computeY(colJ, i), bj: b,
      Xp: this.reg.X[p], Rp: this.reg.R[p], Yp: computeY(colP, i), bp: this.b[p],
    });
    const real = roundBranchIndex(this.secret.pBits[j - 1], dPrev);
    const witnesses = real === 2
      ? [this.secret.x[j], this.secret.x[p]]
      : [this.secret.x[j], this.secret.x[p], this.secret.alpha[j - 1]];
    const proof = proveOr(TAGS.ROUND, ctx, j, p, branches, real, witnesses);

    this.d.push(d);
    this.b.push(b);
    return { b, epsilon: eps, proof };
  }

  /**
   * Same as roundPoints, viem-encoded for submitCryptogram(j, b, epsilon, keys, prev, proof),
   * with the keys at j and the opening at ←j that the contract checks against its hashes.
   */
  round(j: number, Xj: readonly PointLike[], Xp: readonly PointLike[], T: readonly number[]): RoundSubmissionViem {
    const { b, epsilon, proof } = this.roundPoints(j, Xj, Xp, T);
    const p = prevDecidingPosition(T, j);
    return {
      b: pointToViem(b), epsilon: epsilonToViem(epsilon), keys: this.keys(j, Xj), prev: this.opening(p, Xp), proof,
    };
  }

  // ─── Openings of the contract's hashes ────────────────────────────────────

  /**
   * Keys at position j (X_ij, R_ij, Q_ij) for the contract.
   * @param Xj  X_kj of every bidder k, in registration order (at least up to this bidder)
   */
  keys(j: number, Xj: readonly PointLike[]): KeysViem {
    const i = this.index;
    const col = Xj.map(toPoint);
    if (col.length <= i || !col[i].equals(this.reg.X[j])) throw new Error(`Xj[${i}] is not this bidder's X_ij`);
    return { X: pointToViem(this.reg.X[j]), R: pointToViem(this.reg.R[j]), Q: pointToViem(computeQ(col, i)) };
  }

  /**
   * Opening at a position p this bidder has already submitted (or p = 0): keys, ε hash and b_ip.
   * @param Xp  X_kp of every bidder k, in registration order
   */
  opening(p: number, Xp: readonly PointLike[]): OpeningViem {
    if (p < 0 || p >= this.b.length) throw new Error(`No cryptogram at position ${p}`);
    return {
      keys: this.keys(p, Xp),
      epsilonHash: p === 0 ? ZERO_HASH : epsilonHash(epsilonToViem(this.reg.epsilon[p - 1])),
      b: pointToViem(this.b[p]),
    };
  }

  // ─── Phase 4: winner reveal ───────────────────────────────────────────────

  /** True if this bidder submitted a 0-cryptogram at jStar, i.e. holds the winning (lowest) bid. */
  isWinner(jStar: number): boolean {
    return this.d[jStar] === 0;
  }

  /** r_ij* for declareWinner(r, opening(jStar, X column)). Throws if this bidder did not win. */
  reveal(jStar: number): bigint {
    if (this.d.length !== this.c + 1) throw new Error("Auction rounds not finished");
    if (!this.isWinner(jStar)) throw new Error("Not a winner at the last deciding position");
    return this.secret.r[jStar];
  }

  /**
   * π_lose for proveLoss(proof, opening(jStar, XjStar)): b_ij* is a 1-cryptogram. Only after the rounds; throws for a winner
   * (d_ij* = 0), whose proof would fail on-chain.
   * @param jStar  last deciding position (contract: lastDeciding)
   * @param XjStar X_kj* of every bidder k, in registration order (column at jStar)
   */
  proveLoss(jStar: number, XjStar: readonly PointLike[]): OrProof {
    if (this.d.length !== this.c + 1) throw new Error("Auction rounds not finished");
    if (this.isWinner(jStar)) throw new Error("A winner cannot prove a loss");
    const i = this.index;
    const col = XjStar.map(toPoint);
    if (col.length <= i || !col[i].equals(this.reg.X[jStar])) {
      throw new Error(`XjStar[${i}] is not this bidder's X_ij*`);
    }
    const branches = loseBranches(this.reg.X[jStar], computeY(col, i), this.b[jStar]);
    return proveOr(TAGS.LOSE, this.context, jStar, 0, branches, 0, [this.secret.x[jStar]]);
  }

  /** Copy of the submitted d_ij history (d[0] = 0). For tests only; reveals the bidder's race status. */
  get dHistory(): readonly number[] {
    return [...this.d];
  }
}
