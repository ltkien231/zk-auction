import { loadFixture } from "@nomicfoundation/hardhat-toolbox-viem/network-helpers";
import { expect } from "chai";
import hre from "hardhat";
import { encodeAbiParameters, getAddress, keccak256, parseEther } from "viem";
import { Bidder, BIT_LENGTH, G_POINT, pointToViem, randomScalar, viemToPoint } from "../utils";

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
  type: "tuple[]",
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
  const auction   = await hre.viem.deployContract("Auction", [whitelist, G_VIEM], { value: DEPOSIT });
  const publicClient = await hre.viem.getPublicClient();
  return { auction, seller, wallets, publicClient };
}

/** Deploy, create one Bidder per bid, register all, set indices from the contract. */
async function setup(bids: number[]) {
  const ctx = await deploy(bids.length);
  const bidders = bids.map((p) => new Bidder(p, c));
  for (let k = 0; k < bidders.length; k++) {
    const reg = bidders[k].registration;
    await ctx.auction.write.addBidder([reg.epsilon, reg.X, reg.R, reg.b0], {
      account: ctx.wallets[k].account,
      value: DEPOSIT,
    });
    const i = await ctx.auction.read.bidderIndex([ctx.wallets[k].account.address]);
    bidders[k].setIndex(Number(i));
  }
  return { ...ctx, bidders, bids };
}

type Ctx = Awaited<ReturnType<typeof setup>>;

/** Phase 3: every bidder submits b_ij for j = 1 … c, reading X_kj and T from the contract. */
async function runRounds(ctx: Ctx) {
  for (let j = 1; j <= c; j++) {
    const Xj = (await ctx.auction.read.getXColumn([BigInt(j)])).map(viemToPoint); // decode once per round
    const T  = (await ctx.auction.read.getT()).map(Number);
    for (let k = 0; k < ctx.bidders.length; k++) {
      const b = ctx.bidders[k].cryptogram(j, Xj, T);
      await ctx.auction.write.submitCryptogram([BigInt(j), b], { account: ctx.wallets[k].account });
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
      await expect(hre.viem.deployContract("Auction", [[a.account.address, b.account.address], G_VIEM]))
        .to.be.rejectedWith("Seller must deposit");
      await expect(hre.viem.deployContract("Auction", [[a.account.address], G_VIEM], { value: DEPOSIT }))
        .to.be.rejectedWith("Need at least 2 bidders");
    });
  });

  // ─── Phase 2 ───────────────────────────────────────────────────────────────

  describe("addBidder", function () {
    it("stores X, R, b0 and the ε hash", async function () {
      const { auction, bidders } = await loadFixture(registeredFixture);
      for (const v of bidders) {
        const i = BigInt(v.index);
        const reg = v.registration;
        expect(await auction.read.getX([i])).to.deep.equal(reg.X);
        expect(await auction.read.getR([i])).to.deep.equal(reg.R);
        expect(await auction.read.getCryptogram([i, 0n])).to.deep.equal(reg.b0);
        expect(await auction.read.epsilonHash([i]))
          .to.equal(keccak256(encodeAbiParameters(EPSILON_ABI, [reg.epsilon])));
      }
    });

    it("assigns indices in registration order and opens round 1 when all n joined", async function () {
      const { auction, bidders } = await loadFixture(registeredFixture);
      expect(bidders.map((v) => v.index)).to.deep.equal([0, 1, 2, 3]);
      expect(await auction.read.bidderCount()).to.equal(4n);
      expect(await auction.read.currentRound()).to.equal(1n);
    });

    it("rejects invalid registrations", async function () {
      const { auction, wallets } = await deploy(3);
      const [, , , , outsider] = await hre.viem.getWalletClients();
      const reg = new Bidder(5, c).registration;
      const args: [typeof reg.epsilon, typeof reg.X, typeof reg.R, typeof reg.b0] = [reg.epsilon, reg.X, reg.R, reg.b0];

      await expect(auction.write.addBidder(args, { account: outsider.account, value: DEPOSIT }))
        .to.be.rejectedWith("Not whitelisted");
      await expect(auction.write.addBidder(args, { account: wallets[0].account, value: 1n }))
        .to.be.rejectedWith("Must match seller deposit");
      await expect(auction.write.addBidder([reg.epsilon.slice(1), reg.X, reg.R, reg.b0],
        { account: wallets[0].account, value: DEPOSIT })).to.be.rejectedWith("Wrong number of commitments");
      await expect(auction.write.addBidder([reg.epsilon, reg.X.slice(1), reg.R, reg.b0],
        { account: wallets[0].account, value: DEPOSIT })).to.be.rejectedWith("Wrong number of public keys");

      await auction.write.addBidder(args, { account: wallets[0].account, value: DEPOSIT });
      await expect(auction.write.addBidder(args, { account: wallets[0].account, value: DEPOSIT }))
        .to.be.rejectedWith("Already registered");
    });
  });

  // ─── Phase 3 ───────────────────────────────────────────────────────────────

  describe("submitCryptogram", function () {
    it("rejects submissions before all bidders registered", async function () {
      const { auction, wallets } = await deploy(2);
      const reg = new Bidder(5, c).registration;
      await auction.write.addBidder([reg.epsilon, reg.X, reg.R, reg.b0], { account: wallets[0].account, value: DEPOSIT });
      await expect(auction.write.submitCryptogram([1n, G_VIEM], { account: wallets[0].account }))
        .to.be.rejectedWith("Not in a round");
    });

    it("enforces round order, one submission per round, and bidders only", async function () {
      const { auction, wallets, seller } = await loadFixture(registeredFixture);
      await expect(auction.write.submitCryptogram([2n, G_VIEM], { account: wallets[0].account }))
        .to.be.rejectedWith("Wrong round");
      await auction.write.submitCryptogram([1n, G_VIEM], { account: wallets[0].account });
      await expect(auction.write.submitCryptogram([1n, G_VIEM], { account: wallets[0].account }))
        .to.be.rejectedWith("Already submitted");
      await expect(auction.write.submitCryptogram([1n, G_VIEM], { account: seller.account }))
        .to.be.rejectedWith("Not a registered bidder");
      expect(await auction.read.roundCount()).to.equal(1n);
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
      const { auction, wallets } = await loadFixture(finishedFixture);
      await expect(auction.write.submitCryptogram([BigInt(c + 1), G_VIEM], { account: wallets[0].account }))
        .to.be.rejectedWith("Not in a round");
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
