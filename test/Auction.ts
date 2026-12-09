import { loadFixture, time } from "@nomicfoundation/hardhat-toolbox-viem/network-helpers";
import { expect } from "chai";
import hre from "hardhat";
import { encodeAbiParameters, getAddress, keccak256, parseEther, Hex } from "viem";
import {
  Bidder, BIT_LENGTH, EPSILON_ABI, G_POINT, KeysViem, OpeningViem, R_ORDER, RegistrationViem, TAGS, bitBranches,
  commitBit, computeY, cryptogram, epsilonHash, epsilonToViem, keyBranches, loseBranches, maxBid, pointAdd, scalarMul,
  pointToViem, prevDecidingPosition, proveOr, randomScalar, roundBranchIndex, roundBranches, viemToPoint, xColumns,
} from "../utils";

const G_VIEM  = pointToViem(G_POINT);
const DEPOSIT = parseEther("1");
const c       = BIT_LENGTH;

/** Every phase lasts 15 minutes in the tests (real deployments need different lengths per phase). */
const PERIOD  = 15 * 60;
const PERIODS = {
  registration: BigInt(PERIOD), round: BigInt(PERIOD), reveal: BigInt(PERIOD),
  lose: BigInt(PERIOD), settle: BigInt(PERIOD),
};

const BIDS     = [583, 903, 324, 785];       // min 324, unique winner (index 2)
const TIE_BIDS = [7, 12000, 7, 500];         // tie between index 0 and 2

const POINT_ABI = [
  { name: "x_a", type: "bytes32" }, { name: "x_b", type: "bytes32" },
  { name: "y_a", type: "bytes32" }, { name: "y_b", type: "bytes32" },
] as const;
/** abi.encode(Keys, bytes32), the preimage of keyHash[i][j]. */
const KEYS_HASH_ABI = [
  {
    type: "tuple",
    components: [
      { name: "X", type: "tuple", components: POINT_ABI },
      { name: "R", type: "tuple", components: POINT_ABI },
      { name: "Q", type: "tuple", components: POINT_ABI },
    ],
  },
  { type: "bytes32" },
] as const;
const ZERO_HASH: Hex = `0x${"00".repeat(32)}`;
/** Placeholder keys and opening for calls that are rejected before they are checked. */
const DUMMY_KEYS: KeysViem = { X: G_VIEM, R: G_VIEM, Q: G_VIEM };
const DUMMY_OPEN: OpeningViem = { keys: DUMMY_KEYS, epsilonHash: ZERO_HASH, b: G_VIEM };

// ─── Helpers ─────────────────────────────────────────────────────────────────

async function deploy(nBidders: number) {
  const [purchaser, ...rest] = await hre.viem.getWalletClients();
  const wallets   = rest.slice(0, nBidders);
  const whitelist = wallets.map((w) => getAddress(w.account.address));
  const auction   = await hre.viem.deployContract("Auction", [whitelist, PERIODS], { value: DEPOSIT });
  const publicClient = await hre.viem.getPublicClient();
  return { auction, purchaser, wallets, publicClient };
}

type Deployed = Awaited<ReturnType<typeof deploy>>;

/** X columns cols[j][i] = X_ij from the BidderAdded events (the contract stores only key hashes). */
async function columnsOf(auction: Deployed["auction"]) {
  return xColumns(await auction.getEvents.BidderAdded({}, { fromBlock: 0n }));
}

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
  const p    = Number(await ctx.auction.read.lastDeciding());
  const cols = await columnsOf(ctx.auction);
  const Xj   = cols[j];
  const Xp   = cols[p];
  const T    = (await ctx.auction.read.getT()).map(Number);
  return { Xj, Xp, T };
}

/** Bidder k's submission for round j, as submitCryptogram arguments. */
function submissionArgs(ctx: Ctx, k: number, j: number, inp: Awaited<ReturnType<typeof roundInputs>>) {
  const s = ctx.bidders[k].round(j, inp.Xj, inp.Xp, inp.T);
  return [BigInt(j), s.b, s.epsilon, s.keys, s.prev, s.proof] as
    [bigint, typeof s.b, typeof s.epsilon, typeof s.keys, typeof s.prev, typeof s.proof];
}

/** declareWinner arguments for bidder v: r (default: its own r_ij*) and its opening at j*. */
async function claimArgs(auction: Deployed["auction"], v: Bidder, r?: bigint) {
  const jStar = Number(await auction.read.lastDeciding());
  const open = v.opening(jStar, (await columnsOf(auction))[jStar]);
  return [r ?? v.reveal(jStar), open] as [bigint, OpeningViem];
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

type Wallet = Ctx["wallets"][number];

/** Withdraw everything credited to each wallet; returns the total withdrawn. */
async function withdrawAll(ctx: Pick<Ctx, "auction">, wallets: Wallet[]) {
  let total = 0n;
  for (const w of wallets) {
    const amount = await ctx.auction.read.owed([w.account.address]);
    if (amount > 0n) await ctx.auction.write.withdraw({ account: w.account });
    total += amount;
  }
  return total;
}

/** Deposit plus an equal share of the slashed deposits, as _endAfterTimeout computes it. */
const refundWithShare = (nBlamed: number, nNotBlamed: number) =>
  DEPOSIT + (BigInt(nBlamed) * DEPOSIT) / BigInt(nNotBlamed);

/** proveLoss arguments for bidder k: π_lose and the opening at j*. */
async function loseArgs(ctx: Ctx, k: number) {
  const jStar = Number(await ctx.auction.read.lastDeciding());
  const col = (await columnsOf(ctx.auction))[jStar];
  const v = ctx.bidders[k];
  return [v.proveLoss(jStar, col), v.opening(jStar, col)] as [ReturnType<Bidder["proveLoss"]>, OpeningViem];
}

/** Expected T for a winning (lowest) price p: T_0 = 0, then T_j = bit j of p. */
const bitsOf = (p: number) => [0, ...p.toString(2).padStart(c, "0").split("").map(Number)];
const winnerOf = (bids: number[]) => bids.indexOf(Math.min(...bids));

// ─── Tests ───────────────────────────────────────────────────────────────────

describe("Auction", function () {
  this.timeout(300_000);

  // ─── Phase 1 ───────────────────────────────────────────────────────────────

  describe("Deployment", function () {
    it("sets purchaser, n, deposit and T_0 = 0", async function () {
      const { auction, purchaser, wallets } = await deploy(4);
      expect(await auction.read.purchaser()).to.equal(getAddress(purchaser.account.address));
      expect(await auction.read.n()).to.equal(BigInt(wallets.length));
      expect(await auction.read.deposit()).to.equal(DEPOSIT);
      expect(await auction.read.getT()).to.deep.equal([0]);
      expect(await auction.read.currentRound()).to.equal(0n);
    });

    it("rejects a deploy without deposit or with fewer than 2 bidders", async function () {
      const [, a, b] = await hre.viem.getWalletClients();
      await expect(hre.viem.deployContract("Auction", [[a.account.address, b.account.address], PERIODS]))
        .to.be.rejectedWith("Purchaser must deposit");
      await expect(hre.viem.deployContract("Auction", [[a.account.address], PERIODS], { value: DEPOSIT }))
        .to.be.rejectedWith("Need at least 2 bidders");
    });

    it("rejects a whitelist with a zero address, a duplicate, or the purchaser", async function () {
      const [purchaser, a, b] = await hre.viem.getWalletClients();
      const zero = "0x0000000000000000000000000000000000000000";
      await expect(hre.viem.deployContract("Auction", [[a.account.address, zero], PERIODS], { value: DEPOSIT }))
        .to.be.rejectedWith("Zero address in whitelist");
      await expect(hre.viem.deployContract("Auction", [[a.account.address, b.account.address, a.account.address], PERIODS], { value: DEPOSIT }))
        .to.be.rejectedWith("Duplicate in whitelist");
      await expect(hre.viem.deployContract("Auction", [[a.account.address, purchaser.account.address], PERIODS], { value: DEPOSIT }))
        .to.be.rejectedWith("Purchaser cannot bid");
    });
  });

  // ─── Phase 2 ───────────────────────────────────────────────────────────────

  describe("addBidder", function () {
    it("stores key hashes and the hash of b0, and emits X and R", async function () {
      const { auction, bidders } = await loadFixture(registeredFixture);
      const logs = await auction.getEvents.BidderAdded({}, { fromBlock: 0n });
      const cols = xColumns(logs);
      for (const v of bidders) {
        const i = BigInt(v.index);
        const reg = v.registration;
        const log = logs.find((l) => l.args.index === i)!;
        expect(log.args.X).to.deep.equal(reg.X);
        expect(log.args.R).to.deep.equal(reg.R);
        expect(await auction.read.lastCgHash([i])).to.equal(keccak256(encodeAbiParameters([{ type: "tuple", components: [
          { name: "x_a", type: "bytes32" }, { name: "x_b", type: "bytes32" },
          { name: "y_a", type: "bytes32" }, { name: "y_b", type: "bytes32" }] }], [reg.b0])));
        for (let j = 0; j <= c; j++) {
          const eh = j === 0 ? ZERO_HASH : keccak256(encodeAbiParameters(EPSILON_ABI, [reg.epsilon[j - 1]]));
          expect(eh).to.equal(j === 0 ? ZERO_HASH : epsilonHash(reg.epsilon[j - 1]));
          expect(await auction.read.keyHash([i, BigInt(j)]))
            .to.equal(keccak256(encodeAbiParameters(KEYS_HASH_ABI, [v.keys(j, cols[j]), eh])));
        }
      }
    });

    it("computes Y_ij = Q_ij − S_j equal to the off-chain Y_ij", async function () {
      const { auction, bidders } = await loadFixture(registeredFixture);
      const cols = await columnsOf(auction);
      for (const j of [0, 1, c]) {
        for (const v of bidders) {
          const onChain = viemToPoint(await auction.read.getY([v.keys(j, cols[j]).Q, BigInt(j)]));
          expect(onChain.equals(computeY(cols[j], v.index))).to.be.true;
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
        .to.be.rejectedWith("Must match purchaser deposit");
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

    const ZERO = {
      x_a: `0x${"0".repeat(64)}`, x_b: `0x${"0".repeat(64)}`, y_a: `0x${"0".repeat(64)}`, y_b: `0x${"0".repeat(64)}`,
    } as const;

    it("rejects forged, misplaced or malformed key proofs (π_key, π_0)", async function () {
      const d = await deploy(3);
      const { auction, wallets } = d;
      const first = await bidderFor(d, 5, 0);
      await auction.write.addBidder(regArgs(first.registration), { account: wallets[0].account, value: DEPOSIT });

      const v = await bidderFor(d, 9, 1);
      const own = v.registration;
      const as1 = { account: wallets[1].account, value: DEPOSIT };
      const withKeyProof = (j: number, proof: (typeof own.keyProofs)[number]) =>
        own.keyProofs.map((pr, k) => (k === j ? proof : pr));
      const reject = (reg: RegistrationViem, msg: string) =>
        expect(auction.write.addBidder(regArgs(reg), as1)).to.be.rejectedWith(msg);

      // Copying another bidder's key X_i2: the own proof does not match, and without x a proof
      // can only be forged with a wrong witness.
      const copiedX = first.registration.X[2];
      await reject({ ...own, X: own.X.map((X, j) => (j === 2 ? copiedX : X)) }, "Invalid key proof");
      const forged = proveOr(TAGS.KEY, v.context, 2, 0,
        keyBranches(2, viemToPoint(copiedX), viemToPoint(own.R[2]), viemToPoint(own.b0)), 0,
        [randomScalar(), (v as any).secret.r[2]]);
      await reject({ ...own, X: own.X.map((X, j) => (j === 2 ? copiedX : X)), keyProofs: withKeyProof(2, forged) },
        "Invalid key proof");

      // A proof is bound to its position j: swapping two key proofs fails.
      const swappedKeys = [...own.keyProofs];
      [swappedKeys[1], swappedKeys[2]] = [swappedKeys[2], swappedKeys[1]];
      await reject({ ...own, keyProofs: swappedKeys }, "Invalid key proof");

      // Keys and b_i0 at infinity are rejected before any proof check.
      await reject({ ...own, X: own.X.map((X, j) => (j === 1 ? ZERO : X)) }, "Key is infinity");
      await reject({ ...own, R: own.R.map((R, j) => (j === 1 ? ZERO : R)) }, "Key is infinity");
      await reject({ ...own, b0: ZERO }, "b0 is infinity");

      // A point that is not on the curve is rejected by the precompile.
      const offCurve = { ...own.X[1], y_b: (own.X[1].y_b.slice(0, -1) + (own.X[1].y_b.endsWith("0") ? "1" : "0")) as `0x${string}` };
      await reject({ ...own, X: own.X.map((X, j) => (j === 1 ? offCurve : X)) }, "BLS12_G1MSM failed");

      // Malformed proofs: a response ≥ r, a missing response, an extra branch.
      const pr = own.keyProofs[3];
      await reject({ ...own, keyProofs: withKeyProof(3, { e: pr.e, z: [[pr.z[0][0] + R_ORDER, pr.z[0][1]]] }) },
        "Invalid key proof");
      await reject({ ...own, keyProofs: withKeyProof(3, { e: pr.e, z: [[pr.z[0][0]]] }) }, "Invalid key proof");
      await reject({ ...own, keyProofs: withKeyProof(3, { e: [...pr.e, 0n], z: [...pr.z, pr.z[0]] }) },
        "Invalid key proof");

      // Control: the honest registration is accepted.
      await auction.write.addBidder(regArgs(own), as1);
    });

    it("rejects commitments that are not a bit, not the bidder's own, or misplaced (π_bit)", async function () {
      const d = await deploy(3);
      const { auction, wallets } = d;
      const first = await bidderFor(d, 5, 0);
      await auction.write.addBidder(regArgs(first.registration), { account: wallets[0].account, value: DEPOSIT });

      const v = await bidderFor(d, 9, 1);
      const own = v.registration;
      const as1 = { account: wallets[1].account, value: DEPOSIT };
      const reject = (reg: RegistrationViem) =>
        expect(auction.write.addBidder(regArgs(reg), as1)).to.be.rejectedWith("Invalid bit proof");
      const at = <T>(xs: T[], k: number, x: T) => xs.map((y, i) => (i === k ? x : y));

      // ε commits to 2 (not a bit): E = (αβ + 2)·G. With α known, neither branch can be proved.
      const alpha = randomScalar(), beta = randomScalar();
      const one = commitBit(1, alpha, beta);
      const two = { ...one, E: pointAdd(one.E, G_POINT) };
      for (const real of [0, 1]) {
        const proof = proveOr(TAGS.BIT, v.context, 1, 0, bitBranches(two), real, [alpha]);
        await reject({ ...own, epsilon: at(own.epsilon, 0, epsilonToViem(two)), bitProofs: at(own.bitProofs, 0, proof) });
      }
      // ε commits to −1 (E = (αβ − 1)·G): also not a bit.
      const minusOne = { ...one, E: pointAdd(commitBit(0, alpha, beta).E, scalarMul(G_POINT, R_ORDER - 1n)) };
      for (const real of [0, 1]) {
        const proof = proveOr(TAGS.BIT, v.context, 1, 0, bitBranches(minusOne), real, [alpha]);
        await reject({ ...own, epsilon: at(own.epsilon, 0, epsilonToViem(minusOne)), bitProofs: at(own.bitProofs, 0, proof) });
      }

      // Copying another bidder's commitment: its proof is bound to that bidder, and without α a
      // proof can only be forged with a wrong witness.
      const copied = first.registration.epsilon[0];
      await reject({ ...own, epsilon: at(own.epsilon, 0, copied), bitProofs: at(own.bitProofs, 0, first.registration.bitProofs[0]) });
      const copiedPts = { E: viemToPoint(copied.E), A: viemToPoint(copied.A), B: viemToPoint(copied.B) };
      for (const real of [0, 1]) {
        const proof = proveOr(TAGS.BIT, v.context, 1, 0, bitBranches(copiedPts), real, [randomScalar()]);
        await reject({ ...own, epsilon: at(own.epsilon, 0, copied), bitProofs: at(own.bitProofs, 0, proof) });
      }

      // A proof is bound to its position j: swapping two commitments together with their proofs fails.
      const eps = [...own.epsilon], proofs = [...own.bitProofs];
      [eps[0], eps[1]] = [eps[1], eps[0]];
      [proofs[0], proofs[1]] = [proofs[1], proofs[0]];
      await reject({ ...own, epsilon: eps, bitProofs: proofs });

      // Malformed: a single branch instead of two.
      const pr = own.bitProofs[2];
      await reject({ ...own, bitProofs: at(own.bitProofs, 2, { e: [pr.e[0]], z: [pr.z[0]] }) });

      // Control: the honest registration is accepted.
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
      await expect(d.auction.write.submitCryptogram([1n, G_VIEM, eps, DUMMY_KEYS, DUMMY_OPEN, { e: [], z: [] }],
        { account: d.wallets[0].account }))
        .to.be.rejectedWith("Not in a round");
    });

    it("enforces round order, one submission per round, and bidders only", async function () {
      const ctx = await setup(BIDS); // fresh Bidders: this test advances bidder 0's round state
      const { auction, wallets, purchaser } = ctx;
      const inp = await roundInputs(ctx, 1);
      const args = submissionArgs(ctx, 0, 1, inp);

      await expect(auction.write.submitCryptogram([2n, args[1], args[2], args[3], args[4], args[5]], { account: wallets[0].account }))
        .to.be.rejectedWith("Wrong round");
      await auction.write.submitCryptogram(args, { account: wallets[0].account });
      await expect(auction.write.submitCryptogram(args, { account: wallets[0].account }))
        .to.be.rejectedWith("Already submitted");
      await expect(auction.write.submitCryptogram(args, { account: purchaser.account }))
        .to.be.rejectedWith("Not a registered bidder");
      expect(await auction.read.roundCount()).to.equal(1n);
    });

    it("rejects a wrong cryptogram, a wrong ε, a tampered or replayed proof", async function () {
      const ctx = await setup(BIDS);
      const { auction, wallets } = ctx;
      const inp = await roundInputs(ctx, 1);
      const [j, b, eps, keys, prev, proof] = submissionArgs(ctx, 0, 1, inp);
      const as = (k: number) => ({ account: wallets[k].account });

      // b swapped for another point: the proof no longer matches.
      await expect(auction.write.submitCryptogram([j, G_VIEM, eps, keys, prev, proof], as(0)))
        .to.be.rejectedWith("Invalid round proof");
      // ε of another bit position.
      await expect(auction.write.submitCryptogram([j, b, ctx.bidders[0].registration.epsilon[1], keys, prev, proof], as(0)))
        .to.be.rejectedWith("Commitment mismatch");
      // Tampered response.
      const bad = { e: proof.e, z: proof.z.map((zs, k) => (k === 0 ? [zs[0] + 1n, ...zs.slice(1)] : zs)) };
      await expect(auction.write.submitCryptogram([j, b, eps, keys, prev, bad], as(0)))
        .to.be.rejectedWith("Invalid round proof");
      // Bidder 1 replays bidder 0's submission (with bidder 1's own ε, keys and opening): the proof
      // is bound to bidder 0.
      const v1 = ctx.bidders[1];
      await expect(auction.write.submitCryptogram(
        [j, b, v1.registration.epsilon[0], v1.keys(1, inp.Xj), v1.opening(0, inp.Xp), proof], as(1)))
        .to.be.rejectedWith("Invalid round proof");

      await auction.write.submitCryptogram([j, b, eps, keys, prev, proof], as(0));
    });

    it("rejects keys or an opening that do not match the stored hashes", async function () {
      const ctx = await setup(BIDS);
      const { auction, wallets } = ctx;
      const inp = await roundInputs(ctx, 1);
      const [j, b, eps, keys, prev, proof] = submissionArgs(ctx, 0, 1, inp);
      const as0 = { account: wallets[0].account };
      const v0 = ctx.bidders[0];
      const cols = await columnsOf(auction);

      // Keys of another position or another bidder, a wrong Q (would change Y_ij).
      await expect(auction.write.submitCryptogram([j, b, eps, v0.keys(2, cols[2]), prev, proof], as0))
        .to.be.rejectedWith("Commitment mismatch");
      await expect(auction.write.submitCryptogram([j, b, eps, ctx.bidders[1].keys(1, inp.Xj), prev, proof], as0))
        .to.be.rejectedWith("Commitment mismatch");
      await expect(auction.write.submitCryptogram([j, b, eps, { ...keys, Q: keys.R }, prev, proof], as0))
        .to.be.rejectedWith("Commitment mismatch");
      // Opening at ←j with wrong keys or a wrong ε hash, or with another cryptogram b_i(←j).
      await expect(auction.write.submitCryptogram([j, b, eps, keys, { ...prev, keys: v0.keys(1, inp.Xj) }, proof], as0))
        .to.be.rejectedWith("Commitment mismatch");
      await expect(auction.write.submitCryptogram([j, b, eps, keys, { ...prev, epsilonHash: epsilonHash(eps) }, proof], as0))
        .to.be.rejectedWith("Commitment mismatch");
      await expect(auction.write.submitCryptogram([j, b, eps, keys, { ...prev, b: G_VIEM }, proof], as0))
        .to.be.rejectedWith("Cryptogram mismatch");

      await auction.write.submitCryptogram([j, b, eps, keys, prev, proof], as0);
    });

    it("computes T and the winning price = min(bids)", async function () {
      const { auction, bids } = await loadFixture(finishedFixture);
      const min = Math.min(...bids);
      expect((await auction.read.getT()).map(Number)).to.deep.equal(bitsOf(min));
      expect(await auction.read.winningPrice()).to.equal(BigInt(min));
      expect(await auction.read.currentRound()).to.equal(BigInt(c + 1));
      const jStar = min.toString(2).padStart(c, "0").lastIndexOf("0") + 1;
      expect(await auction.read.lastDeciding()).to.equal(BigInt(jStar));
    });

    it("rejects submissions after the last round", async function () {
      const { auction, wallets, bidders } = await loadFixture(finishedFixture);
      const bidders0Eps = () => bidders[0].registration.epsilon[0];
      await expect(auction.write.submitCryptogram([BigInt(c + 1), G_VIEM, bidders0Eps(), DUMMY_KEYS, DUMMY_OPEN, { e: [], z: [] }],
        { account: wallets[0].account })).to.be.rejectedWith("Not in a round");
    });
  });

  // ─── Dishonest bidders: wrong cryptograms ──────────────────────────────────

  describe("dishonest cryptograms", function () {
    type RoundInputs = Awaited<ReturnType<typeof roundInputs>>;

    /**
     * A dishonest submission of bidder k in round j: cryptogram `b` (any point) with a π_ij built
     * from the bidder's real secrets, claiming branch `real` and previous deciding position `p`.
     * Does not change the Bidder's state.
     */
    function forged(ctx: Ctx, k: number, j: number, inp: RoundInputs, b: ReturnType<typeof viemToPoint>,
      real: number, p = prevDecidingPosition(inp.T, j)) {
      const v = ctx.bidders[k] as any; // test access to the bidder's secrets and history
      const Xp = p === prevDecidingPosition(inp.T, j) ? inp.Xp : inp.Xj.map((_, i) => ctx.bidders[i].registrationPoints.X[p]);
      const eps = v.reg.epsilon[j - 1];
      const branches = roundBranches({
        eps,
        Xj: v.reg.X[j], Rj: v.reg.R[j], Yj: computeY(inp.Xj, k), bj: b,
        Xp: v.reg.X[p], Rp: v.reg.R[p], Yp: computeY(Xp, k), bp: v.b[p],
      });
      const w = real === 2 ? [v.secret.x[j], v.secret.x[p]] : [v.secret.x[j], v.secret.x[p], v.secret.alpha[j - 1]];
      const proof = proveOr(TAGS.ROUND, v.context, j, p, branches, real, w);
      // The keys and the opening at the real ←j are honest, so a rejection comes from the proof.
      const prev = (v as Bidder).opening(prevDecidingPosition(inp.T, j), inp.Xp);
      return [BigInt(j), pointToViem(b), epsilonToViem(eps), (v as Bidder).keys(j, inp.Xj), prev, proof] as const;
    }

    /** Bidder k's honest d_ij and the opposite cryptogram (the one a cheater would submit). */
    function cheatCase(ctx: Ctx, k: number, j: number, inp: RoundInputs) {
      const v = ctx.bidders[k] as any;
      const p = prevDecidingPosition(inp.T, j);
      const dPrev = v.d[p] as number;
      const pBit = v.secret.pBits[j - 1] as number;
      const d = pBit | dPrev;
      const wrong = cryptogram(1 - d, v.secret.x[j], v.reg.R[j], computeY(inp.Xj, k));
      const kind = dPrev === 1 ? "lost: re-enters with x·R"
        : pBit === 0 ? "in race, bit 0: drops out with x·Y"
        : "in race, bit 1: stays in with x·R";
      return { wrong, kind };
    }

    it("rejects the opposite cryptogram in every round, whatever branch the proof claims", async function () {
      // Every bidder tries the wrong cryptogram before its honest submission, in every round.
      // This covers all three ways to cheat: hide a 0 bit, claim a 0 bit, re-enter after losing.
      const ctx = await setup(BIDS);
      const kinds = new Set<string>();
      for (let j = 1; j <= c; j++) {
        const inp = await roundInputs(ctx, j);
        for (let k = 0; k < BIDS.length; k++) {
          const { wrong, kind } = cheatCase(ctx, k, j, inp);
          kinds.add(kind);
          for (const real of [0, 1, 2]) {
            await expect(ctx.auction.write.submitCryptogram(forged(ctx, k, j, inp, wrong, real) as any,
              { account: ctx.wallets[k].account })).to.be.rejectedWith("Invalid round proof");
          }
          await ctx.auction.write.submitCryptogram(submissionArgs(ctx, k, j, inp), { account: ctx.wallets[k].account });
        }
      }
      expect([...kinds].sort()).to.deep.equal([
        "in race, bit 0: drops out with x·Y",
        "in race, bit 1: stays in with x·R",
        "lost: re-enters with x·R",
      ]);
      // The cheating attempts changed nothing: the price is still min(bids).
      expect(await ctx.auction.read.winningPrice()).to.equal(BigInt(Math.min(...BIDS)));
    });

    it("rejects a proof against a wrong previous deciding position", async function () {
      // A loser could try to prove its status from a position where it still held x·R.
      const ctx = await setup(BIDS);
      let j = 1;
      for (; j <= c; j++) {
        const inp = await roundInputs(ctx, j);
        const p = prevDecidingPosition(inp.T, j);
        const loser = ctx.bidders.findIndex((v: any) => v.d[p] === 1);
        if (loser >= 0 && p > 0) {
          // Claim "in race" against ←j' = 0, where every bidder holds the 0-cryptogram b_i0.
          const v = ctx.bidders[loser] as any;
          const b0 = cryptogram(0, v.secret.x[j], v.reg.R[j], computeY(inp.Xj, loser));
          const real = v.secret.pBits[j - 1] === 0 ? 0 : 1;
          await expect(ctx.auction.write.submitCryptogram(forged(ctx, loser, j, inp, b0, real, 0) as any,
            { account: ctx.wallets[loser].account })).to.be.rejectedWith("Invalid round proof");
          return;
        }
        for (let k = 0; k < BIDS.length; k++) {
          await ctx.auction.write.submitCryptogram(submissionArgs(ctx, k, j, inp), { account: ctx.wallets[k].account });
        }
      }
      expect.fail("no round with a loser and a real deciding position");
    });

    it("rejects a cryptogram of the right kind but with another key", async function () {
      const ctx = await setup(BIDS);
      const inp = await roundInputs(ctx, 1);
      const v = ctx.bidders[0] as any;
      const honest = v.secret.pBits[0] | 0;
      // Same kind of cryptogram as the honest one, but with a fresh x instead of x_i1.
      const other = cryptogram(honest, randomScalar(), v.reg.R[1], computeY(inp.Xj, 0));
      for (const real of [0, 1, 2]) {
        await expect(ctx.auction.write.submitCryptogram(forged(ctx, 0, 1, inp, other, real) as any,
          { account: ctx.wallets[0].account })).to.be.rejectedWith("Invalid round proof");
      }
      // Control: the same proof builder with the honest cryptogram and branch is accepted, so the
      // rejections above come from the cheating, not from the test helper.
      const right = cryptogram(honest, v.secret.x[1], v.reg.R[1], computeY(inp.Xj, 0));
      await ctx.auction.write.submitCryptogram(forged(ctx, 0, 1, inp, right, roundBranchIndex(v.secret.pBits[0], 0)) as any,
        { account: ctx.wallets[0].account });
      expect(await ctx.auction.read.roundCount()).to.equal(1n);
    });
  });

  // ─── Phase 4 ───────────────────────────────────────────────────────────────

  describe("declareWinner", function () {
    it("rejects a claim before the rounds finish", async function () {
      const { auction, wallets } = await loadFixture(registeredFixture);
      await expect(auction.write.declareWinner([1n, DUMMY_OPEN], { account: wallets[0].account }))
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
        await expect(auction.write.declareWinner(await claimArgs(auction, bidders[k], ownR), { account: wallets[k].account }))
          .to.be.rejectedWith("Invalid reveal");
      }
      await expect(auction.write.declareWinner(await claimArgs(auction, bidders[w], randomScalar()), { account: wallets[w].account }))
        .to.be.rejectedWith("Invalid reveal");
      // The winner's r with another bidder's opening: the opening is checked against the caller's hashes.
      const [r] = await claimArgs(auction, bidders[w]);
      const [, other] = await claimArgs(auction, bidders[(w + 1) % bidders.length], 0n);
      await expect(auction.write.declareWinner([r, other], { account: wallets[w].account }))
        .to.be.rejectedWith("Commitment mismatch");

      await auction.write.declareWinner(await claimArgs(auction, bidders[w]), { account: wallets[w].account });
      expect(await auction.read.winner()).to.equal(getAddress(wallets[w].account.address));
    });

    it("tie: the first valid claim wins, the second is rejected", async function () {
      const { auction, wallets, bidders } = await loadFixture(tieFixture);
      const jStar = Number(await auction.read.lastDeciding());
      expect(await auction.read.winningPrice()).to.equal(7n);
      expect(bidders.filter((v) => v.isWinner(jStar)).map((v) => v.index)).to.deep.equal([0, 2]);

      await auction.write.declareWinner(await claimArgs(auction, bidders[2]), { account: wallets[2].account });
      await expect(auction.write.declareWinner(await claimArgs(auction, bidders[0]), { account: wallets[0].account }))
        .to.be.rejectedWith("Winner already declared");
      expect(await auction.read.winner()).to.equal(getAddress(wallets[2].account.address));
    });
  });

  // ─── Large auction ─────────────────────────────────────────────────────────

  describe("Large auction (c = 16, n = 50)", function () {
    it("runs all phases and finds min(bids)", async function () {
      const nBidders = 50;
      const bids = Array.from({ length: nBidders }, () => 1 + Math.floor(Math.random() * maxBid(c)));
      const min = Math.min(...bids);
      const expectedWinners = bids.map((p, k) => (p === min ? k : -1)).filter((k) => k >= 0);

      const ctx = await setup(bids);
      expect(await ctx.auction.read.bidderCount()).to.equal(BigInt(nBidders));
      expect(await ctx.auction.read.currentRound()).to.equal(1n);

      await runRounds(ctx);
      expect((await ctx.auction.read.getT()).map(Number)).to.deep.equal(bitsOf(min));
      expect(await ctx.auction.read.winningPrice()).to.equal(BigInt(min));

      const jStar = Number(await ctx.auction.read.lastDeciding());
      const claimants = ctx.bidders.map((v, k) => (v.isWinner(jStar) ? k : -1)).filter((k) => k >= 0);
      expect(claimants).to.deep.equal(expectedWinners);

      const w = expectedWinners[0];
      await ctx.auction.write.declareWinner(await claimArgs(ctx.auction, ctx.bidders[w]), { account: ctx.wallets[w].account });
      expect(await ctx.auction.read.winner()).to.equal(getAddress(ctx.wallets[w].account.address));

      await ctx.auction.write.settle({ account: ctx.purchaser.account, value: BigInt(min) });
      await ctx.auction.write.finalize({ account: ctx.purchaser.account });
      await withdrawAll(ctx, [ctx.purchaser, ...ctx.wallets]);
      expect(await ctx.publicClient.getBalance({ address: ctx.auction.address })).to.equal(0n);
    });
  });

  // ─── Phases 5 & 6 ──────────────────────────────────────────────────────────

  describe("settle and finalize", function () {
    async function declaredFixture() {
      const ctx = await loadFixture(finishedFixture);
      const jStar = Number(await ctx.auction.read.lastDeciding());
      const w = winnerOf(ctx.bids);
      await ctx.auction.write.declareWinner(await claimArgs(ctx.auction, ctx.bidders[w]), { account: ctx.wallets[w].account });
      return { ...ctx, w, price: BigInt(Math.min(...ctx.bids)) };
    }

    it("rejects settle/finalize out of order or by the wrong party", async function () {
      const { auction, wallets, purchaser, w, price } = await loadFixture(declaredFixture);
      await expect(auction.write.finalize({ account: purchaser.account })).to.be.rejectedWith("Not settled");
      await expect(auction.write.settle({ account: wallets[w].account, value: price }))
        .to.be.rejectedWith("Only purchaser can call");
      await expect(auction.write.settle({ account: purchaser.account, value: price - 1n }))
        .to.be.rejectedWith("Must pay winning price");
    });

    it("purchaser pays the winner, losers are refunded, deposits returned (via withdraw)", async function () {
      const ctx = await loadFixture(declaredFixture);
      const { auction, wallets, purchaser, publicClient, w, price } = ctx;
      const owed = (k: Wallet) => auction.read.owed([k.account.address]);
      const losers = wallets.filter((_, k) => k !== w);

      await auction.write.settle({ account: purchaser.account, value: price });
      for (const l of losers) expect(await owed(l)).to.equal(DEPOSIT);
      expect(await owed(wallets[w])).to.equal(0n);
      await expect(auction.write.settle({ account: purchaser.account, value: price }))
        .to.be.rejectedWith("Already settled");

      await expect(auction.write.finalize({ account: wallets[w].account }))
        .to.be.rejectedWith("Only purchaser can call");
      await auction.write.finalize({ account: purchaser.account });
      expect(await owed(wallets[w])).to.equal(DEPOSIT + price);
      expect(await owed(purchaser)).to.equal(DEPOSIT);
      expect(await auction.read.auctionEnded()).to.be.true;

      // withdraw pays exactly the credited amount, once.
      const before = await publicClient.getBalance({ address: losers[0].account.address });
      const hash = await auction.write.withdraw({ account: losers[0].account });
      const receipt = await publicClient.waitForTransactionReceipt({ hash });
      const gas = receipt.gasUsed * receipt.effectiveGasPrice;
      expect(await publicClient.getBalance({ address: losers[0].account.address })).to.equal(before + DEPOSIT - gas);
      await expect(auction.write.withdraw({ account: losers[0].account })).to.be.rejectedWith("Nothing to withdraw");

      await withdrawAll(ctx, [purchaser, ...wallets]);
      expect(await publicClient.getBalance({ address: auction.address })).to.equal(0n);
    });
  });
  // ─── Deadlines and timeouts (E1–E3) ────────────────────────────────────────

  describe("Deadlines and timeouts", function () {
    it("registration: rejects late registration; the timeout refunds everyone", async function () {
      const d = await deploy(3);
      const { auction, wallets, purchaser, publicClient } = d;
      const v = await bidderFor(d, 5, 0);
      await auction.write.addBidder(regArgs(v.registration), { account: wallets[0].account, value: DEPOSIT });
      await expect(auction.write.timeoutRegistration()).to.be.rejectedWith("Deadline not reached");

      await time.increase(PERIOD + 1);
      const late = await bidderFor(d, 7, 1);
      await expect(auction.write.addBidder(regArgs(late.registration), { account: wallets[1].account, value: DEPOSIT }))
        .to.be.rejectedWith("Registration deadline passed");

      await auction.write.timeoutRegistration();
      expect(await auction.read.auctionEnded()).to.be.true;
      expect(await auction.read.owed([wallets[0].account.address])).to.equal(DEPOSIT);
      expect(await auction.read.owed([purchaser.account.address])).to.equal(DEPOSIT);
      await withdrawAll(d, [purchaser, ...wallets]);
      expect(await publicClient.getBalance({ address: auction.address })).to.equal(0n);
    });

    it("registration timeout is impossible once all n bidders joined", async function () {
      const { auction } = await loadFixture(registeredFixture);
      await time.increase(PERIOD + 1);
      await expect(auction.write.timeoutRegistration()).to.be.rejectedWith("Registration complete");
    });

    it("each round gets its own deadline when it opens (deadlines do not add up)", async function () {
      const ctx = await setup(BIDS);
      const { auction, wallets } = ctx;
      expect(await auction.read.roundDeadline()).to.equal(BigInt((await time.latest()) + PERIOD));

      await time.increase(PERIOD - 60); // round 1 closes shortly before its deadline
      const inp = await roundInputs(ctx, 1);
      for (let k = 0; k < BIDS.length; k++) {
        await auction.write.submitCryptogram(submissionArgs(ctx, k, 1, inp), { account: wallets[k].account });
      }
      expect(await auction.read.currentRound()).to.equal(2n);
      expect(await auction.read.roundDeadline()).to.equal(BigInt((await time.latest()) + PERIOD));
    });

    it("round timeout: slashes bidders without a submission, refunds the others", async function () {
      const ctx = await setup(BIDS);
      const { auction, wallets, purchaser, publicClient } = ctx;
      const inp = await roundInputs(ctx, 1);
      const late = submissionArgs(ctx, 3, 1, inp);
      for (let k = 0; k < 3; k++) {
        await auction.write.submitCryptogram(submissionArgs(ctx, k, 1, inp), { account: wallets[k].account });
      }
      await expect(auction.write.timeoutRound()).to.be.rejectedWith("Deadline not reached");

      await time.increase(PERIOD + 1);
      await expect(auction.write.submitCryptogram(late, { account: wallets[3].account }))
        .to.be.rejectedWith("Round deadline passed");
      await auction.write.timeoutRound({ account: purchaser.account }); // anyone can call it

      const share = refundWithShare(1, 3);
      for (let k = 0; k < 3; k++) expect(await auction.read.owed([wallets[k].account.address])).to.equal(share);
      expect(await auction.read.owed([wallets[3].account.address])).to.equal(0n);
      expect(await auction.read.owed([purchaser.account.address])).to.equal(5n * DEPOSIT - 3n * share);
      await expect(auction.write.submitCryptogram(late, { account: wallets[3].account }))
        .to.be.rejectedWith("Auction already ended");

      expect(await withdrawAll(ctx, [purchaser, ...wallets])).to.equal(5n * DEPOSIT);
      expect(await publicClient.getBalance({ address: auction.address })).to.equal(0n);
    });

    it("reveal: declareWinner only until the reveal deadline, π_lose only in the loss window", async function () {
      const ctx = await loadFixture(finishedFixture);
      const { auction, wallets, bidders, bids } = ctx;
      const w = winnerOf(bids);
      const losers = [0, 1, 3];
      const jStar = Number(await auction.read.lastDeciding());

      await expect(auction.write.proveLoss(await loseArgs(ctx, 0), { account: wallets[0].account }))
        .to.be.rejectedWith("Loss window not open");
      await time.increase(PERIOD + 1);
      await expect(auction.write.declareWinner(await claimArgs(auction, bidders[w]), { account: wallets[w].account }))
        .to.be.rejectedWith("Reveal deadline passed");

      // The winner cannot prove a loss: the client refuses, and a proof with its real x_ij* fails.
      const col = (await columnsOf(auction))[jStar];
      expect(() => bidders[w].proveLoss(jStar, col)).to.throw("A winner cannot prove a loss");
      const v = bidders[w] as any;
      const forged = proveOr(TAGS.LOSE, v.context, jStar, 0,
        loseBranches(v.reg.X[jStar], computeY(col, w), v.b[jStar]), 0, [v.secret.x[jStar]]);
      await expect(auction.write.proveLoss([forged, bidders[w].opening(jStar, col)], { account: wallets[w].account }))
        .to.be.rejectedWith("Invalid loss proof");

      // A loss proof is bound to its bidder (here with bidder 1's own opening).
      await expect(auction.write.proveLoss([(await loseArgs(ctx, 0))[0], (await loseArgs(ctx, 1))[1]],
        { account: wallets[1].account }))
        .to.be.rejectedWith("Invalid loss proof");

      for (const k of losers) {
        await auction.write.proveLoss(await loseArgs(ctx, k), { account: wallets[k].account });
        expect(await auction.read.lost([BigInt(k)])).to.be.true;
      }
      await expect(auction.write.proveLoss(await loseArgs(ctx, 0), { account: wallets[0].account }))
        .to.be.rejectedWith("Loss already proved");

      await time.increase(PERIOD);
      await expect(auction.write.proveLoss(await loseArgs(ctx, 0), { account: wallets[0].account }))
        .to.be.rejectedWith("Loss window closed");
    });

    it("reveal timeout: slashes the silent winner and any loser without π_lose", async function () {
      const ctx = await loadFixture(finishedFixture);
      const { auction, wallets, purchaser, publicClient, bids } = ctx;
      const w = winnerOf(bids);       // index 2
      const provers = [0, 1];         // bidder 3 loses but stays silent too

      await time.increase(PERIOD + 1);
      for (const k of provers) {
        await auction.write.proveLoss(await loseArgs(ctx, k), { account: wallets[k].account });
      }
      await expect(auction.write.timeoutReveal()).to.be.rejectedWith("Deadline not reached");

      await time.increase(PERIOD);
      await auction.write.timeoutReveal();
      const share = refundWithShare(2, 2);
      for (const k of provers) expect(await auction.read.owed([wallets[k].account.address])).to.equal(share);
      expect(await auction.read.owed([wallets[w].account.address])).to.equal(0n);
      expect(await auction.read.owed([wallets[3].account.address])).to.equal(0n);
      expect(await auction.read.owed([purchaser.account.address])).to.equal(DEPOSIT);

      expect(await withdrawAll(ctx, [purchaser, ...wallets])).to.equal(5n * DEPOSIT);
      expect(await publicClient.getBalance({ address: auction.address })).to.equal(0n);
    });

    it("no reveal timeout once a winner is declared", async function () {
      const { auction, wallets, bidders, bids } = await loadFixture(finishedFixture);
      const w = winnerOf(bids);
      const jStar = Number(await auction.read.lastDeciding());
      await auction.write.declareWinner(await claimArgs(auction, bidders[w]), { account: wallets[w].account });
      await time.increase(2 * PERIOD + 1);
      await expect(auction.write.timeoutReveal()).to.be.rejectedWith("Winner already declared");
    });

    it("settle timeout: the purchaser who does not pay is slashed", async function () {
      const ctx = await loadFixture(finishedFixture);
      const { auction, wallets, purchaser, publicClient, bidders, bids } = ctx;
      const w = winnerOf(bids);
      const jStar = Number(await auction.read.lastDeciding());
      await auction.write.declareWinner(await claimArgs(auction, bidders[w]), { account: wallets[w].account });
      expect(await auction.read.settleDeadline()).to.equal(BigInt((await time.latest()) + PERIOD));
      await expect(auction.write.timeoutSettle()).to.be.rejectedWith("Deadline not reached");

      await time.increase(PERIOD + 1);
      const price = await auction.read.winningPrice();
      await expect(auction.write.settle({ account: purchaser.account, value: price }))
        .to.be.rejectedWith("Settle deadline passed");
      await auction.write.timeoutSettle();

      // The purchaser's deposit is split among the 4 bidders (the remainder, here 0, goes to the winner).
      const share = refundWithShare(1, 4);
      for (const k of wallets) expect(await auction.read.owed([k.account.address])).to.equal(share);
      expect(await auction.read.owed([purchaser.account.address])).to.equal(0n);
      await expect(auction.write.finalize({ account: purchaser.account })).to.be.rejectedWith("Auction already ended");

      expect(await withdrawAll(ctx, [purchaser, ...wallets])).to.equal(5n * DEPOSIT);
      expect(await publicClient.getBalance({ address: auction.address })).to.equal(0n);
    });
  });
});
