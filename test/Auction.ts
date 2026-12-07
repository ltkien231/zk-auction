import { loadFixture } from "@nomicfoundation/hardhat-toolbox-viem/network-helpers";
import { expect } from "chai";
import hre from "hardhat";
import { encodeAbiParameters, getAddress, keccak256, parseEther } from "viem";
import {
  Bidder, BIT_LENGTH, G_POINT, RegistrationViem, computeY, pointToViem, randomScalar, viemToPoint,
} from "../utils";

const G_VIEM  = pointToViem(G_POINT);
const DEPOSIT = parseEther("1");
const c       = BIT_LENGTH;

const BIDS     = [583, 324, 903, 785];       // max 903, unique winner (index 2)
const TIE_BIDS = [12000, 7, 12000, 500];     // tie between index 0 and 2

const POINT_ABI = [
  { name: "x_a", type: "bytes32" }, { name: "x_b", type: "bytes32" },
  { name: "y_a", type: "bytes32" }, { name: "y_b", type: "bytes32" },
] as const;
const EPSILON_ABI = [{
  type: "tuple",
  components: [
    { name: "E", type: "tuple", components: POINT_ABI },
    { name: "A", type: "tuple", components: POINT_ABI },
    { name: "B", type: "tuple", components: POINT_ABI },
  ],
}] as const;

// ─── Helpers ─────────────────────────────────────────────────────────────────

async function deploy(nBidders: number) {
  const [seller, ...rest] = await hre.viem.getWalletClients();
  const wallets   = rest.slice(0, nBidders);
  const whitelist = wallets.map((w) => getAddress(w.account.address));
  const auction   = await hre.viem.deployContract("Auction", [whitelist], { value: DEPOSIT });
  const publicClient = await hre.viem.getPublicClient();
  return { auction, seller, wallets, publicClient };
}

type Deployed = Awaited<ReturnType<typeof deploy>>;

/** A Bidder whose proofs are bound to this chain, this auction and the wallet's address. */
async function bidderFor(d: Deployed, p: number, k: number) {
  const v = new Bidder(p, c);
  v.setContext({
    chainId: BigInt(await d.publicClient.getChainId()),
    contract: d.auction.address,
    bidder: getAddress(d.wallets[k].account.address),
  });
  return v;
}

/** addBidder arguments from a registration. */
const regArgs = (reg: RegistrationViem) =>
  [reg.epsilon, reg.X, reg.R, reg.b0, reg.keyProofs, reg.bitProofs] as [
    typeof reg.epsilon, typeof reg.X, typeof reg.R, typeof reg.b0, typeof reg.keyProofs, typeof reg.bitProofs,
  ];

/** Deploy, create one Bidder per bid, register all, set indices from the contract. */
async function setup(bids: number[]) {
  const ctx = await deploy(bids.length);
  const bidders: Bidder[] = [];
  for (let k = 0; k < bids.length; k++) {
    const v = await bidderFor(ctx, bids[k], k);
    await ctx.auction.write.addBidder(regArgs(v.registration), { account: ctx.wallets[k].account, value: DEPOSIT });
    v.setIndex(Number(await ctx.auction.read.bidderIndex([ctx.wallets[k].account.address])));
    bidders.push(v);
  }
  return { ...ctx, bidders, bids };
}

type Ctx = Awaited<ReturnType<typeof setup>>;

/** Inputs every bidder needs for round j, read from the contract (columns decoded once). */
async function roundInputs(ctx: Ctx, j: number) {
  const p  = await ctx.auction.read.lastDeciding();
  const Xj = (await ctx.auction.read.getXColumn([BigInt(j)])).map(viemToPoint);
  const Xp = (await ctx.auction.read.getXColumn([p])).map(viemToPoint);
  const T  = (await ctx.auction.read.getT()).map(Number);
  return { Xj, Xp, T };
}

/** Bidder k's submission for round j, as submitCryptogram arguments. */
function submissionArgs(ctx: Ctx, k: number, j: number, inp: Awaited<ReturnType<typeof roundInputs>>) {
  const s = ctx.bidders[k].round(j, inp.Xj, inp.Xp, inp.T);
  return [BigInt(j), s.b, s.epsilon, s.proof] as [bigint, typeof s.b, typeof s.epsilon, typeof s.proof];
}

/** Phase 3: every bidder submits b_ij and π_ij for j = 1 … c. */
async function runRounds(ctx: Ctx) {
  for (let j = 1; j <= c; j++) {
    const inp = await roundInputs(ctx, j);
    for (let k = 0; k < ctx.bidders.length; k++) {
      await ctx.auction.write.submitCryptogram(submissionArgs(ctx, k, j, inp), { account: ctx.wallets[k].account });
    }
  }
}

const registeredFixture = () => setup(BIDS);
async function finishedFixture() { const ctx = await setup(BIDS); await runRounds(ctx); return ctx; }
async function tieFixture()      { const ctx = await setup(TIE_BIDS); await runRounds(ctx); return ctx; }

const bitsOf = (p: number) => [1, ...p.toString(2).padStart(c, "0").split("").map(Number)];
const winnerOf = (bids: number[]) => bids.indexOf(Math.max(...bids));

// ─── Tests ───────────────────────────────────────────────────────────────────

describe("Auction", function () {
  this.timeout(300_000);

  // ─── Phase 1 ───────────────────────────────────────────────────────────────

  describe("Deployment", function () {
    it("sets seller, n, deposit and T_0 = 1", async function () {
      const { auction, seller, wallets } = await deploy(4);
      expect(await auction.read.seller()).to.equal(getAddress(seller.account.address));
      expect(await auction.read.n()).to.equal(BigInt(wallets.length));
      expect(await auction.read.deposit()).to.equal(DEPOSIT);
      expect(await auction.read.getT()).to.deep.equal([1]);
      expect(await auction.read.currentRound()).to.equal(0n);
    });

    it("rejects a deploy without deposit or with fewer than 2 bidders", async function () {
      const [, a, b] = await hre.viem.getWalletClients();
      await expect(hre.viem.deployContract("Auction", [[a.account.address, b.account.address]]))
        .to.be.rejectedWith("Seller must deposit");
      await expect(hre.viem.deployContract("Auction", [[a.account.address]], { value: DEPOSIT }))
        .to.be.rejectedWith("Need at least 2 bidders");
    });

    it("rejects a whitelist with a zero address, a duplicate, or the seller", async function () {
      const [seller, a, b] = await hre.viem.getWalletClients();
      const zero = "0x0000000000000000000000000000000000000000";
      await expect(hre.viem.deployContract("Auction", [[a.account.address, zero]], { value: DEPOSIT }))
        .to.be.rejectedWith("Zero address in whitelist");
      await expect(hre.viem.deployContract("Auction", [[a.account.address, b.account.address, a.account.address]], { value: DEPOSIT }))
        .to.be.rejectedWith("Duplicate in whitelist");
      await expect(hre.viem.deployContract("Auction", [[a.account.address, seller.account.address]], { value: DEPOSIT }))
        .to.be.rejectedWith("Seller cannot bid");
    });
  });

  // ─── Phase 2 ───────────────────────────────────────────────────────────────

  describe("addBidder", function () {
    it("stores X, R, b0 and the per-bit ε hashes", async function () {
      const { auction, bidders } = await loadFixture(registeredFixture);
      for (const v of bidders) {
        const i = BigInt(v.index);
        const reg = v.registration;
        expect(await auction.read.getX([i])).to.deep.equal(reg.X);
        expect(await auction.read.getR([i])).to.deep.equal(reg.R);
        expect(await auction.read.getCryptogram([i, 0n])).to.deep.equal(reg.b0);
        for (let j = 1; j <= c; j++) {
          expect(await auction.read.epsilonHash([i, BigInt(j)]))
            .to.equal(keccak256(encodeAbiParameters(EPSILON_ABI, [reg.epsilon[j - 1]])));
        }
      }
    });

    it("computes Y_ij = Q_ij − S_j equal to the off-chain Y_ij", async function () {
      const { auction, bidders } = await loadFixture(registeredFixture);
      for (const j of [0, 1, c]) {
        const col = (await auction.read.getXColumn([BigInt(j)])).map(viemToPoint);
        for (const v of bidders) {
          const onChain = viemToPoint(await auction.read.getY([BigInt(v.index), BigInt(j)]));
          expect(onChain.equals(computeY(col, v.index))).to.be.true;
        }
      }
    });

    it("assigns indices in registration order and opens round 1 when all n joined", async function () {
      const { auction, bidders } = await loadFixture(registeredFixture);
      expect(bidders.map((v) => v.index)).to.deep.equal([0, 1, 2, 3]);
      expect(await auction.read.bidderCount()).to.equal(4n);
      expect(await auction.read.currentRound()).to.equal(1n);
    });

    it("rejects invalid registrations", async function () {
      const d = await deploy(3);
      const { auction, wallets } = d;
      const [, , , , outsider] = await hre.viem.getWalletClients();
      const reg = (await bidderFor(d, 5, 0)).registration;
      const args = regArgs(reg);
      const as0 = { account: wallets[0].account, value: DEPOSIT };

      await expect(auction.write.addBidder(args, { account: outsider.account, value: DEPOSIT }))
        .to.be.rejectedWith("Not whitelisted");
      await expect(auction.write.addBidder(args, { account: wallets[0].account, value: 1n }))
        .to.be.rejectedWith("Must match seller deposit");
      await expect(auction.write.addBidder(regArgs({ ...reg, epsilon: reg.epsilon.slice(1) }), as0))
        .to.be.rejectedWith("Wrong number of commitments");
      await expect(auction.write.addBidder(regArgs({ ...reg, X: reg.X.slice(1) }), as0))
        .to.be.rejectedWith("Wrong number of public keys");

      await auction.write.addBidder(args, as0);
      await expect(auction.write.addBidder(args, as0)).to.be.rejectedWith("Already registered");
    });

    it("rejects invalid or replayed registration proofs", async function () {
      const d = await deploy(3);
      const { auction, wallets } = d;
      const reg = (await bidderFor(d, 5, 0)).registration;
      const as1 = { account: wallets[1].account, value: DEPOSIT };

      // Proofs are bound to wallet 0's address: wallet 1 cannot reuse them.
      await expect(auction.write.addBidder(regArgs(reg), as1)).to.be.rejectedWith("Invalid key proof");

      const own = (await bidderFor(d, 5, 1)).registration;
      const badKey = own.keyProofs.map((pr, j) => (j === 3 ? { e: pr.e, z: [[pr.z[0][0] + 1n, pr.z[0][1]]] } : pr));
      await expect(auction.write.addBidder(regArgs({ ...own, keyProofs: badKey }), as1))
        .to.be.rejectedWith("Invalid key proof");
      await expect(auction.write.addBidder(regArgs({ ...own, b0: own.X[0] }), as1))
        .to.be.rejectedWith("Invalid key proof"); // π_0: b0 must be x_0·R_0
      const badBit = own.bitProofs.map((pr, k) => (k === 5 ? { e: [pr.e[1], pr.e[0]], z: pr.z } : pr));
      await expect(auction.write.addBidder(regArgs({ ...own, bitProofs: badBit }), as1))
        .to.be.rejectedWith("Invalid bit proof");
      const swapped = [...own.epsilon];
      [swapped[0], swapped[1]] = [swapped[1], swapped[0]];
      await expect(auction.write.addBidder(regArgs({ ...own, epsilon: swapped }), as1))
        .to.be.rejectedWith("Invalid bit proof");

      await auction.write.addBidder(regArgs(own), as1);
    });
  });

  // ─── Phase 3 ───────────────────────────────────────────────────────────────

  describe("submitCryptogram", function () {
    it("rejects submissions before all bidders registered", async function () {
      const d = await deploy(2);
      const v = await bidderFor(d, 5, 0);
      await d.auction.write.addBidder(regArgs(v.registration), { account: d.wallets[0].account, value: DEPOSIT });
      const eps = v.registration.epsilon[0];
      await expect(d.auction.write.submitCryptogram([1n, G_VIEM, eps, { e: [], z: [] }], { account: d.wallets[0].account }))
        .to.be.rejectedWith("Not in a round");
    });

    it("enforces round order, one submission per round, and bidders only", async function () {
      const ctx = await setup(BIDS); // fresh Bidders: this test advances bidder 0's round state
      const { auction, wallets, seller } = ctx;
      const inp = await roundInputs(ctx, 1);
      const args = submissionArgs(ctx, 0, 1, inp);

      await expect(auction.write.submitCryptogram([2n, args[1], args[2], args[3]], { account: wallets[0].account }))
        .to.be.rejectedWith("Wrong round");
      await auction.write.submitCryptogram(args, { account: wallets[0].account });
      await expect(auction.write.submitCryptogram(args, { account: wallets[0].account }))
        .to.be.rejectedWith("Already submitted");
      await expect(auction.write.submitCryptogram(args, { account: seller.account }))
        .to.be.rejectedWith("Not a registered bidder");
      expect(await auction.read.roundCount()).to.equal(1n);
    });

    it("rejects a wrong cryptogram, a wrong ε, a tampered or replayed proof", async function () {
      const ctx = await setup(BIDS);
      const { auction, wallets } = ctx;
      const inp = await roundInputs(ctx, 1);
      const [j, b, eps, proof] = submissionArgs(ctx, 0, 1, inp);
      const as = (k: number) => ({ account: wallets[k].account });

      // b swapped for another point: the proof no longer matches.
      await expect(auction.write.submitCryptogram([j, G_VIEM, eps, proof], as(0)))
        .to.be.rejectedWith("Invalid round proof");
      // ε of another bit position.
      await expect(auction.write.submitCryptogram([j, b, ctx.bidders[0].registration.epsilon[1], proof], as(0)))
        .to.be.rejectedWith("Commitment mismatch");
      // Tampered response.
      const bad = { e: proof.e, z: proof.z.map((zs, k) => (k === 0 ? [zs[0] + 1n, ...zs.slice(1)] : zs)) };
      await expect(auction.write.submitCryptogram([j, b, eps, bad], as(0)))
        .to.be.rejectedWith("Invalid round proof");
      // Bidder 1 replays bidder 0's submission (with bidder 1's own ε): proof is bound to bidder 0.
      await expect(auction.write.submitCryptogram([j, b, ctx.bidders[1].registration.epsilon[0], proof], as(1)))
        .to.be.rejectedWith("Invalid round proof");

      await auction.write.submitCryptogram([j, b, eps, proof], as(0));
    });

    it("computes T and the winning price = max(bids)", async function () {
      const { auction, bids } = await loadFixture(finishedFixture);
      const max = Math.max(...bids);
      expect((await auction.read.getT()).map(Number)).to.deep.equal(bitsOf(max));
      expect(await auction.read.winningPrice()).to.equal(BigInt(max));
      expect(await auction.read.currentRound()).to.equal(BigInt(c + 1));
      const jStar = max.toString(2).padStart(c, "0").lastIndexOf("1") + 1;
      expect(await auction.read.lastDeciding()).to.equal(BigInt(jStar));
    });

    it("rejects submissions after the last round", async function () {
      const { auction, wallets, bidders } = await loadFixture(finishedFixture);
      const bidders0Eps = () => bidders[0].registration.epsilon[0];
      await expect(auction.write.submitCryptogram([BigInt(c + 1), G_VIEM, bidders0Eps(), { e: [], z: [] }],
        { account: wallets[0].account })).to.be.rejectedWith("Not in a round");
    });
  });

  // ─── Phase 4 ───────────────────────────────────────────────────────────────

  describe("declareWinner", function () {
    it("rejects a claim before the rounds finish", async function () {
      const { auction, wallets } = await loadFixture(registeredFixture);
      await expect(auction.write.declareWinner([1n], { account: wallets[0].account }))
        .to.be.rejectedWith("Rounds not finished");
    });

    it("accepts the winner's reveal and rejects losers", async function () {
      const { auction, wallets, bidders, bids } = await loadFixture(finishedFixture);
      const jStar = Number(await auction.read.lastDeciding());
      const w = winnerOf(bids);

      for (let k = 0; k < bidders.length; k++) {
        if (k === w) continue;
        expect(bidders[k].isWinner(jStar)).to.be.false;
        const ownR = (bidders[k] as any).secret.r[jStar] as bigint; // loser's real r_ij*
        await expect(auction.write.declareWinner([ownR], { account: wallets[k].account }))
          .to.be.rejectedWith("Invalid reveal");
      }
      await expect(auction.write.declareWinner([randomScalar()], { account: wallets[w].account }))
        .to.be.rejectedWith("Invalid reveal");

      await auction.write.declareWinner([bidders[w].reveal(jStar)], { account: wallets[w].account });
      expect(await auction.read.winner()).to.equal(getAddress(wallets[w].account.address));
    });

    it("tie: the first valid claim wins, the second is rejected", async function () {
      const { auction, wallets, bidders } = await loadFixture(tieFixture);
      const jStar = Number(await auction.read.lastDeciding());
      expect(await auction.read.winningPrice()).to.equal(12000n);
      expect(bidders.filter((v) => v.isWinner(jStar)).map((v) => v.index)).to.deep.equal([0, 2]);

      await auction.write.declareWinner([bidders[2].reveal(jStar)], { account: wallets[2].account });
      await expect(auction.write.declareWinner([bidders[0].reveal(jStar)], { account: wallets[0].account }))
        .to.be.rejectedWith("Winner already declared");
      expect(await auction.read.winner()).to.equal(getAddress(wallets[2].account.address));
    });
  });

  // ─── Large auction ─────────────────────────────────────────────────────────

  describe("Large auction (c = 16, n = 50)", function () {
    it("runs all phases and finds max(bids)", async function () {
      const nBidders = 50;
      const bids = Array.from({ length: nBidders }, () => 1 + Math.floor(Math.random() * (2 ** c - 1)));
      const max = Math.max(...bids);
      const expectedWinners = bids.map((p, k) => (p === max ? k : -1)).filter((k) => k >= 0);

      const ctx = await setup(bids);
      expect(await ctx.auction.read.bidderCount()).to.equal(BigInt(nBidders));
      expect(await ctx.auction.read.currentRound()).to.equal(1n);

      await runRounds(ctx);
      expect((await ctx.auction.read.getT()).map(Number)).to.deep.equal(bitsOf(max));
      expect(await ctx.auction.read.winningPrice()).to.equal(BigInt(max));

      const jStar = Number(await ctx.auction.read.lastDeciding());
      const claimants = ctx.bidders.map((v, k) => (v.isWinner(jStar) ? k : -1)).filter((k) => k >= 0);
      expect(claimants).to.deep.equal(expectedWinners);

      const w = expectedWinners[0];
      await ctx.auction.write.declareWinner([ctx.bidders[w].reveal(jStar)], { account: ctx.wallets[w].account });
      expect(await ctx.auction.read.winner()).to.equal(getAddress(ctx.wallets[w].account.address));

      await ctx.auction.write.settle({ account: ctx.wallets[w].account, value: BigInt(max) });
      await ctx.auction.write.finalize();
      expect(await ctx.publicClient.getBalance({ address: ctx.auction.address })).to.equal(0n);
    });
  });

  // ─── Phases 5 & 6 ──────────────────────────────────────────────────────────

  describe("settle and finalize", function () {
    async function declaredFixture() {
      const ctx = await loadFixture(finishedFixture);
      const jStar = Number(await ctx.auction.read.lastDeciding());
      const w = winnerOf(ctx.bids);
      await ctx.auction.write.declareWinner([ctx.bidders[w].reveal(jStar)], { account: ctx.wallets[w].account });
      return { ...ctx, w, price: BigInt(Math.max(...ctx.bids)) };
    }

    it("rejects settle/finalize out of order or by the wrong party", async function () {
      const { auction, wallets, w, price } = await loadFixture(declaredFixture);
      const loser = (w + 1) % wallets.length;
      await expect(auction.write.finalize()).to.be.rejectedWith("Not settled");
      await expect(auction.write.settle({ account: wallets[loser].account, value: price }))
        .to.be.rejectedWith("Only winner can settle");
      await expect(auction.write.settle({ account: wallets[w].account, value: price - 1n }))
        .to.be.rejectedWith("Must pay winning price");
    });

    it("refunds losers, pays the seller, returns deposits", async function () {
      const { auction, wallets, seller, publicClient, w, price } = await loadFixture(declaredFixture);
      const balance = (addr: `0x${string}`) => publicClient.getBalance({ address: addr });
      const losers = wallets.filter((_, k) => k !== w);

      const losersBefore = await Promise.all(losers.map((l) => balance(l.account.address)));
      await auction.write.settle({ account: wallets[w].account, value: price });
      const losersAfter = await Promise.all(losers.map((l) => balance(l.account.address)));
      losersAfter.forEach((after, k) => expect(after).to.equal(losersBefore[k] + DEPOSIT));
      await expect(auction.write.settle({ account: wallets[w].account, value: price }))
        .to.be.rejectedWith("Already settled");

      await expect(auction.write.finalize({ account: wallets[w].account }))
        .to.be.rejectedWith("Only seller can call");

      const sellerBefore = await balance(seller.account.address);
      const winnerBefore = await balance(wallets[w].account.address);
      const hash = await auction.write.finalize();
      const receipt = await publicClient.waitForTransactionReceipt({ hash });
      const gas = receipt.gasUsed * receipt.effectiveGasPrice;

      expect(await balance(seller.account.address)).to.equal(sellerBefore + DEPOSIT + price - gas);
      expect(await balance(wallets[w].account.address)).to.equal(winnerBefore + DEPOSIT);
      expect(await publicClient.getBalance({ address: auction.address })).to.equal(0n);
      expect(await auction.read.auctionEnded()).to.be.true;
    });
  });
});
