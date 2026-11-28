import { BIT_LENGTH, CURVE } from "./constants";
import { G1Point, G1PointViem, pointToViem, viemToPoint } from "./math";
import { BidderSecret, BidderRegistration, createBidder, computeRound, prevDecidingPosition } from "./protocol";

/** Viem-encoded ε_ij = (E_ij, A_ij, B_ij). */
export type EpsilonViem = { E: G1PointViem; A: G1PointViem; B: G1PointViem };

/** Registration data (Phase 2) in viem format, ready for contract calls. */
export type RegistrationViem = {
  epsilon: EpsilonViem[]; // ε_ij at index j − 1, j ∈ [1, c]
  X: G1PointViem[];       // X_ij at index j, j ∈ [0, c]
  R: G1PointViem[];       // R_ij at index j, j ∈ [0, c]
  b0: G1PointViem;        // virtual 1-cryptogram b_i0
};

/** A G1 point as returned by the contract (named struct or flat 4-tuple). */
type ViemPointLike = Parameters<typeof viemToPoint>[0];
/** A G1 point in contract format or already decoded. */
export type PointLike = ViemPointLike | G1Point;

const toPoint = (p: PointLike): G1Point =>
  p instanceof CURVE.G1.Point ? p : viemToPoint(p as ViemPointLike);

/**
 * Client-side bidder V_i. Stateful wrapper around the pure functions in protocol.ts.
 * Secrets (α, β, x, r) and the d history stay private; only public values are exposed.
 */
export class Bidder {
  readonly p: number;
  readonly c: number;
  private readonly secret: BidderSecret;
  private readonly reg: BidderRegistration;
  /** d_ij submitted so far, at index j; d[0] = 1 (virtual position). */
  private readonly d: number[] = [1];
  private _i: number | undefined;

  /**
   * @param p  bid, integer in [1, 2^c − 1]
   * @param c  bid bit-length (defaults to BIT_LENGTH)
   */
  constructor(p: number, c: number = BIT_LENGTH) {
    const { secret, reg } = createBidder(p, c);
    this.p = p;
    this.c = c;
    this.secret = secret;
    this.reg = reg;
  }

  // ─── Index (registration order, assigned by the contract) ─────────────────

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

  /** Registration data as decoded points. */
  get registrationPoints(): BidderRegistration {
    return this.reg;
  }

  /** Registration data in viem format, for addBidder. */
  get registration(): RegistrationViem {
    return {
      epsilon: this.reg.epsilon.map((e) => ({
        E: pointToViem(e.E),
        A: pointToViem(e.A),
        B: pointToViem(e.B),
      })),
      X: this.reg.X.map(pointToViem),
      R: this.reg.R.map(pointToViem),
      b0: pointToViem(this.reg.b0),
    };
  }

  // ─── Phase 3: one cryptogram per round ────────────────────────────────────

  /**
   * Compute b_ij for round j as a decoded point. Rounds must be called in order j = 1, 2, …, c.
   * @param j     bit position, j ∈ [1, c]
   * @param Xj    X_kj of every bidder k for this j, in registration order.
   *              Pass decoded points when calling for many bidders, to decode the column once.
   * @param T     winning-bit history T_0 … T_{j−1}, with T_0 = 1 (virtual position)
   */
  cryptogramPoint(j: number, Xj: readonly PointLike[], T: readonly number[]): G1Point {
    if (j < 1 || j > this.c) throw new Error(`Bit position ${j} outside [1, ${this.c}]`);
    if (this.d.length !== j) throw new Error(`Round ${j} out of order: expected round ${this.d.length}`);
    if (T[0] !== 1) throw new Error("T[0] must be 1 (virtual deciding position)");
    if (T.length < j) throw new Error(`T history must contain T_0 … T_${j - 1}`);
    const i = this.index;
    if (Xj.length <= i) throw new Error(`Xj has ${Xj.length} keys but bidder index is ${i}`);

    const dPrev = this.d[prevDecidingPosition(T, j)];
    const { d, b } = computeRound(this.secret, i, Xj.map(toPoint), this.reg.R[j], dPrev, j);
    this.d.push(d);
    return b;
  }

  /** Same as cryptogramPoint, viem-encoded for submitCryptogram. */
  cryptogram(j: number, Xj: readonly PointLike[], T: readonly number[]): G1PointViem {
    return pointToViem(this.cryptogramPoint(j, Xj, T));
  }

  // ─── Phase 4: winner reveal ───────────────────────────────────────────────

  /** True if this bidder submitted a 1-cryptogram at jStar, i.e. holds the winning bid. */
  isWinner(jStar: number): boolean {
    return this.d[jStar] === 1;
  }

  /** r_ij* for declareWinner. Throws if this bidder did not win (the reveal would fail on-chain). */
  reveal(jStar: number): bigint {
    if (this.d.length !== this.c + 1) throw new Error("Auction rounds not finished");
    if (!this.isWinner(jStar)) throw new Error("Not a winner at the last deciding position");
    return this.secret.r[jStar];
  }

  /** Copy of the submitted d_ij history (d[0] = 1). For tests only; reveals the bidder's race status. */
  get dHistory(): readonly number[] {
    return [...this.d];
  }
}
