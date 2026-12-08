import { expect } from "chai";
import { G_POINT } from "../utils/constants";
import { pointAdd, randomScalar, scalarMul } from "../utils/math";
import { commitBit, computeY, createBidder, cryptogram } from "../utils/protocol";
import {
  OrProof, ProofContext, R_ORDER, TAGS, bitBranches, keyBranches, loseBranches, proveOr, roundBranches, roundBranchIndex,
  verifyOr,
} from "../utils/nizk";

const ctx: ProofContext = {
  chainId: 31337n,
  contract: "0x00000000000000000000000000000000000000a1",
  bidder: "0x0000000000000000000000000000000000000001",
};
const other: ProofContext = { ...ctx, bidder: "0x0000000000000000000000000000000000000002" };

const clone = (p: OrProof): OrProof => ({ e: [...p.e], z: p.z.map((zs) => [...zs]) });

describe("NIZK", function () {
  this.timeout(120_000);

  describe("π_key (Schnorr AND, plus π_0 at j = 0)", function () {
    const { secret, reg } = createBidder(5, 4);

    it("accepts honest proofs for every j", function () {
      for (let j = 0; j <= 4; j++) {
        const br = keyBranches(j, reg.X[j], reg.R[j], reg.b0);
        const proof = proveOr(TAGS.KEY, ctx, j, 0, br, 0, [secret.x[j], secret.r[j]]);
        expect(verifyOr(TAGS.KEY, ctx, j, 0, br, proof)).to.be.true;
      }
    });

    it("rejects a wrong b_0 (π_0) and wrong witnesses", function () {
      const badB0 = scalarMul(G_POINT, randomScalar());
      const br = keyBranches(0, reg.X[0], reg.R[0], badB0);
      expect(verifyOr(TAGS.KEY, ctx, 0, 0, br, proveOr(TAGS.KEY, ctx, 0, 0, br, 0, [secret.x[0], secret.r[0]]))).to.be.false;

      const br1 = keyBranches(1, reg.X[1], reg.R[1], reg.b0);
      expect(verifyOr(TAGS.KEY, ctx, 1, 0, br1, proveOr(TAGS.KEY, ctx, 1, 0, br1, 0, [secret.x[2], secret.r[1]]))).to.be.false;
    });

    it("is bound to tag, bidder, j and aux (no replay)", function () {
      const br = keyBranches(1, reg.X[1], reg.R[1], reg.b0);
      const proof = proveOr(TAGS.KEY, ctx, 1, 0, br, 0, [secret.x[1], secret.r[1]]);
      expect(verifyOr(TAGS.KEY, other, 1, 0, br, proof)).to.be.false;
      expect(verifyOr(TAGS.KEY, { ...ctx, chainId: 1n }, 1, 0, br, proof)).to.be.false;
      expect(verifyOr(TAGS.KEY, { ...ctx, contract: "0x00000000000000000000000000000000000000b2" }, 1, 0, br, proof)).to.be.false;
      expect(verifyOr(TAGS.KEY, ctx, 2, 0, br, proof)).to.be.false;
      expect(verifyOr(TAGS.KEY, ctx, 1, 1, br, proof)).to.be.false;
      expect(verifyOr(TAGS.BIT, ctx, 1, 0, br, proof)).to.be.false;
    });

    it("rejects tampered or out-of-range scalars and wrong shapes", function () {
      const br = keyBranches(1, reg.X[1], reg.R[1], reg.b0);
      const proof = proveOr(TAGS.KEY, ctx, 1, 0, br, 0, [secret.x[1], secret.r[1]]);
      const p1 = clone(proof); p1.z[0][0] = (p1.z[0][0] + 1n) % R_ORDER;
      const p2 = clone(proof); p2.e[0] = (p2.e[0] + 1n) % R_ORDER;
      const p3 = clone(proof); p3.z[0][1] = p3.z[0][1] + R_ORDER;
      const p4 = clone(proof); p4.z[0].pop();
      for (const p of [p1, p2, p3, p4]) expect(verifyOr(TAGS.KEY, ctx, 1, 0, br, p)).to.be.false;
    });
  });

  describe("π_bit (1-out-of-2)", function () {
    it("accepts ε encoding 0 or 1", function () {
      for (const bit of [0, 1]) {
        const alpha = randomScalar();
        const br = bitBranches(commitBit(bit, alpha, randomScalar()));
        expect(verifyOr(TAGS.BIT, ctx, 1, 0, br, proveOr(TAGS.BIT, ctx, 1, 0, br, bit, [alpha]))).to.be.true;
      }
    });

    it("rejects proving the other bit", function () {
      const alpha = randomScalar();
      const br = bitBranches(commitBit(0, alpha, randomScalar()));
      expect(verifyOr(TAGS.BIT, ctx, 1, 0, br, proveOr(TAGS.BIT, ctx, 1, 0, br, 1, [alpha]))).to.be.false;
    });

    it("rejects ε encoding 2", function () {
      const alpha = randomScalar(), beta = randomScalar();
      const eps = commitBit(1, alpha, beta);
      const eps2 = { ...eps, E: pointAdd(eps.E, G_POINT) }; // (αβ + 2)·G
      const br = bitBranches(eps2);
      for (const real of [0, 1]) {
        expect(verifyOr(TAGS.BIT, ctx, 1, 0, br, proveOr(TAGS.BIT, ctx, 1, 0, br, real, [alpha]))).to.be.false;
      }
    });

    it("hides the bit: simulated challenges are random and proofs are randomized", function () {
      const alpha = randomScalar();
      const br = bitBranches(commitBit(1, alpha, randomScalar()));
      const a = proveOr(TAGS.BIT, ctx, 1, 0, br, 1, [alpha]);
      const b = proveOr(TAGS.BIT, ctx, 1, 0, br, 1, [alpha]);
      expect(a.e[0]).to.not.equal(0n);
      expect(a.e).to.not.deep.equal(b.e);
    });
  });

  describe("π_ij (1-out-of-3)", function () {
    /**
     * Bidder A (index 0) against B (index 1), c = 2. Round j = 2 with previous deciding
     * position p = 1. A has p_A2 = pj; dPrev is A's d at p = 1.
     * Returns the statement for any claimed cryptogram and A's witnesses.
     */
    function scenario(pj: number, dPrev: number) {
      const A = createBidder(pj === 1 ? 1 : 2, 2); // bits [0, 1] or [1, 0]: p_A2 = pj
      const B = createBidder(1, 2);
      const j = 2, p = 1;
      const col = (k: number) => [A.reg.X[k], B.reg.X[k]];
      const Yj = computeY(col(j), 0), Yp = computeY(col(p), 0);
      const bp = cryptogram(dPrev, A.secret.x[p], A.reg.R[p], Yp);
      const stmt = (bj: typeof bp) => roundBranches({
        eps: A.reg.epsilon[j - 1],
        Xj: A.reg.X[j], Rj: A.reg.R[j], Yj, bj,
        Xp: A.reg.X[p], Rp: A.reg.R[p], Yp, bp,
      });
      const one = cryptogram(1, A.secret.x[j], A.reg.R[j], Yj);
      const zero = cryptogram(0, A.secret.x[j], A.reg.R[j], Yj);
      const w3 = [A.secret.x[j], A.secret.x[p], A.secret.alpha[j - 1]];
      const w2 = [A.secret.x[j], A.secret.x[p]];
      const prove = (bj: typeof bp, real: number) =>
        verifyOr(TAGS.ROUND, ctx, j, p, stmt(bj), proveOr(TAGS.ROUND, ctx, j, p, stmt(bj), real, real === 2 ? w2 : w3));
      return { one, zero, prove };
    }

    it("accepts each honest case (branch from p_ij and d_i(←j))", function () {
      for (const [pj, dPrev] of [[1, 1], [0, 1], [0, 0], [1, 0]]) {
        const s = scenario(pj, dPrev);
        const d = pj | dPrev; // reverse auction: d = p ∨ dPrev
        expect(s.prove(d === 1 ? s.one : s.zero, roundBranchIndex(pj, dPrev)), `p=${pj} dPrev=${dPrev}`).to.be.true;
      }
    });

    it("rejects a loser re-entering the race with a 0-cryptogram", function () {
      const s = scenario(0, 1); // committed 0 would keep it in the race, but it already lost
      for (const real of [0, 1, 2]) expect(s.prove(s.zero, real)).to.be.false;
    });

    it("rejects dropping out with a committed 0 while in the race (must submit a 0-cryptogram)", function () {
      const s = scenario(0, 0);
      for (const real of [0, 1, 2]) expect(s.prove(s.one, real)).to.be.false;
    });

    it("rejects staying in with a committed 1 while in the race", function () {
      const s = scenario(1, 0);
      for (const real of [0, 1, 2]) expect(s.prove(s.zero, real)).to.be.false;
    });

    it("rejects a proof bound to another bidder or position", function () {
      const s = scenario(0, 0);
      const A = createBidder(1, 2);
      const br = keyBranches(1, A.reg.X[1], A.reg.R[1], A.reg.b0);
      const proof = proveOr(TAGS.KEY, ctx, 1, 0, br, 0, [A.secret.x[1], A.secret.r[1]]);
      expect(verifyOr(TAGS.ROUND, ctx, 1, 0, br, proof)).to.be.false;
      expect(s.prove(s.zero, 0)).to.be.true;
    });
  });
  describe("π_lose (Chaum-Pedersen: b_j* is a 1-cryptogram)", function () {
    // Bidder A (index 0) against B (index 1) at a position jStar, c = 2.
    const A = createBidder(1, 2);
    const B = createBidder(2, 2);
    const jStar = 2;
    const Y = computeY([A.reg.X[jStar], B.reg.X[jStar]], 0);
    const x = A.secret.x[jStar];
    const loser = cryptogram(1, x, A.reg.R[jStar], Y);  // 1-cryptogram x·Y
    const winner = cryptogram(0, x, A.reg.R[jStar], Y); // 0-cryptogram x·R
    const prove = (b: typeof loser, c: ProofContext = ctx, j = jStar) =>
      proveOr(TAGS.LOSE, c, j, 0, loseBranches(A.reg.X[jStar], Y, b), 0, [x]);
    const verify = (b: typeof loser, proof: OrProof, c: ProofContext = ctx, j = jStar) =>
      verifyOr(TAGS.LOSE, c, j, 0, loseBranches(A.reg.X[jStar], Y, b), proof);

    it("accepts a loser's proof (completeness)", function () {
      expect(verify(loser, prove(loser))).to.be.true;
    });

    it("rejects a winner's proof: a 0-cryptogram is not x·Y (soundness)", function () {
      expect(verify(winner, prove(winner))).to.be.false;
    });

    it("rejects a proof bound to another bidder, position or proof type", function () {
      const proof = prove(loser);
      expect(verify(loser, proof, other)).to.be.false;
      expect(verify(loser, proof, ctx, jStar - 1)).to.be.false;
      expect(verifyOr(TAGS.ROUND, ctx, jStar, 0, loseBranches(A.reg.X[jStar], Y, loser), proof)).to.be.false;
    });
  });
});
