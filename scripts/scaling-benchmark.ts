/**
 * Scaling limits: gas of the transactions whose cost grows with the number of bidders n
 * (deploy, settle and the timeouts), a linear fit gas = a + b·n, and the largest n for which
 * each transaction fits under the per-transaction gas cap of 2^24 (EIP-7825).
 *
 * Worst cases: timeoutRegistration with n − 1 registered, timeoutRound with one silent bidder in
 * round 1, timeoutReveal with every loser having posted π_lose (only the winner is blamed),
 * timeoutSettle after a winner claim.
 *
 * Usage: npx hardhat run scripts/scaling-benchmark.ts
 *        N_LIST=4,16 OUT=eval/scaling.md npx hardhat run scripts/scaling-benchmark.ts
 */
import hre from "hardhat";
import { time } from "@nomicfoundation/hardhat-toolbox-viem/network-helpers";
import { mkdirSync, writeFileSync } from "fs";
import { getAddress, parseEther, Hex } from "viem";
import { Bidder, BIT_LENGTH, viemToPoint, lastDecidingPosition } from "../utils";

const c = BIT_LENGTH;
const DEPOSIT = parseEther("1");
const DAY = 24n * 60n * 60n;
const PERIODS = { registration: DAY, round: DAY, reveal: DAY, lose: DAY, settle: DAY };
const N_LIST = (process.env.N_LIST ?? "4,16,64").split(",").map(Number);
const TX_CAP = 2n ** 24n;

function bidsFor(n: number): number[] {
  let s = 777 + n;
  return Array.from({ length: n }, () => {
    s = (s * 1103515245 + 12345) % 2 ** 31;
    return 1 + (s % (2 ** c - 2));
  });
}

async function setup(n: number, nRegister: number) {
  const publicClient = await hre.viem.getPublicClient();
  const [purchaser, ...rest] = await hre.viem.getWalletClients();
  const wallets = rest.slice(0, n);
  const { contract: auction, deploymentTransaction } = await hre.viem.sendDeploymentTransaction(
    "Auction",
    [wallets.map((w) => getAddress(w.account.address)), PERIODS],
    { value: DEPOSIT },
  );
  const gasOf = async (hash: Hex) => (await publicClient.waitForTransactionReceipt({ hash })).gasUsed;
  const deployGas = await gasOf(deploymentTransaction.hash);
  const chainId = BigInt(await publicClient.getChainId());
  const bidders = bidsFor(n).map((p, k) => {
    const v = new Bidder(p, c);
    v.setContext({ chainId, contract: auction.address, bidder: getAddress(wallets[k].account.address) });
    return v;
  });
  for (let k = 0; k < nRegister; k++) {
    const reg = bidders[k].registration;
    await gasOf(await auction.write.addBidder([reg.epsilon, reg.X, reg.R, reg.b0, reg.keyProofs, reg.bitProofs], {
      account: wallets[k].account, value: DEPOSIT,
    }));
    bidders[k].setIndex(Number(await auction.read.bidderIndex([wallets[k].account.address])));
  }
  return { auction, bidders, wallets, purchaser, gasOf, deployGas };
}

async function runRound(ctx: Awaited<ReturnType<typeof setup>>, j: number, skipLast: boolean) {
  const { auction, bidders, wallets, gasOf } = ctx;
  const Xj = (await auction.read.getXColumn([BigInt(j)])).map(viemToPoint);
  const Xp = (await auction.read.getXColumn([await auction.read.lastDeciding()])).map(viemToPoint);
  const T = (await auction.read.getT()).map(Number);
  const m = skipLast ? bidders.length - 1 : bidders.length;
  for (let k = 0; k < m; k++) {
    const s = bidders[k].round(j, Xj, Xp, T);
    await gasOf(await auction.write.submitCryptogram([BigInt(j), s.b, s.epsilon, s.proof], { account: wallets[k].account }));
  }
}

async function measure(n: number) {
  const pc = await hre.viem.getPublicClient();
  const snap = async () => (await pc.request({ method: "evm_snapshot" as any, params: [] as any })) as Hex;
  const revert = async (id: Hex) => pc.request({ method: "evm_revert" as any, params: [id] as any });

  // timeoutRegistration: n − 1 registered
  const reg = await setup(n, n - 1);
  await time.increase(DAY + 1n);
  const tReg = await reg.gasOf(await reg.auction.write.timeoutRegistration());

  // timeoutRound: everyone registered, the last bidder is silent in round 1
  const stall = await setup(n, n);
  await runRound(stall, 1, true);
  await time.increase(DAY + 1n);
  const tRound = await stall.gasOf(await stall.auction.write.timeoutRound());

  const ctx = await setup(n, n);

  // full rounds
  for (let j = 1; j <= c; j++) await runRound(ctx, j, false);
  const T = (await ctx.auction.read.getT()).map(Number);
  const jStar = lastDecidingPosition(T);
  const w = ctx.bidders.findIndex((v) => v.isWinner(jStar));

  // timeoutReveal: nobody claims, every loser posts π_lose, only the winner is blamed
  const s1 = await snap();
  await time.increase(DAY + 1n);
  const col = (await ctx.auction.read.getXColumn([BigInt(jStar)])).map(viemToPoint);
  for (let k = 0; k < n; k++) {
    if (ctx.bidders[k].isWinner(jStar)) continue;
    await ctx.gasOf(await ctx.auction.write.proveLoss([ctx.bidders[k].proveLoss(jStar, col)], { account: ctx.wallets[k].account }));
  }
  await time.increase(DAY + 1n);
  const tReveal = await ctx.gasOf(await ctx.auction.write.timeoutReveal());
  await revert(s1);

  // declareWinner, then settle or timeoutSettle
  await ctx.gasOf(await ctx.auction.write.declareWinner([ctx.bidders[w].reveal(jStar)], { account: ctx.wallets[w].account }));
  const s2 = await snap();
  const price = await ctx.auction.read.winningPrice();
  const settle = await ctx.gasOf(await ctx.auction.write.settle({ account: ctx.purchaser.account, value: price }));
  await revert(s2);
  await time.increase(DAY + 1n);
  const tSettle = await ctx.gasOf(await ctx.auction.write.timeoutSettle());

  return { n, deploy: ctx.deployGas, settle, tReg, tRound, tReveal, tSettle };
}

const fmt = (x: bigint | number) => x.toLocaleString("en-US");

async function main() {
  const rows = [];
  for (const n of N_LIST) {
    const t0 = Date.now();
    rows.push(await measure(n));
    console.log(`n = ${n} done (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
  }
  const keys = [
    ["deploy", "deploy (constructor stores the whitelist)"],
    ["settle", "settle"],
    ["tReg", "timeoutRegistration (n − 1 registered)"],
    ["tRound", "timeoutRound (one silent bidder)"],
    ["tReveal", "timeoutReveal (only the winner blamed)"],
    ["tSettle", "timeoutSettle"],
  ] as const;

  const lines: string[] = [];
  lines.push("# Scaling limits in the number of bidders n", "");
  lines.push(`Generated by \`scripts/scaling-benchmark.ts\` on ${new Date().toISOString().slice(0, 10)}. Hardhat, prague, c = ${c}.`);
  lines.push(`Per-transaction gas cap 2^24 = ${fmt(TX_CAP)} (EIP-7825). Fit gas = a + b·n through the smallest and largest n; n_max = floor((cap − a) / b).`, "");
  lines.push(`| transaction | ${rows.map((r) => `n = ${r.n}`).join(" | ")} | a | b (gas per bidder) | n_max |`);
  lines.push(`|---|${rows.map(() => "---").join("|")}|---|---|---|`);
  const lo = rows[0], hi = rows[rows.length - 1];
  let overall = Infinity;
  for (const [k, label] of keys) {
    const b = Number(hi[k] - lo[k]) / (hi.n - lo.n);
    const a = Number(lo[k]) - b * lo.n;
    const nMax = Math.floor((Number(TX_CAP) - a) / b);
    overall = Math.min(overall, nMax);
    lines.push(`| ${label} | ${rows.map((r) => fmt(r[k])).join(" | ")} | ${fmt(Math.round(a))} | ${fmt(Math.round(b))} | ${fmt(nMax)} |`);
  }
  lines.push("", `Smallest n_max over all transactions: ${fmt(overall)}.`);
  lines.push("- addBidder, submitCryptogram, declareWinner, proveLoss, finalize and withdraw do not depend on n (gas/nizk.md).");
  mkdirSync("eval", { recursive: true });
  writeFileSync(process.env.OUT ?? "eval/scaling.md", lines.join("\n") + "\n");
  console.log("\n" + lines.join("\n"));
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
