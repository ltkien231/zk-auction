/**
 * Gas report: Step 5 baseline without NIZK is gas/baseline.md; this script now writes gas/nizk.md.
 *
 * Runs a full auction (deploy → register → c rounds → declare → settle → finalize → withdraw) for several
 * numbers of bidders n, records gasUsed from every receipt, and writes the report (OUT, default gas/nizk.md).
 *
 * Usage: npx hardhat run scripts/gas-benchmark.ts
 *        N_LIST=2,4,8 npx hardhat run scripts/gas-benchmark.ts
 */
import hre from "hardhat";
import { mkdirSync, writeFileSync } from "fs";
import { getAddress, parseEther, Hex } from "viem";
import { Bidder, BIT_LENGTH, lastDecidingPosition, xColumns } from "../utils";

const c = BIT_LENGTH;
const DEPOSIT = parseEther("1");
/** Phase lengths: long enough that no deadline passes during a benchmark run. */
const DAY = 24n * 60n * 60n;
const PERIODS = { registration: DAY, round: DAY, reveal: DAY, lose: DAY, settle: DAY };
const N_LIST = (process.env.N_LIST ?? "2,4,8,16,32,64,100").split(",").map(Number);

type Stats = { min: bigint; max: bigint; avg: bigint; count: number; total: bigint };

function stats(xs: bigint[]): Stats {
  const total = xs.reduce((a, b) => a + b, 0n);
  return {
    min: xs.reduce((a, b) => (b < a ? b : a)),
    max: xs.reduce((a, b) => (b > a ? b : a)),
    avg: total / BigInt(xs.length),
    count: xs.length,
    total,
  };
}

/** Deterministic bids in [1, 2^c − 2] (LCG), so runs are comparable. */
function bidsFor(n: number): number[] {
  let s = 12345 + n;
  return Array.from({ length: n }, () => {
    s = (s * 1103515245 + 12345) % 2 ** 31;
    return 1 + (s % (2 ** c - 2));
  });
}

async function runOnce(n: number) {
  const publicClient = await hre.viem.getPublicClient();
  const [purchaser, ...rest] = await hre.viem.getWalletClients();
  if (rest.length < n) throw new Error(`Need ${n + 1} accounts, have ${rest.length + 1}`);
  const wallets = rest.slice(0, n);

  const gasOf = async (hash: Hex) => (await publicClient.waitForTransactionReceipt({ hash })).gasUsed;
  const inputBytes = async (hash: Hex) => ((await publicClient.getTransaction({ hash })).input.length - 2) / 2;

  // Phase 1
  const { contract: auction, deploymentTransaction } = await hre.viem.sendDeploymentTransaction(
    "Auction",
    [wallets.map((w) => getAddress(w.account.address)), PERIODS],
    { value: DEPOSIT },
  );
  const deployGas = await gasOf(deploymentTransaction.hash);

  // Phase 2
  const chainId = BigInt(await publicClient.getChainId());
  const bidders = bidsFor(n).map((p, k) => {
    const v = new Bidder(p, c);
    v.setContext({ chainId, contract: auction.address, bidder: getAddress(wallets[k].account.address) });
    return v;
  });
  const addGas: bigint[] = [];
  let addCalldata = 0;
  let submitCalldata = 0;
  for (let k = 0; k < n; k++) {
    const reg = bidders[k].registration;
    const hash = await auction.write.addBidder([reg.epsilon, reg.X, reg.R, reg.b0, reg.keyProofs, reg.bitProofs], {
      account: wallets[k].account,
      value: DEPOSIT,
    });
    addGas.push(await gasOf(hash));
    if (k === 0) addCalldata = await inputBytes(hash);
    bidders[k].setIndex(Number(await auction.read.bidderIndex([wallets[k].account.address])));
  }

  // X columns from the BidderAdded events (the contract stores only hashes of the keys).
  const cols = xColumns(await auction.getEvents.BidderAdded({}, { fromBlock: 0n }));

  // Phase 3
  const submitFirst: bigint[] = [];   // first submission of a round: writes roundSum from zero
  const submitMiddle: bigint[] = [];  // neither first nor last (exists only for n ≥ 3)
  const submitClosing: bigint[] = []; // last submission: computes T_j and clears roundSum (refund)
  for (let j = 1; j <= c; j++) {
    const Xj = cols[j];
    const Xp = cols[Number(await auction.read.lastDeciding())];
    const T = (await auction.read.getT()).map(Number);
    for (let k = 0; k < n; k++) {
      const s = bidders[k].round(j, Xj, Xp, T);
      const hash = await auction.write.submitCryptogram([BigInt(j), s.b, s.epsilon, s.keys, s.prev, s.proof], {
        account: wallets[k].account,
      });
      if (j === 1 && k === 0) submitCalldata = await inputBytes(hash);
      (k === n - 1 ? submitClosing : k === 0 ? submitFirst : submitMiddle).push(await gasOf(hash));
    }
  }

  // Phase 4
  const T = (await auction.read.getT()).map(Number);
  const jStar = lastDecidingPosition(T);
  const w = bidders.findIndex((v) => v.isWinner(jStar));
  const declareGas = await gasOf(
    await auction.write.declareWinner([bidders[w].reveal(jStar), bidders[w].opening(jStar, cols[jStar])], {
      account: wallets[w].account,
    }),
  );

  // Phases 5–6
  const price = await auction.read.winningPrice();
  const settleGas = await gasOf(await auction.write.settle({ account: purchaser.account, value: price }));
  const finalizeGas = await gasOf(await auction.write.finalize({ account: purchaser.account }));
  // Every party collects its payout (losers: deposit; winner: deposit + price; purchaser: deposit).
  const withdrawGas: bigint[] = [];
  for (const acct of [purchaser, ...wallets]) {
    withdrawGas.push(await gasOf(await auction.write.withdraw({ account: acct.account })));
  }
  const withdraw = stats(withdrawGas);

  const add = stats(addGas);
  const first = stats(submitFirst);
  const middle = submitMiddle.length ? stats(submitMiddle) : undefined;
  const closing = stats(submitClosing);
  const allSubmits = stats([...submitFirst, ...submitMiddle, ...submitClosing]);
  const total = deployGas + add.total + allSubmits.total + declareGas + settleGas + finalizeGas + withdraw.total;

  return {
    n, deployGas, add, addCalldata, submitCalldata, first, middle, closing, allSubmits, declareGas, settleGas, finalizeGas,
    withdraw, total,
    perBidderRounds: allSubmits.total / BigInt(n),
  };
}

const fmt = (x: bigint | number) => x.toLocaleString("en-US");

async function main() {
  const rows = [];
  for (const n of N_LIST) {
    const t0 = Date.now();
    const r = await runOnce(n);
    rows.push(r);
    console.log(`n = ${n}: total ${fmt(r.total)} gas (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
  }

  const lines: string[] = [];
  lines.push("# Gas Report (with NIZK verification)", "");
  lines.push(`Generated by \`scripts/gas-benchmark.ts\` on ${new Date().toISOString().slice(0, 10)}.`);
  lines.push(`Hardhat network, hardfork prague (EIP-2537), solc 0.8.28 with optimizer (200 runs), c = ${c}.`);
  lines.push("Bids are deterministic per n; gas does not depend on the bid values beyond a few hundred gas.", "");

  lines.push("## Per call", "");
  lines.push("| n | deploy | addBidder (avg) | submit: first in round | submit: middle | submit: closes round | submit: avg | declareWinner | settle | finalize | withdraw (avg) |");
  lines.push("|---|---|---|---|---|---|---|---|---|---|---|");
  for (const r of rows) {
    lines.push(`| ${r.n} | ${fmt(r.deployGas)} | ${fmt(r.add.avg)} | ${fmt(r.first.avg)} | ${r.middle ? fmt(r.middle.avg) : "–"} | ${fmt(r.closing.avg)} | ${fmt(r.allSubmits.avg)} | ${fmt(r.declareGas)} | ${fmt(r.settleGas)} | ${fmt(r.finalizeGas)} | ${fmt(r.withdraw.avg)} |`);
  }

  lines.push("", "## Totals", "");
  lines.push("| n | per bidder: addBidder + c rounds | whole auction | whole auction / n |");
  lines.push("|---|---|---|---|");
  for (const r of rows) {
    lines.push(`| ${r.n} | ${fmt(r.add.avg + r.perBidderRounds)} | ${fmt(r.total)} | ${fmt(r.total / BigInt(r.n))} |`);
  }

  lines.push("", "## Notes", "");
  lines.push("- Storage holds hashes, not points: keyHash[i][j] = keccak(X_ij, R_ij, Q_ij, keccak(ε_ij)) for j ∈ [0, c], and two cryptogram hashes per bidder (latest, and at the latest deciding position). Each call passes the points it needs in calldata (keys at j, opening at ←j or j*); X and R are emitted in BidderAdded, b_ij in CryptogramSubmitted.");
  lines.push(`- Calldata: addBidder ${fmt(rows[0].addCalldata)} bytes (ε, X, R, b_i0, π_key ×(c+1), π_bit ×c); submitCryptogram ${fmt(rows[0].submitCalldata)} bytes (b_ij, ε_ij, keys at j, opening at ←j, π_ij).`);
  lines.push("- addBidder verifies c + 1 key proofs (2 equations each, 3 at j = 0) and c bit proofs (4 equations); submitCryptogram verifies one 1-out-of-3 round proof (16 equations). Each equation is one 2-term G1MSM.");
  lines.push("- submitCryptogram costs depend on the position within a round, not on the bid: the first submitter writes roundSum into empty storage (4 slots, zero → non-zero); the closing submitter computes T_j and deletes roundSum, whose storage refund makes it cheaper than a middle submission even though it does more work (and in round c it also computes the winning price).");
  lines.push("- Reverse auction (lowest bid wins): the purchaser pays the winning price in settle; finalize releases it to the winner.");
  lines.push("- settle credits n − 1 losing deposits in one transaction (one storage write each), so it grows linearly with n. Payouts are collected with withdraw (n + 1 calls, included in the whole-auction total).");
  lines.push("- Deadlines (registration, round, reveal, π_lose window, settle) are set but never reached here; timeouts, proveLoss and slashing are not part of the happy path.");
  const minOf = (xs: bigint[]) => xs.reduce((a, b) => (b < a ? b : a));
  const maxOf = (xs: bigint[]) => xs.reduce((a, b) => (b > a ? b : a));
  lines.push(`- Range over all runs: addBidder ${fmt(minOf(rows.map((r) => r.add.min)))}–${fmt(maxOf(rows.map((r) => r.add.max)))}, ` +
    `submitCryptogram ${fmt(minOf(rows.map((r) => r.allSubmits.min)))}–${fmt(maxOf(rows.map((r) => r.allSubmits.max)))}.`);
  lines.push("- The no-NIZK baseline (solc without optimizer) is in gas/baseline.md; the version that stores the points (branch feature/seal) is in gas/nizk-storage.md.");
  lines.push("- deploy grows with n because the constructor stores the whitelist (one storage slot per address).");

  mkdirSync("gas", { recursive: true });
  writeFileSync(process.env.OUT ?? "gas/nizk.md", lines.join("\n") + "\n");
  console.log("\n" + lines.join("\n"));
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
