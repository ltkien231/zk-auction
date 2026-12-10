/**
 * Gas of contracts/SBRAC.sol, the reimplementation of SBRAC on the same platform as Auction.sol
 * (BLS12-381, EIP-2537, the same verifier library, solc 0.8.28 with the optimizer, c = l = 16).
 *
 * Purpose: measure what binding every bit message to the committed bid costs. The numbers are NOT those of
 * the original SBRAC implementation (no source code is available; the paper used Z_p^* with toy parameters
 * and did not execute proof verification in its measurements). The reimplemented SBRAC is also insecure
 * (test/SBRAC.ts), so this compares an insecure protocol with a secure one on equal terms.
 *
 * Runs an honest auction (deploy → addBidder → l rounds → winnerDeclare → refund → finalize) for each n and
 * each proof mode ("paper": the equations of the paper; "strict": a sound OR proof), and writes gas/sbrac.md
 * with the per-bidder totals of Auction.sol (read from gas/nizk.md) for comparison.
 *
 * Usage: npx hardhat run scripts/sbrac-gas.ts
 *        N_LIST=4 npx hardhat run scripts/sbrac-gas.ts
 */
import hre from "hardhat";
import { readFileSync, writeFileSync } from "fs";
import { getAddress, parseEther, Hex } from "viem";
import { G_POINT, pointToViem, randomScalar, scalarMul, viemToPoint } from "../utils";
import { SBRAC_L, SbracBidder, SbracMode, paperProof, strictProof } from "../utils/sbrac";

const L = SBRAC_L;
const DEPOSIT = parseEther("1");
const N_LIST = (process.env.N_LIST ?? "4,16").split(",").map(Number);

/** Same deterministic bids as scripts/gas-benchmark.ts (LCG), in [1, 2^16 − 2]. */
function bidsFor(n: number): number[] {
  let s = 12345 + n;
  return Array.from({ length: n }, () => {
    s = (s * 1103515245 + 12345) % 2 ** 31;
    return 1 + (s % (2 ** L - 2));
  });
}

const avg = (xs: bigint[]) => xs.reduce((a, b) => a + b, 0n) / BigInt(xs.length);
const fmt = (x: bigint | number) => BigInt(x).toLocaleString("en-US");

async function runOnce(n: number, mode: SbracMode) {
  const publicClient = await hre.viem.getPublicClient();
  const [purchaser, ...rest] = await hre.viem.getWalletClients();
  const wallets = rest.slice(0, n);
  const gasOf = async (hash: Hex) => (await publicClient.waitForTransactionReceipt({ hash })).gasUsed;
  const chainId = BigInt(await publicClient.getChainId());

  const H = scalarMul(G_POINT, randomScalar());
  const { contract: sbrac, deploymentTransaction } = await hre.viem.sendDeploymentTransaction(
    "SBRAC", [BigInt(n), pointToViem(H), mode === "strict"], { value: DEPOSIT });
  const deploy = await gasOf(deploymentTransaction.hash);

  const bids = bidsFor(n);
  const bidders: SbracBidder[] = [];
  const reg: bigint[] = [];
  for (let k = 0; k < n; k++) {
    const v = new SbracBidder(bids[k], H);
    const hash = await sbrac.write.addBidder(v.registration(k + 1) as any, { account: wallets[k].account, value: DEPOSIT });
    reg.push(await gasOf(hash));
    bidders.push(v);
  }

  const sub: bigint[] = [];
  for (let j = 1; j <= L; j++) {
    for (let k = 0; k < n; k++) {
      const v = bidders[k];
      const { k: kExp, real } = v.next(j);
      const T = viemToPoint(await sbrac.read.tallyKey([BigInt(v.index), BigInt(j)]));
      const e = scalarMul(T, kExp);
      const account = wallets[k].account;
      const hash = mode === "paper"
        ? await sbrac.write.submit([BigInt(j), pointToViem(e), paperProof(v, j, T, e, kExp, real)], { account })
        : await sbrac.write.submitStrict([BigInt(j), pointToViem(e),
            strictProof(v, { chainId, contract: sbrac.address, bidder: getAddress(account.address) }, j, T, e, kExp, real)], { account });
      sub.push(await gasOf(hash));
    }
    const bit = Number(BigInt(await sbrac.read.clearingPrice()) & 1n);
    bidders.forEach((v) => v.update(bit));
  }

  const price = await sbrac.read.clearingPrice();
  if (price !== BigInt(Math.min(...bids))) throw new Error(`price ${price} != min(bids)`);
  const w = bids.indexOf(Math.min(...bids));
  const declare = await gasOf(await sbrac.write.winnerDeclare([bidders[w].comwit], { account: wallets[w].account }));
  const refund = await gasOf(await sbrac.write.refund({ account: purchaser.account, value: price }));
  const finalize = await gasOf(await sbrac.write.finalize({ account: purchaser.account }));

  const addBidder = avg(reg), submit = avg(sub);
  return { n, mode, deploy, addBidder, submit, declare, refund, finalize, perBidder: addBidder + BigInt(L) * submit };
}

/** Per-bidder total (addBidder + c rounds) of Auction.sol for n, from the Totals table of gas/nizk.md. */
function auctionPerBidder(n: number): bigint | undefined {
  const row = readFileSync("gas/nizk.md", "utf8").split("\n")
    .find((l) => l.startsWith(`| ${n} | `) && l.split("|").length === 6);
  return row ? BigInt(row.split("|")[2].trim().replace(/,/g, "")) : undefined;
}

async function main() {
  const rows = [];
  for (const n of N_LIST) for (const mode of ["paper", "strict"] as const) {
    const r = await runOnce(n, mode);
    console.log(`n=${n} ${mode}: addBidder ${fmt(r.addBidder)}, submit ${fmt(r.submit)}, per bidder ${fmt(r.perBidder)}`);
    rows.push(r);
  }
  const out = [
    "# Gas of the SBRAC reimplementation (contracts/SBRAC.sol)",
    "",
    `Generated by \`scripts/sbrac-gas.ts\` on ${new Date().toISOString().slice(0, 10)}.`,
    "Same platform as gas/nizk.md: Hardhat, hardfork prague (EIP-2537), BLS12-381, solc 0.8.28 with optimizer (200 runs), l = c = 16, same deterministic bids.",
    "",
    "**Not the original SBRAC.** No source code of SBRAC is available. This is our own implementation of the paper's specification",
    "(Section 4.3, Fig. 4, Remark, Table 2) on BLS12-381, with the same verifier library as Auction.sol. The paper measured on Z_p^*",
    "with toy parameters and states that proof verification was not executed in its measurements. The reimplemented SBRAC is",
    "insecure (test/SBRAC.ts: a bidder can submit bits that differ from its committed bid). The comparison therefore shows the cost",
    "of binding every bit message to the committed bid and to the race status, not the performance of the original SBRAC.",
    "",
    "## Per call",
    "",
    "| n | proof | deploy | addBidder (avg) | submit (avg) | winnerDeclare | refund | finalize |",
    "|---|---|---|---|---|---|---|---|",
    ...rows.map((r) => `| ${r.n} | ${r.mode} | ${fmt(r.deploy)} | ${fmt(r.addBidder)} | ${fmt(r.submit)} | ${fmt(r.declare)} | ${fmt(r.refund)} | ${fmt(r.finalize)} |`),
    "",
    "## Per bidder: addBidder + 16 rounds",
    "",
    "| n | SBRAC.sol, paper proof | SBRAC.sol, sound proof | Auction.sol (gas/nizk.md) | Auction.sol / SBRAC.sol (sound proof) |",
    "|---|---|---|---|---|",
    ...N_LIST.map((n) => {
      const p = rows.find((r) => r.n === n && r.mode === "paper")!.perBidder;
      const s = rows.find((r) => r.n === n && r.mode === "strict")!.perBidder;
      const a = auctionPerBidder(n);
      return `| ${n} | ${fmt(p)} | ${fmt(s)} | ${a ? fmt(a) : "–"} | ${a ? (Number(a) / Number(s)).toFixed(2) : "–"} |`;
    }),
    "",
    "## Notes",
    "",
    "- paper: the round proof exactly as in the paper (X_ij, S_ij only in the hash). sound: a 1-out-of-2 Chaum-Pedersen OR proof",
    "  [X = x·G ∧ e = x·T] ∨ [S = s·G ∧ e = s·T], verified by the generic NIZK verifier. Neither refers to the commitment.",
    "- SBRAC.sol computes the tally key T_ij with a loop over all n bidders in every submission (O(n)); Auction.sol uses the",
    "  constant-time Q_ij − S_j. So SBRAC.sol's submit grows with n, which is a choice of this reimplementation, not of the paper.",
    "- addBidder of SBRAC.sol stores one commitment and 2·l keys and verifies l Schnorr proofs (2 equations each); Auction.sol stores",
    "  per-bit commitments (as hashes) and 2·(c+1) keys and verifies c + 1 key proofs and c bit proofs.",
    "",
  ].join("\n");
  writeFileSync("gas/sbrac.md", out);
  console.log("wrote gas/sbrac.md");
}

main().catch((e) => { console.error(e); process.exit(1); });
