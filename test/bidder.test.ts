import { expect } from "chai";
import { Bidder, RegistrationViem } from "../utils/bidder";
import { G1PointViem, viemToPoint } from "../utils/math";
import { bitsToPrice, lastDecidingPosition, prevDecidingPosition, tally, verifyReveal } from "../utils/protocol";
import { runAuction, simulatorContext } from "../utils/simulator";

/** A bidder with context set (index not set). */
function makeBidder(p: number, c: number, k = 0) {
  const v = new Bidder(p, c);
  v.setContext(simulatorContext(k));
  return v;
}

/**
 * Drive an auction through the Bidder class using only viem-encoded data,
 * mimicking what the contract stores and returns. (Proofs are checked in the simulator
 * and on-chain tests; here the focus is the contract data format.)
 */
function runWithBidders(bids: number[], c: number) {
  const bidders = bids.map((p, k) => makeBidder(p, c, k));

  // Phase 2: "contract" stores registrations in arrival order and assigns indices.
  const board: RegistrationViem[] = [];
  bidders.forEach((v) => {
    board.push(v.registration);
    v.setIndex(board.length - 1);
  });

  // Phase 3: rounds j = 1 … c.
  const b: G1PointViem[][] = board.map((reg) => [reg.b0]);
  const T = [1];
  for (let j = 1; j <= c; j++) {
    const Xj = board.map((reg) => reg.X[j]);
    const Xp = board.map((reg) => reg.X[prevDecidingPosition(T, j)]);
    const round = bidders.map((v) => v.round(j, Xj, Xp, T).b);
    round.forEach((bij, i) => b[i].push(bij));
    T.push(tally(round.map(viemToPoint)));
  }

  const jStar = lastDecidingPosition(T);
  return { bidders, board, b, T, jStar, price: bitsToPrice(T) };
}

describe("Bidder", function () {
  this.timeout(300_000);

  it("registration has the expected shape", function () {
    const reg = makeBidder(5, 4).registration;
    expect(reg.epsilon).to.have.length(4);
    expect(reg.X).to.have.length(5);
    expect(reg.R).to.have.length(5);
    expect(reg.keyProofs).to.have.length(5);
    expect(reg.bitProofs).to.have.length(4);
    for (const key of ["x_a", "x_b", "y_a", "y_b"]) expect(reg.b0).to.have.property(key);
  });

  it("registration is generated once and cached", function () {
    const v = makeBidder(5, 4);
    expect(v.registration).to.equal(v.registration);
  });

  it("full auction through viem encoding (contract format) matches max(bids)", function () {
    const bids = [11, 13, 6, 9];
    const { bidders, board, b, T, jStar, price } = runWithBidders(bids, 4);
    expect(price).to.equal(13);
    expect(T).to.deep.equal([1, 1, 1, 0, 1]);

    bidders.forEach((v, i) => {
      if (v.p === 13) {
        const r = v.reveal(jStar);
        const ok = verifyReveal(
          viemToPoint(board[i].X[jStar]), viemToPoint(board[i].R[jStar]), viemToPoint(b[i][jStar]), r,
        );
        expect(ok).to.be.true;
      } else {
        expect(v.isWinner(jStar)).to.be.false;
        expect(() => v.reveal(jStar)).to.throw("Not a winner");
      }
    });
  });

  it("tie: every tied bidder can reveal (simulator)", function () {
    const { bidders, transcript, winners } = runAuction([12, 7, 12], 4);
    expect(bidders.filter((v) => v.isWinner(transcript.jStar)).map((v) => v.index)).to.deep.equal([0, 2]);
    expect(winners).to.deep.equal([0, 2]);
  });

  it("random auction, c = 16, n = 4 (simulator, proofs verified)", function () {
    const bids = Array.from({ length: 4 }, () => 1 + Math.floor(Math.random() * 65535));
    const { bidders, transcript } = runAuction(bids, 16);
    const price = transcript.winningPrice;
    expect(price).to.equal(Math.max(...bids));
    bidders.forEach((v) => expect(v.isWinner(transcript.jStar)).to.equal(v.p === price));
  });

  describe("misuse", function () {
    /** Two registered bidders v (index 0) and w (index 1). */
    function pair() {
      const v = makeBidder(3, 4, 0), w = makeBidder(5, 4, 1);
      v.setIndex(0);
      w.setIndex(1);
      const col = (j: number) => [v.registrationPoints.X[j], w.registrationPoints.X[j]];
      return { v, w, col };
    }

    it("rejects proofs before the context is set", function () {
      const v = new Bidder(3, 4);
      expect(() => v.registration).to.throw("Context not set");
      expect(() => v.setContext(simulatorContext(0))).to.not.throw();
      expect(() => v.setContext(simulatorContext(1))).to.throw("already set");
    });

    it("rejects a round before the index is set", function () {
      const v = makeBidder(3, 4);
      const X1 = [v.registrationPoints.X[1]], X0 = [v.registrationPoints.X[0]];
      expect(() => v.round(1, X1, X0, [1])).to.throw("Index not set");
    });

    it("rejects rounds out of order", function () {
      const { v, col } = pair();
      expect(() => v.round(2, col(2), col(0), [1, 0])).to.throw("out of order");
      v.round(1, col(1), col(0), [1]);
      expect(() => v.round(1, col(1), col(0), [1])).to.throw("out of order");
    });

    it("rejects a T history without T_0 = 1 or too short", function () {
      const { v, col } = pair();
      expect(() => v.round(1, col(1), col(0), [0])).to.throw("T[0]");
      v.round(1, col(1), col(0), [1]);
      expect(() => v.round(2, col(2), col(0), [1])).to.throw("T history");
    });

    it("rejects columns that do not contain the bidder's own keys", function () {
      const { v, col } = pair();
      expect(() => v.round(1, col(2), col(0), [1])).to.throw("X_ij");
      expect(() => v.round(1, col(1), col(1), [1])).to.throw("←j");
    });

    it("rejects reveal before all rounds are done", function () {
      const v = makeBidder(3, 4);
      expect(() => v.reveal(0)).to.throw("not finished");
    });

    it("index can be set only once", function () {
      const v = makeBidder(3, 4);
      v.setIndex(1);
      expect(() => v.setIndex(2)).to.throw("already set");
    });
  });
});
