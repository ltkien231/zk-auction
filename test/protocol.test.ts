import { expect } from "chai";
import { G_POINT, G_ZERO } from "../utils/constants";
import { randomScalar, scalarMul, pointAdd, intToBitsMSB } from "../utils/math";
import {
  commitBit, openBit, computeY, prevDecidingPosition, lastDecidingPosition, computeD, computeRound,
  tally, bitsToPrice, createBidder, maxBid,
} from "../utils/protocol";
import { runAuction } from "../utils/simulator";

/** Run an auction and check it against plain min(bids). */
function checkAuction(bids: number[], c: number) {
  const { transcript, bidders, winners } = runAuction(bids, c);
  const min = Math.min(...bids);
  const expectedWinners = bids.map((p, i) => (p === min ? i : -1)).filter((i) => i >= 0);

  expect(transcript.winningPrice).to.equal(min);
  expect(winners).to.deep.equal(expectedWinners);

  // jStar is the last 0-bit of the winning price.
  const bits = min.toString(2).padStart(c, "0");
  expect(transcript.jStar).to.equal(bits.lastIndexOf("0") + 1);

  // Every bidder's d history equals p_ij ∨ (already lost), computed independently.
  bidders.forEach((v) => {
    const pBits = intToBitsMSB(v.p, c);
    let lost = 0;
    for (let j = 1; j <= c; j++) {
      const d = pBits[j - 1] | lost;
      expect(v.dHistory[j]).to.equal(d);
      if (transcript.T[j] === 0 && d === 1) lost = 1;
    }
    expect(lost).to.equal(v.p === min ? 0 : 1);
  });
  return transcript;
}

/** A random bid in [1, 2^c − 2]. */
const randomBid = (c: number) => 1 + Math.floor(Math.random() * maxBid(c));

describe("Protocol simulator", function () {
  this.timeout(120_000);

  describe("Primitives", function () {
    it("ε_ij opens to the committed bit only", function () {
      for (const p of [0, 1]) {
        const alpha = randomScalar(), beta = randomScalar();
        const eps = commitBit(p, alpha, beta);
        expect(openBit(eps, alpha)).to.equal(p);
        expect(openBit(eps, randomScalar())).to.equal(null);
      }
    });

    it("AV-net cancellation: Σ_i x_ij·Y_ij = O", function () {
      const n = 5;
      const x = Array.from({ length: n }, () => randomScalar());
      const Xj = x.map((s) => scalarMul(G_POINT, s));
      const sum = x.map((s, i) => scalarMul(computeY(Xj, i), s)).reduce(pointAdd, G_ZERO);
      expect(sum.equals(G_ZERO)).to.be.true;
    });

    it("tally is 1 iff all cryptograms are 1-cryptograms (x·Y)", function () {
      const n = 10;
      const x = Array.from({ length: n }, () => randomScalar());
      const r = Array.from({ length: n }, () => randomScalar());
      const Xj = x.map((s) => scalarMul(G_POINT, s));
      const ones = x.map((s, i) => scalarMul(computeY(Xj, i), s));
      expect(tally(ones)).to.equal(1);
      const withZero = [...ones];
      withZero[1] = scalarMul(scalarMul(G_POINT, r[1]), x[1]); // one 0-cryptogram x·R
      expect(tally(withZero)).to.equal(0);
    });

    it("prevDecidingPosition and computeD", function () {
      const T = [0, 1, 0, 1, 1, 0];
      expect(prevDecidingPosition(T, 1)).to.equal(0);
      expect(prevDecidingPosition(T, 3)).to.equal(2);
      expect(prevDecidingPosition(T, 5)).to.equal(2);
      expect(prevDecidingPosition(T, 6)).to.equal(5);
      expect(computeD(0, 0)).to.equal(0); // in race with bit 0
      expect(computeD(1, 0)).to.equal(1);
      expect(computeD(0, 1)).to.equal(1); // already lost
      expect(computeD(1, 1)).to.equal(1);
      expect(bitsToPrice([0, 0, 1, 0])).to.equal(0b010);
      expect(lastDecidingPosition(T)).to.equal(5);
      expect(lastDecidingPosition([0, 1, 1])).to.equal(0);
    });

    it("createBidder: shapes and commitments match the bid bits", function () {
      const { secret, reg } = createBidder(0b1011, 4);
      expect(secret.pBits).to.deep.equal([1, 0, 1, 1]);
      expect(reg.epsilon).to.have.length(4);
      expect(reg.X).to.have.length(5);
      expect(reg.R).to.have.length(5);
      reg.epsilon.forEach((eps, k) => expect(openBit(eps, secret.alpha[k])).to.equal(secret.pBits[k]));
      expect(reg.b0.equals(scalarMul(reg.R[0], secret.x[0]))).to.be.true;
    });

    it("computeRound is pure and picks the cryptogram from p_ij ∨ d_i(←j)", function () {
      const a = createBidder(0b01, 2), b = createBidder(0b10, 2);
      const Xj = [a.reg.X[2], b.reg.X[2]];
      const Y = computeY(Xj, 0);
      const before = JSON.stringify(a.secret, (_, v) => (typeof v === "bigint" ? v.toString() : v));

      // p_a2 = 1 → d = 1 (1-cryptogram x·Y) regardless of dPrev
      const r1 = computeRound(a.secret, 0, Xj, a.reg.R[2], 0, 2);
      expect(r1.d).to.equal(1);
      expect(r1.b.equals(scalarMul(Y, a.secret.x[2]))).to.be.true;

      // p_b2 = 0 → d = dPrev
      expect(computeRound(b.secret, 1, Xj, b.reg.R[2], 0, 2).d).to.equal(0);
      expect(computeRound(b.secret, 1, Xj, b.reg.R[2], 1, 2).d).to.equal(1);
      expect(computeRound(b.secret, 1, Xj, b.reg.R[2], 0, 2).b.equals(scalarMul(b.reg.R[2], b.secret.x[2]))).to.be.true;

      expect(JSON.stringify(a.secret, (_, v) => (typeof v === "bigint" ? v.toString() : v))).to.equal(before);
    });

    it("rejects bids outside [1, 2^c − 2]", function () {
      expect(() => createBidder(0, 4)).to.throw();
      expect(() => createBidder(15, 4)).to.throw(); // 2^c − 1: no deciding position
      expect(() => createBidder(2.5, 4)).to.throw();
      expect(() => createBidder(14, 4)).to.not.throw();
      expect(() => createBidder(1, 54)).to.throw("Bit length");
    });
  });

  describe("Full auction vs min(bids)", function () {
    it("worked example: A=1011, B=1101, C=0110 → 6, C wins", function () {
      const t = checkAuction([11, 13, 6], 4);
      expect(t.T).to.deep.equal([0, 0, 1, 1, 0]);
      expect(t.jStar).to.equal(4);
    });

    it("tie: two equal lowest bids are both valid claimants", function () {
      checkAuction([9, 3, 3, 12], 4);
    });

    it("all bids equal", function () {
      checkAuction([7, 7, 7], 4);
    });

    it("lowest bid 1 and highest allowed bid 2^c − 2", function () {
      checkAuction([14, 1, 9], 4);
      checkAuction([14, 14], 4);
    });

    it("bidders sharing a long bit prefix", function () {
      checkAuction([0b10110000, 0b10110001, 0b10110010], 8);
    });

    it("n = 2", function () {
      checkAuction([5, 200], 8);
    });

    it("winning price with a single 0-bit (jStar = 1)", function () {
      checkAuction([0b0111, 12, 13], 4);
    });

    it("loser has a 0-bit after losing (must submit 0)", function () {
      checkAuction([0b0111, 0b1000], 4);
    });

    it("random auctions, c = 8", function () {
      for (let run = 0; run < 5; run++) {
        const n = 2 + Math.floor(Math.random() * 5);
        const bids = Array.from({ length: n }, () => randomBid(8));
        checkAuction(bids, 8);
      }
    });

    it("random auction, c = 16, n = 4 (project parameters)", function () {
      const bids = Array.from({ length: 4 }, () => randomBid(16));
      checkAuction(bids, 16);
    });

    it("random large auction, c = 16, n = 100", function () {
      this.timeout(20 * 60_000); // proves and verifies 1,600 round proofs off-chain
      const bids = Array.from({ length: 100 }, () => randomBid(16));
      checkAuction(bids, 16);
    });
  });

  /**
   * Exclusive privacy (as in SEAL): a coalition C, even a single honest-but-curious bidder, can compute
   * K_j = −Σ_{c∈C} x_cj·Y_cj from its own keys. Since Σ_i x_ij·Y_ij = O, Σ_{h∉C} b_hj = K_j iff every
   * bidder outside C submitted a 1-cryptogram. C thus learns, per round, the AND of the honest bidders'
   * d_hj, which is the d history of the lowest honest bid: its bits up to the round in which it drops out.
   */
  describe("Exclusive privacy: what a coalition learns", function () {
    /** The view of coalition C: bit j is 1 iff all bidders outside C submitted 1-cryptograms. */
    function coalitionView(bids: number[], coalition: number[], c: number) {
      const { transcript, bidders } = runAuction(bids, c);
      // The coalition uses only its own secret keys (private in Bidder, read here for the test only).
      const xOf = (k: number) => (bidders[k] as unknown as { secret: { x: bigint[] } }).secret.x;
      const view: number[] = [];
      for (let j = 1; j <= c; j++) {
        const Xj = transcript.registrations.map((reg) => reg.X[j]);
        let sum = G_ZERO;
        transcript.b.forEach((bk, k) => {
          sum = pointAdd(sum, coalition.includes(k) ? scalarMul(computeY(Xj, k), xOf(k)[j]) : bk[j]);
        });
        view.push(sum.equals(G_ZERO) ? 1 : 0);
      }
      // The view equals the d history of the lowest honest bid.
      const honest = bids.map((_, k) => k).filter((k) => !coalition.includes(k));
      const lowest = honest.reduce((a, k) => (bids[k] < bids[a] ? k : a));
      expect(view).to.deep.equal(bidders[lowest].dHistory.slice(1));
      return { view: parseInt(view.join(""), 2), price: transcript.winningPrice };
    }

    it("a curious winner reads the second-lowest bid (case A1)", function () {
      const { view, price } = coalitionView([20, 21, 200, 210], [0], 8);
      expect(price).to.equal(20);
      expect(view).to.equal(21);
    });

    it("same price and own bid, different view (case A2)", function () {
      const { view, price } = coalitionView([20, 150, 200, 210], [0], 8);
      expect(price).to.equal(20);
      expect(view).to.equal(0b11111111);
    });

    it("swapping two honest bids does not change the view (cases B1, B2)", function () {
      expect(coalitionView([20, 21, 250, 240], [0, 2], 8).view).to.equal(21);
      expect(coalitionView([20, 240, 250, 21], [0, 2], 8).view).to.equal(21);
    });
  });
});
