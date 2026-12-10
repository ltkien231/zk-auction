/**
 * SBRAC (Chen et al., JISA 2022): the per-bit messages are not bound to the committed bid.
 *
 * contracts/SBRAC.sol implements SBRAC as in the paper (Fig. 4, Remark, Table 2) on BLS12-381, with the
 * paper's round proof ("paper" mode) or a sound OR proof of the statement the paper intends ("strict"
 * mode). In both modes a bidder can submit the bits of any bid it likes, not the bid it committed to:
 *
 *   A1  withdraw a committed bid (submit the bits of 2^l − 1): the auction completes normally, but the
 *       price is not the lowest committed bid. With two accounts, one bidder wins at its higher bid.
 *   A2  submit the bits of a bid below every committed bid: nobody can open a commitment to the price,
 *       WinnerDeclare and Refund are impossible, every deposit stays locked, and nothing on-chain tells
 *       which bidder cheated.
 *   A4  a bidder whose committed bid is neither the highest nor the lowest submits the cryptograms of a
 *       bid below all others: every round accepts it and the price bits are those of the faked bid, but
 *       at the end nobody, the attacker included, can open a commitment to the recorded price.
 *   A3  (paper mode only) the round proof does not involve X_ij, S_ij: any e_ij = k·T_ij is accepted.
 *
 * Control: the same deviations are rejected by contracts/Auction.sol, whose round proof π_ij links
 * b_ij to the committed bit ε_ij and to the bidder's previous cryptogram.
 */
import { expect } from "chai";
import hre from "hardhat";
import { encodeAbiParameters, getAddress, keccak256, parseEther, toBytes } from "viem";
import {
  Bidder, BIT_LENGTH, G_POINT, G_ZERO, G1Point, ProofContext, R_ORDER, RegistrationViem, computeY, cryptogram,
  epsilonToViem, intToBitsMSB, pointAdd, pointSub, pointToViem, prevDecidingPosition, proveOr,
  randomScalar, roundBranches, scalarMul, TAGS, viemToPoint,
} from "../utils";

const L = 16;                        // SBRAC.L
const DEPOSIT = parseEther("1");
const BIDS = [583, 903, 324, 785];   // lowest 324 (index 2), second lowest 583 (index 0)
const ALL_ONES = 2 ** L - 1;         // the bit pattern of a bidder that has dropped out

const TAG_ROUND = keccak256(toBytes("SBRAC_ROUND"));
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

type Mode = "paper" | "strict";

/**
 * One SBRAC bidder. `p` is the committed bid; `submitted` is the bid whose bits the bidder actually
 * uses in the rounds (equal to `p` for an honest bidder). The race logic is the paper's: submit e = x·T
 * for bit 1 and e = s·T for bit 0; once a 1 meets a price bit 0 the bidder has lost and submits x·T.
 */
class SbracBidder {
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
function paperProof(v: SbracBidder, j: number, T: G1Point, e: G1Point, k: bigint, real: number) {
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
function strictProof(v: SbracBidder, ctx: ProofContext, j: number, T: G1Point, e: G1Point, k: bigint, real: number) {
  const branches = [
    [{ base: G_POINT, pub: v.X[j - 1], w: 0 }, { base: T, pub: e, w: 0 }],
    [{ base: G_POINT, pub: v.S[j - 1], w: 0 }, { base: T, pub: e, w: 0 }],
  ];
  return proveOr(TAG_ROUND, ctx, j, 0, branches, real, [k]);
}

// ─── Running an SBRAC auction ───────────────────────────────────────────────

async function deploySbrac(mode: Mode, nBidders: number) {
  const [purchaser, ...rest] = await hre.viem.getWalletClients();
  const wallets = rest.slice(0, nBidders);
  const H = scalarMul(G_POINT, randomScalar()); // h = g^sh, sh discarded (paper: Setup)
  const sbrac = await hre.viem.deployContract("SBRAC", [BigInt(nBidders), pointToViem(H), mode === "strict"], { value: DEPOSIT });
  const publicClient = await hre.viem.getPublicClient();
  return { sbrac, purchaser, wallets, H, publicClient, mode };
}
type SbracCtx = Awaited<ReturnType<typeof deploySbrac>>;

/** Register one bidder per committed bid; `submitted[k]` is the bid bidder k really uses in the rounds. */
async function registerAll(d: SbracCtx, committed: number[], submitted = committed) {
  const bidders: SbracBidder[] = [];
  for (let k = 0; k < committed.length; k++) {
    const v = new SbracBidder(committed[k], d.H, submitted[k]);
    const i = Number(await d.sbrac.read.bidderCount()) + 1;
    await d.sbrac.write.addBidder(v.registration(i) as any, { account: d.wallets[k].account, value: DEPOSIT });
    expect(await d.sbrac.read.bidderIndex([d.wallets[k].account.address])).to.equal(BigInt(i));
    bidders.push(v);
  }
  return bidders;
}

/** Bidder k's submission for round j, in the deployment's proof mode, with e = k·T. */
async function submitOne(d: SbracCtx, v: SbracBidder, k: number, j: number, e: G1Point, kExp: bigint, real: number) {
  const T = viemToPoint(await d.sbrac.read.tallyKey([BigInt(v.index), BigInt(j)]));
  const account = d.wallets[k].account;
  if (d.mode === "paper") {
    return d.sbrac.write.submit([BigInt(j), pointToViem(e), paperProof(v, j, T, e, kExp, real)], { account });
  }
  const ctx = { chainId: BigInt(await d.publicClient.getChainId()), contract: d.sbrac.address, bidder: getAddress(account.address) };
  return d.sbrac.write.submitStrict([BigInt(j), pointToViem(e), strictProof(v, ctx, j, T, e, kExp, real)], { account });
}

/** All L rounds; every bidder follows its `submitted` bits. Returns the price bits. */
async function runRounds(d: SbracCtx, bidders: SbracBidder[]) {
  const priceBits: number[] = [];
  for (let j = 1; j <= L; j++) {
    for (let k = 0; k < bidders.length; k++) {
      const v = bidders[k];
      const { k: kExp, real } = v.next(j);
      const T = viemToPoint(await d.sbrac.read.tallyKey([BigInt(v.index), BigInt(j)]));
      await submitOne(d, v, k, j, scalarMul(T, kExp), kExp, real);
    }
    const bit = Number(BigInt(await d.sbrac.read.clearingPrice()) & 1n);
    priceBits.push(bit);
    bidders.forEach((v) => v.update(bit));
  }
  return priceBits;
}

/** Each bidder tries WinnerDeclare with its own witness; returns the indices that succeed. */
async function tryDeclare(d: SbracCtx, bidders: SbracBidder[]) {
  const ok: number[] = [];
  for (let k = 0; k < bidders.length; k++) {
    try {
      await d.sbrac.write.winnerDeclare([bidders[k].comwit], { account: d.wallets[k].account });
      ok.push(k);
    } catch (err: any) {
      expect(String(err.message)).to.match(/Invalid opening|Winner already declared/);
    }
  }
  return ok;
}

async function balanceOf(d: SbracCtx) {
  return d.publicClient.getBalance({ address: d.sbrac.address });
}

// ─── Tests ──────────────────────────────────────────────────────────────────

describe("SBRAC (reimplementation): per-bit messages are not bound to the commitment", function () {
  this.timeout(600_000);

  for (const mode of ["paper", "strict"] as const) {
    describe(`${mode} round proof`, function () {
      it("honest run: price = min(bids), the lowest bidder wins, everybody is paid", async function () {
        const d = await deploySbrac(mode, BIDS.length);
        const bidders = await registerAll(d, BIDS);
        await runRounds(d, bidders);
        expect(await d.sbrac.read.clearingPrice()).to.equal(BigInt(Math.min(...BIDS)));
        expect(await tryDeclare(d, bidders)).to.deep.equal([2]);
        const price = await d.sbrac.read.clearingPrice();
        await d.sbrac.write.refund({ account: d.purchaser.account, value: price });
        await d.sbrac.write.finalize({ account: d.purchaser.account });
        expect(await balanceOf(d)).to.equal(0n);
      });

      it("A1: a committed bid can be withdrawn; with two accounts a bidder wins at its higher bid", async function () {
        // One attacker controls bidder 2 (commits 324) and bidder 0 (commits 583). Bidder 2 submits the
        // bits of 2^l − 1, i.e. behaves as if it had dropped out in round 1. Every message is accepted.
        const d = await deploySbrac(mode, BIDS.length);
        const submitted = [...BIDS];
        submitted[2] = ALL_ONES;
        const bidders = await registerAll(d, BIDS, submitted);
        await runRounds(d, bidders);

        // The price is the second lowest committed bid, not the lowest (Property 1 of the paper fails).
        expect(await d.sbrac.read.clearingPrice()).to.equal(583n);
        expect(Math.min(...BIDS)).to.equal(324);

        // The attacker's second account opens its commitment and wins; the auction completes normally.
        expect(await tryDeclare(d, bidders)).to.deep.equal([0]);
        expect(getAddress(await d.sbrac.read.winnerID())).to.equal(getAddress(d.wallets[0].account.address));
        await d.sbrac.write.refund({ account: d.purchaser.account, value: 583n });
        await d.sbrac.write.finalize({ account: d.purchaser.account });
        expect(await d.sbrac.read.finished()).to.equal(true);
        expect(await balanceOf(d)).to.equal(0n); // the withdrawn bidder also got its deposit back
      });

      it("A2: bits below every committed bid make the price unopenable; all deposits stay locked", async function () {
        // Bidder 1 commits 903 but submits the bits of 300, below every committed bid.
        const d = await deploySbrac(mode, BIDS.length);
        const submitted = [...BIDS];
        submitted[1] = 300;
        const bidders = await registerAll(d, BIDS, submitted);
        await runRounds(d, bidders);
        expect(await d.sbrac.read.clearingPrice()).to.equal(300n);

        // Nobody committed to 300: every WinnerDeclare fails, including the honest lowest bidder's.
        expect(await tryDeclare(d, bidders)).to.deep.equal([]);
        await expect(d.sbrac.write.refund({ account: d.purchaser.account, value: 300n })).to.be.rejectedWith("No winner");
        await expect(d.sbrac.write.finalize({ account: d.purchaser.account })).to.be.rejectedWith("Not refunded");

        // The purchaser's and all bidders' deposits are locked; the contract has no other exit.
        expect(await balanceOf(d)).to.equal(DEPOSIT * BigInt(BIDS.length + 1));
        // Every cryptogram of every bidder was accepted with a valid proof, so the on-chain record does not
        // single out bidder 1: its messages have the same form as an honest bidder's with bid 300.
        expect(await d.sbrac.read.currentRound()).to.equal(BigInt(L + 1));
      });

      it("A4: a middle bidder fakes the lowest bid; every round accepts it, and the recorded price cannot be opened", async function () {
        // Committed bids 583, 903, 324, 785: bidder 3 commits 785, neither the highest nor the lowest.
        // In the rounds it submits the cryptograms of the bid 100, as if it held the lowest bid.
        const attacker = 3;
        const fake = 100;
        const sorted = [...BIDS].sort((a, b) => a - b);
        expect(BIDS[attacker]).to.be.greaterThan(sorted[0]).and.lessThan(sorted[sorted.length - 1]);
        expect(fake).to.be.lessThan(sorted[0]);

        const d = await deploySbrac(mode, BIDS.length);
        const submitted = [...BIDS];
        submitted[attacker] = fake;
        const bidders = await registerAll(d, BIDS, submitted);
        const priceBits = await runRounds(d, bidders); // throws if any submission is rejected

        // Nobody notices during the rounds: the attacker submitted in all L rounds with valid proofs, and the
        // price bits are exactly those of the faked bid, i.e. the attacker appears to hold the lowest bid.
        const attackerIndex = BigInt(bidders[attacker].index);
        expect(await d.sbrac.read.lastRound([attackerIndex])).to.equal(BigInt(L));
        expect(priceBits).to.deep.equal(intToBitsMSB(fake, L));
        expect(await d.sbrac.read.clearingPrice()).to.equal(BigInt(fake));
        // The honest bidders behaved as losers from the first round where 100 is below their bid.
        expect(bidders.filter((_, k) => k !== attacker).every((v) => !v.inRace)).to.equal(true);

        // At the end the recorded price cannot be opened: the attacker's commitment is to 785, and nobody
        // committed to 100. The honest lowest bidder (324) cannot claim either.
        await expect(d.sbrac.write.winnerDeclare([bidders[attacker].comwit], { account: d.wallets[attacker].account }))
          .to.be.rejectedWith("Invalid opening");
        expect(await tryDeclare(d, bidders)).to.deep.equal([]);
        expect(await d.sbrac.read.winnerID()).to.equal("0x0000000000000000000000000000000000000000");
        await expect(d.sbrac.write.refund({ account: d.purchaser.account, value: BigInt(fake) })).to.be.rejectedWith("No winner");
        expect(await balanceOf(d)).to.equal(DEPOSIT * BigInt(BIDS.length + 1)); // all deposits locked
      });

      it(mode === "paper"
        ? "A3: an arbitrary e = k·T (k unrelated to X_ij, S_ij) is accepted"
        : "A3 does not apply: an arbitrary e = k·T is rejected by the sound proof", async function () {
        const d = await deploySbrac(mode, BIDS.length);
        const bidders = await registerAll(d, BIDS);
        const v = bidders[0];
        const T = viemToPoint(await d.sbrac.read.tallyKey([BigInt(v.index), 1n]));
        const k = randomScalar();
        const tx = submitOne(d, v, 0, 1, scalarMul(T, k), k, 0);
        if (mode === "paper") {
          await tx;
          expect(await d.sbrac.read.roundCount()).to.equal(1n);
        } else {
          await expect(tx).to.be.rejectedWith("Invalid proof");
        }
      });
    });
  }
});

// ─── Control: the same deviations on contracts/Auction.sol ──────────────────

describe("Control: Auction.sol rejects the SBRAC deviations", function () {
  this.timeout(600_000);
  const c = BIT_LENGTH;
  const PERIODS = { registration: 900n, round: 900n, reveal: 900n, lose: 900n, settle: 900n };

  async function setupAuction(bids: number[]) {
    const [, ...rest] = await hre.viem.getWalletClients();
    const wallets = rest.slice(0, bids.length);
    const auction = await hre.viem.deployContract("Auction", [wallets.map((w) => getAddress(w.account.address)), PERIODS], { value: DEPOSIT });
    const chainId = BigInt(await (await hre.viem.getPublicClient()).getChainId());
    const bidders: Bidder[] = [];
    for (let k = 0; k < bids.length; k++) {
      const v = new Bidder(bids[k], c);
      v.setContext({ chainId, contract: auction.address, bidder: getAddress(wallets[k].account.address) });
      const reg: RegistrationViem = v.registration;
      await auction.write.addBidder([reg.epsilon, reg.X, reg.R, reg.b0, reg.keyProofs, reg.bitProofs] as any,
        { account: wallets[k].account, value: DEPOSIT });
      v.setIndex(Number(await auction.read.bidderIndex([wallets[k].account.address])));
      bidders.push(v);
    }
    return { auction, wallets, bidders };
  }
  type Ctx = Awaited<ReturnType<typeof setupAuction>>;

  async function inputs(ctx: Ctx, j: number) {
    const p = await ctx.auction.read.lastDeciding();
    return {
      Xj: (await ctx.auction.read.getXColumn([BigInt(j)])).map(viemToPoint),
      Xp: (await ctx.auction.read.getXColumn([p])).map(viemToPoint),
      T: (await ctx.auction.read.getT()).map(Number),
    };
  }

  /** π_ij for an arbitrary cryptogram b, built from bidder k's real secrets and claiming branch `real`. */
  function forged(ctx: Ctx, k: number, j: number, inp: Awaited<ReturnType<typeof inputs>>, b: G1Point, real: number) {
    const v = ctx.bidders[k] as any; // test access to the bidder's secrets and history
    const p = prevDecidingPosition(inp.T, j);
    const eps = v.reg.epsilon[j - 1];
    const branches = roundBranches({
      eps, Xj: v.reg.X[j], Rj: v.reg.R[j], Yj: computeY(inp.Xj, k), bj: b,
      Xp: v.reg.X[p], Rp: v.reg.R[p], Yp: computeY(inp.Xp, k), bp: v.b[p],
    });
    const w = real === 2 ? [v.secret.x[j], v.secret.x[p]] : [v.secret.x[j], v.secret.x[p], v.secret.alpha[j - 1]];
    return [BigInt(j), pointToViem(b), epsilonToViem(eps), proveOr(TAGS.ROUND, v.context, j, p, branches, real, w)] as const;
  }

  /**
   * Bidder `cheat` uses the bits of `fake` instead of its committed bid. In the first round where that
   * changes its cryptogram, the dishonest submission is tried with every branch of π_ij; it must be
   * rejected. The bidder then submits honestly, and the price is min(bids).
   */
  async function deviate(bids: number[], cheat: number, fake: number) {
    const ctx = await setupAuction(bids);
    const fakeBits = intToBitsMSB(fake, c);
    let fakeD = 0; // the cheater's simulated race status d(←j) under the fake bits
    let rejectedAt = 0;
    for (let j = 1; j <= c; j++) {
      const inp = await inputs(ctx, j);
      for (let k = 0; k < bids.length; k++) {
        if (k === cheat && rejectedAt === 0) {
          const v = ctx.bidders[k] as any;
          const p = prevDecidingPosition(inp.T, j);
          const honestD = (v.secret.pBits[j - 1] as number) | (v.d[p] as number);
          const dFake = fakeBits[j - 1] | fakeD;
          if (dFake !== honestD) {
            const b = cryptogram(dFake, v.secret.x[j], v.reg.R[j], computeY(inp.Xj, k));
            for (const real of [0, 1, 2]) {
              await expect(ctx.auction.write.submitCryptogram(forged(ctx, k, j, inp, b, real) as any,
                { account: ctx.wallets[k].account })).to.be.rejectedWith("Invalid round proof");
            }
            rejectedAt = j;
          }
        }
        const s = ctx.bidders[k].round(j, inp.Xj, inp.Xp, inp.T);
        await ctx.auction.write.submitCryptogram([BigInt(j), s.b, s.epsilon, s.proof], { account: ctx.wallets[k].account });
      }
      // Under the fake bits the cheater would be in the race at the next deciding position iff it
      // submitted 0 where the price bit is 0 (reverse auction: d = p ∨ d(←j)).
      const Tj = Number((await ctx.auction.read.getT())[j]);
      if (Tj === 0) fakeD = fakeBits[j - 1] | fakeD;
    }
    expect(rejectedAt).to.be.greaterThan(0);
    expect(await ctx.auction.read.winningPrice()).to.equal(BigInt(Math.min(...bids)));
    return rejectedAt;
  }

  it("A1: the lowest bidder cannot withdraw its bid (x·Y with a committed 0 is rejected)", async function () {
    expect(await deviate(BIDS, 2, ALL_ONES - 1)).to.be.greaterThan(0); // 2^c − 2: largest valid bid
  });

  it("A2: a bidder cannot submit the bits of a bid below its commitment (x·R with a committed 1 is rejected)", async function () {
    expect(await deviate(BIDS, 1, 300)).to.be.greaterThan(0);
  });

  it("A4: a middle bidder (785) cannot fake the lowest bid (100)", async function () {
    expect(await deviate(BIDS, 3, 100)).to.equal(7); // first round where 100 and 785 differ
  });
});
