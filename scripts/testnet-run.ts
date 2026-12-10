/**
 * Runs a real auction on a public network (Base Sepolia) and records gas, fees and timing of every transaction.
 *
 * Accounts come from MNEMONIC in .env (hardhat.config.ts): account 0 is the purchaser, accounts 1..n are bidders.
 * The purchaser tops up every bidder to TOPUP ETH before the run (only the difference is sent).
 *
 * Scenarios:
 *   happy         deploy → n registrations → c rounds → declareWinner → settle → finalize → n + 1 withdrawals
 *   stall-round   the last bidder stays silent in round 1 → timeoutRound → withdrawals
 *   silent-winner the winner never claims → losers post π_lose → timeoutReveal → withdrawals
 *   sweep         send the remaining ETH of accounts 1..n back to the purchaser
 *
 * Usage: N=4 SCENARIO=happy npx hardhat run --network baseSepolia scripts/testnet-run.ts
 * Output: eval/testnet/<variant>-<scenario>-n<N>.json and .md
 */
import hre from "hardhat";
import { mkdirSync, writeFileSync, existsSync, readFileSync } from "fs";
import { getAddress, parseEther, formatEther, Hex, parseAbi, serializeTransaction } from "viem";
import { Bidder, BIT_LENGTH, viemToPoint, lastDecidingPosition } from "../utils";

const VARIANT = "points"; // the hash-storage version (branch feature/gas-calldata) sets "hashes"
const c = BIT_LENGTH;
const N = Number(process.env.N ?? 4);
const SCENARIO = process.env.SCENARIO ?? "happy";
const DEPOSIT = parseEther(process.env.DEPOSIT ?? "0.00001");
const TOPUP = parseEther(process.env.TOPUP ?? "0.0004");
const CONCURRENCY = Number(process.env.CONCURRENCY ?? 5);
const GAS_ADD = 12_000_000n;
const GAS_SUBMIT = 1_500_000n;
const silent = SCENARIO === "silent-winner";
const PERIODS = {
  registration: BigInt(process.env.P_REG ?? 1800),
  round: BigInt(process.env.P_ROUND ?? 600),
  reveal: BigInt(process.env.P_REVEAL ?? (silent ? 60 : 600)),
  lose: BigInt(process.env.P_LOSE ?? (silent ? 180 : 600)),
  settle: BigInt(process.env.P_SETTLE ?? 600),
};
const ORACLE = "0x420000000000000000000000000000000000000F";
const EXPLORER = "https://sepolia.basescan.org";

type Rec = {
  label: string; party: string; hash: Hex; block: number; gasUsed: bigint; gasPrice: bigint; l1Fee: bigint;
  bytes: number; sentAt: number; minedAt: number;
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const now = () => Date.now();

/** Retry an RPC action on rate limits and transient network errors. */
async function retry<T>(f: () => Promise<T>, what: string): Promise<T> {
  for (let k = 0; ; k++) {
    try {
      return await f();
    } catch (e: any) {
      const m = String(e?.details ?? e?.shortMessage ?? e?.message ?? e);
      const transient = /429|rate|timeout|ECONNRESET|fetch failed|socket|503|502|Too Many/i.test(m);
      if (!transient || k >= 6) throw new Error(`${what}: ${m.split("\n")[0]}`);
      await sleep(1000 * 2 ** k);
    }
  }
}

/** Same deterministic bids as scripts/gas-benchmark.ts, so the gas is comparable with the local run. */
function bidsFor(n: number): number[] {
  let s = 12345 + n;
  return Array.from({ length: n }, () => {
    s = (s * 1103515245 + 12345) % 2 ** 31;
    return 1 + (s % (2 ** c - 2));
  });
}

async function pool<T, R>(items: T[], limit: number, f: (x: T, i: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await f(items[i], i);
      }
    }),
  );
  return out;
}

async function main() {
  const pc = await hre.viem.getPublicClient();
  const wallets = await hre.viem.getWalletClients();
  if (wallets.length < N + 1) throw new Error(`need ${N + 1} accounts, have ${wallets.length}`);
  const [purchaser, ...rest] = wallets;
  const bw = rest.slice(0, N);
  const chainId = await pc.getChainId();
  const recs: Rec[] = [];
  const t0 = now();

  async function receipt(hash: Hex) {
    for (let k = 0; k < 240; k++) {
      const r: any = await retry(() => pc.request({ method: "eth_getTransactionReceipt", params: [hash] } as any), "receipt");
      if (r) return r;
      await sleep(500);
    }
    throw new Error(`no receipt for ${hash}`);
  }

  /** Send through `send`, wait for the receipt, record gas, L2 price and L1 data fee. */
  async function track(label: string, party: string, send: () => Promise<Hex>): Promise<Rec> {
    const sentAt = now();
    const hash = await retry(send, label);
    const r = await receipt(hash);
    if (r.status !== "0x1") throw new Error(`${label} by ${party} reverted: ${EXPLORER}/tx/${hash}`);
    const tx: any = await retry(() => pc.request({ method: "eth_getTransactionByHash", params: [hash] } as any), "tx");
    const rec: Rec = {
      label, party, hash, block: Number(r.blockNumber), gasUsed: BigInt(r.gasUsed), gasPrice: BigInt(r.effectiveGasPrice),
      l1Fee: BigInt(r.l1Fee ?? 0), bytes: (tx.input.length - 2) / 2, sentAt, minedAt: now(),
    };
    recs.push(rec);
    return rec;
  }

  async function timestamp() {
    return (await retry(() => pc.getBlock(), "block")).timestamp;
  }
  async function waitPast(deadline: bigint, what: string) {
    console.log(`waiting for the ${what} deadline (${Number(deadline - (await timestamp()))} s)`);
    while ((await timestamp()) <= deadline) await sleep(3000);
  }

  // ---------- sweep: return the bidders' ETH to the purchaser
  if (SCENARIO === "sweep") {
    const oracle = parseAbi(["function getL1Fee(bytes) view returns (uint256)"]);
    await pool(bw, CONCURRENCY, async (w, k) => {
      const from = w.account.address;
      const bal = await retry(() => pc.getBalance({ address: from }), "balance");
      const block = await retry(() => pc.getBlock(), "block");
      const prio = 1_000_000n;
      const maxFee = (block.baseFeePerGas! * 3n) / 2n + prio;
      const nonce = await retry(() => pc.getTransactionCount({ address: from }), "nonce");
      const draft = serializeTransaction({ chainId, type: "eip1559", nonce, gas: 21_000n, maxFeePerGas: maxFee,
        maxPriorityFeePerGas: prio, to: purchaser.account.address, value: bal });
      const l1 = (await retry(() => pc.readContract({ address: ORACLE, abi: oracle, functionName: "getL1Fee", args: [draft] }), "l1")) as bigint;
      const value = bal - 21_000n * maxFee - 2n * l1;
      if (value <= 0n) return;
      await track("sweep", `bidder${k + 1}`, () =>
        w.sendTransaction({ to: purchaser.account.address, value, gas: 21_000n, maxFeePerGas: maxFee, maxPriorityFeePerGas: prio, nonce }));
    });
    console.log(`swept ${recs.length} accounts; purchaser has ${formatEther(await pc.getBalance({ address: purchaser.account.address }))} ETH`);
    return;
  }

  // ---------- top up the bidders
  let nonce = await retry(() => pc.getTransactionCount({ address: purchaser.account.address, blockTag: "pending" }), "nonce");
  const needs = await pool(bw, CONCURRENCY, async (w) => {
    const bal = await retry(() => pc.getBalance({ address: w.account.address }), "balance");
    return bal < TOPUP ? TOPUP - bal : 0n;
  });
  const fundings: Promise<Rec>[] = [];
  for (let k = 0; k < N; k++) {
    if (needs[k] === 0n) continue;
    const myNonce = nonce++;
    fundings.push(track("fund", "purchaser", () => purchaser.sendTransaction({ to: bw[k].account.address, value: needs[k], nonce: myNonce })));
    await sleep(150);
  }
  await Promise.all(fundings);
  console.log(`funded ${fundings.length} bidders (${((now() - t0) / 1000).toFixed(0)} s)`);

  // ---------- Phase 1: deploy
  const tDeploy = now();
  let auction: any;
  await track("deploy", "purchaser", async () => {
    const d = await hre.viem.sendDeploymentTransaction("Auction", [bw.map((w) => getAddress(w.account.address)), PERIODS], { value: DEPOSIT });
    auction = d.contract;
    return d.deploymentTransaction.hash;
  });
  const deployBlock = recs[recs.length - 1].block;
  console.log(`deployed ${auction.address} in block ${deployBlock}`);

  // ---------- Phase 2: registration
  const bidders = bidsFor(N).map((p, k) => {
    const v = new Bidder(p, c);
    v.setContext({ chainId: BigInt(chainId), contract: auction.address, bidder: getAddress(bw[k].account.address) });
    return v;
  });
  const tReg = now();
  await pool(bidders, CONCURRENCY, async (v, k) => {
    const reg = v.registration;
    await track("addBidder", `bidder${k + 1}`, () =>
      auction.write.addBidder([reg.epsilon, reg.X, reg.R, reg.b0, reg.keyProofs, reg.bitProofs], { account: bw[k].account, value: DEPOSIT, gas: GAS_ADD }));
  });
  await pool(bidders, CONCURRENCY, async (v, k) =>
    v.setIndex(Number(await retry(() => auction.read.bidderIndex([bw[k].account.address]), "index"))));
  const regTime = (now() - tReg) / 1000;
  console.log(`registered ${N} bidders (${regTime.toFixed(0)} s)`);

  // ---------- Phase 3: rounds
  const rounds: { j: number; seconds: number; firstBlock: number; lastBlock: number }[] = [];
  const lastRound = SCENARIO === "stall-round" ? 1 : c;
  for (let j = 1; j <= lastRound; j++) {
    // VARIANT-SPECIFIC: read the X columns
    const Xj = (await retry(() => auction.read.getXColumn([BigInt(j)]), "col")).map(viemToPoint);
    const Xp = (await retry(async () => auction.read.getXColumn([await auction.read.lastDeciding()]), "col")).map(viemToPoint);
    const T = (await retry(() => auction.read.getT(), "T")).map(Number);
    const active = SCENARIO === "stall-round" ? bidders.slice(0, N - 1) : bidders;
    const tr = now();
    const rs = await pool(active, CONCURRENCY, async (v, k) => {
      const s = v.round(j, Xj, Xp, T);
      // VARIANT-SPECIFIC: submitCryptogram arguments
      return track("submitCryptogram", `bidder${k + 1}`, () =>
        auction.write.submitCryptogram([BigInt(j), s.b, s.epsilon, s.proof], { account: bw[k].account, gas: GAS_SUBMIT }));
    });
    const blocks = rs.map((r) => r.block);
    rounds.push({ j, seconds: (now() - tr) / 1000, firstBlock: Math.min(...blocks), lastBlock: Math.max(...blocks) });
    console.log(`round ${j}: ${rounds[rounds.length - 1].seconds.toFixed(1)} s, blocks ${Math.min(...blocks)}-${Math.max(...blocks)}`);
  }

  // ---------- Phases 4-6
  let price = 0n;
  let winnerIdx = -1;
  if (SCENARIO === "stall-round") {
    await waitPast(await auction.read.roundDeadline(), "round");
    await track("timeoutRound", "purchaser", () => auction.write.timeoutRound());
  } else {
    const T = (await retry(() => auction.read.getT(), "T")).map(Number);
    const jStar = lastDecidingPosition(T);
    winnerIdx = bidders.findIndex((v) => v.isWinner(jStar));
    price = await auction.read.winningPrice();
    if (SCENARIO === "happy") {
      // VARIANT-SPECIFIC: declareWinner arguments
      await track("declareWinner", `bidder${winnerIdx + 1}`, () =>
        auction.write.declareWinner([bidders[winnerIdx].reveal(jStar)], { account: bw[winnerIdx].account }));
      await track("settle", "purchaser", () => auction.write.settle({ value: price }));
      await track("finalize", "purchaser", () => auction.write.finalize());
    } else {
      await waitPast(await auction.read.revealDeadline(), "reveal");
      // VARIANT-SPECIFIC: X column at j*
      const col = (await retry(() => auction.read.getXColumn([BigInt(jStar)]), "col")).map(viemToPoint);
      await pool(bidders, CONCURRENCY, async (v, k) => {
        if (v.isWinner(jStar)) return;
        await track("proveLoss", `bidder${k + 1}`, () => auction.write.proveLoss([v.proveLoss(jStar, col)], { account: bw[k].account }));
      });
      await waitPast(await auction.read.loseDeadline(), "loss");
      await track("timeoutReveal", "purchaser", () => auction.write.timeoutReveal());
    }
  }
  await pool([purchaser, ...bw], CONCURRENCY, async (w, k) => {
    const owed: bigint = await auction.read.owed([w.account.address]);
    if (owed > 0n) await track("withdraw", k === 0 ? "purchaser" : `bidder${k}`, () => auction.write.withdraw({ account: w.account }));
  });
  const balanceLeft: bigint = await pc.getBalance({ address: auction.address });
  const totalTime = (now() - tDeploy) / 1000;

  // ---------- report
  const local = localGas(N);
  const fee = (r: Rec) => r.gasUsed * r.gasPrice + r.l1Fee;
  const sum = (xs: bigint[]) => xs.reduce((a, b) => a + b, 0n);
  const run = recs.filter((r) => r.label !== "fund");
  const byLabel = new Map<string, Rec[]>();
  for (const r of run) byLabel.set(r.label, [...(byLabel.get(r.label) ?? []), r]);
  const parties = [...new Set(run.map((r) => r.party))];
  const partyCost = (p: string) => run.filter((r) => r.party === p);
  const bidderParties = parties.filter((p) => p.startsWith("bidder"));
  const eth = (x: bigint) => Number(formatEther(x)).toExponential(3);
  const fmt = (x: bigint | number) => x.toLocaleString("en-US");

  const L: string[] = [];
  L.push(`# Testnet run: ${VARIANT} version, scenario ${SCENARIO}, n = ${N}`, "");
  L.push(`Base Sepolia (chain id ${chainId}), ${new Date().toISOString()}, by \`scripts/testnet-run.ts\`. c = ${c}, deposit ${formatEther(DEPOSIT)} ETH.`);
  L.push(`Contract: [${auction.address}](${EXPLORER}/address/${auction.address}), deployed in block ${deployBlock}.`);
  L.push(`Periods (s): registration ${PERIODS.registration}, round ${PERIODS.round}, reveal ${PERIODS.reveal}, lose ${PERIODS.lose}, settle ${PERIODS.settle}.`);
  if (winnerIdx >= 0) L.push(`Bids: ${bidsFor(N).join(", ")}. Winning price ${price}, winner bidder${winnerIdx + 1}.`);
  L.push(`Contract balance at the end: ${formatEther(balanceLeft)} ETH.`, "");
  L.push("## Gas and fees per function", "");
  L.push("| function | calls | gas (avg) | gas (min-max) | local gas (avg) | calldata bytes | L2 price (gwei, avg) | L1 data fee (ETH, avg) | total fee (ETH) |");
  L.push("|---|---|---|---|---|---|---|---|---|");
  for (const [label, rs] of byLabel) {
    const g = rs.map((r) => r.gasUsed);
    const avg = sum(g) / BigInt(g.length);
    const mn = g.reduce((a, b) => (b < a ? b : a)), mx = g.reduce((a, b) => (b > a ? b : a));
    const loc = local[label] ? fmt(local[label]) : "";
    const price = Number(sum(rs.map((r) => r.gasPrice)) / BigInt(rs.length)) / 1e9;
    L.push(`| ${label} | ${rs.length} | ${fmt(avg)} | ${fmt(mn)}-${fmt(mx)} | ${loc} | ${fmt(Math.round(rs.reduce((a, r) => a + r.bytes, 0) / rs.length))} | ${price.toFixed(6)} | ${eth(sum(rs.map((r) => r.l1Fee)) / BigInt(rs.length))} | ${eth(sum(rs.map(fee)))} |`);
  }
  L.push("", "## Cost per party", "");
  L.push("| party | transactions | gas | L1 data fee (ETH) | total fee (ETH) |", "|---|---|---|---|---|");
  const bGas = bidderParties.map((p) => sum(partyCost(p).map((r) => r.gasUsed)));
  const bFee = bidderParties.map((p) => sum(partyCost(p).map(fee)));
  const bL1 = bidderParties.map((p) => sum(partyCost(p).map((r) => r.l1Fee)));
  const nb = BigInt(bidderParties.length || 1);
  L.push(`| bidder (average) | ${(bidderParties.reduce((a, p) => a + partyCost(p).length, 0) / bidderParties.length).toFixed(1)} | ${fmt(sum(bGas) / nb)} | ${eth(sum(bL1) / nb)} | ${eth(sum(bFee) / nb)} |`);
  const pr = partyCost("purchaser");
  L.push(`| purchaser | ${pr.length} | ${fmt(sum(pr.map((r) => r.gasUsed)))} | ${eth(sum(pr.map((r) => r.l1Fee)))} | ${eth(sum(pr.map(fee)))} |`);
  L.push(`| whole auction | ${run.length} | ${fmt(sum(run.map((r) => r.gasUsed)))} | ${eth(sum(run.map((r) => r.l1Fee)))} | ${eth(sum(run.map(fee)))} |`);
  L.push("", "## Timing", "");
  L.push(`- Registration of ${N} bidders: ${regTime.toFixed(1)} s (concurrency ${CONCURRENCY}).`);
  if (rounds.length) {
    const secs = rounds.map((r) => r.seconds);
    const spans = rounds.map((r) => r.lastBlock - r.firstBlock + 1);
    L.push(`- Rounds: ${rounds.length}, wall time per round avg ${(secs.reduce((a, b) => a + b, 0) / secs.length).toFixed(1)} s (min ${Math.min(...secs).toFixed(1)}, max ${Math.max(...secs).toFixed(1)}); blocks spanned per round avg ${(spans.reduce((a, b) => a + b, 0) / spans.length).toFixed(1)}.`);
  }
  const lat = run.map((r) => (r.minedAt - r.sentAt) / 1000).sort((a, b) => a - b);
  L.push(`- Time from sending to receipt, per transaction: median ${lat[Math.floor(lat.length / 2)].toFixed(1)} s, max ${lat[lat.length - 1].toFixed(1)} s.`);
  L.push(`- From deployment to the last withdrawal: ${totalTime.toFixed(0)} s (includes waiting for deadlines in the timeout scenarios).`);
  L.push("", "Local gas: gas/nizk.md for the same n and the same bids (Hardhat). Gas on Base differs only by calldata zero bytes in random proof values.");

  mkdirSync("eval/testnet", { recursive: true });
  const base = `eval/testnet/${VARIANT}-${SCENARIO}-n${N}`;
  writeFileSync(`${base}.md`, L.join("\n") + "\n");
  writeFileSync(`${base}.json`, JSON.stringify({ variant: VARIANT, scenario: SCENARIO, n: N, chainId, contract: auction.address, deployBlock,
    periods: PERIODS, rounds, regTime, totalTime, txs: recs }, (_, v) => (typeof v === "bigint" ? v.toString() : v), 2));
  console.log(L.join("\n"));
}

/** Average gas per function from gas/nizk.md (local Hardhat run) for this n, if present. */
function localGas(n: number): Record<string, bigint> {
  if (!existsSync("gas/nizk.md")) return {};
  const row = readFileSync("gas/nizk.md", "utf8").split("\n").find((l) => l.startsWith(`| ${n} |`));
  if (!row) return {};
  const v = row.split("|").slice(2, -1).map((x) => BigInt(x.trim().replace(/,/g, "")));
  return { deploy: v[0], addBidder: v[1], submitCryptogram: v[5], declareWinner: v[6], settle: v[7], finalize: v[8], withdraw: v[9] };
}

main().catch((e) => {
  console.error(e.message ?? e);
  process.exitCode = 1;
});
