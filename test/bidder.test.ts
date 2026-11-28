import { expect } from "chai";
import { Bidder, RegistrationViem } from "../utils/bidder";
import { G1PointViem, viemToPoint } from "../utils/math";
import { bitsToPrice, lastDecidingPosition, tally, verifyReveal } from "../utils/protocol";
import { runAuction } from "../utils/simulator";

/**
 * Drive an auction through the Bidder class using only viem-encoded data,
 * mimicking what the contract will store and return.
 */
function runWithBidders(bids: number[], c: number) {
  const bidders = bids.map((p) => new Bidder(p, c));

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
    const round = bidders.map((v) => v.cryptogram(j, Xj, T));
    round.forEach((bij, i) => b[i].push(bij));
    T.push(tally(round.map(viemToPoint)));
  }

  const jStar = lastDecidingPosition(T);
  return { bidders, board, b, T, jStar, price: bitsToPrice(T) };
}

describe("Bidder", function () {
  this.timeout(120_000);

  it("registration has the expected shape", function () {
    const reg = new Bidder(5, 4).registration;
    expect(reg.epsilon).to.have.length(4);
    expect(reg.X).to.have.length(5);
    expect(reg.R).to.have.length(5);
    for (const key of ["x_a", "x_b", "y_a", "y_b"]) expect(reg.b0).to.have.property(key);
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

  it("random auctions, c = 16, n = 4 (simulator)", function () {
    for (let run = 0; run < 3; run++) {
      const bids = Array.from({ length: 4 }, () => 1 + Math.floor(Math.random() * 65535));
      const { bidders, transcript } = runAuction(bids, 16);
      const price = transcript.winningPrice;
      expect(price).to.equal(Math.max(...bids));
      bidders.forEach((v) => expect(v.isWinner(transcript.jStar)).to.equal(v.p === price));
    }
  });

  describe("misuse", function () {
    it("rejects a cryptogram request before the index is set", function () {
      const v = new Bidder(3, 4);
      expect(() => v.cryptogram(1, [v.registration.X[1]], [1])).to.throw("Index not set");
    });

    it("rejects rounds out of order", function () {
      const v = new Bidder(3, 4);
      const w = new Bidder(5, 4);
      v.setIndex(0);
      const Xj = (j: number) => [v.registration.X[j], w.registration.X[j]];
      expect(() => v.cryptogram(2, Xj(2), [1, 0])).to.throw("out of order");
      v.cryptogram(1, Xj(1), [1]);
      expect(() => v.cryptogram(1, Xj(1), [1])).to.throw("out of order");
    });

    it("rejects a T history without T_0 = 1 or too short", function () {
      const v = new Bidder(3, 4);
      const w = new Bidder(5, 4);
      v.setIndex(0);
      expect(() => v.cryptogram(1, [v.registration.X[1], w.registration.X[1]], [0])).to.throw("T[0]");
      v.cryptogram(1, [v.registration.X[1], w.registration.X[1]], [1]);
      expect(() => v.cryptogram(2, [v.registration.X[2], w.registration.X[2]], [1])).to.throw("T history");
    });

    it("rejects reveal before all rounds are done", function () {
      const v = new Bidder(3, 4);
      expect(() => v.reveal(0)).to.throw("not finished");
    });

    it("index can be set only once", function () {
      const v = new Bidder(3, 4);
      v.setIndex(1);
      expect(() => v.setIndex(2)).to.throw("already set");
    });
  });
});
