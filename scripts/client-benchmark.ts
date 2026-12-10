/**
 * Client-side timing: how long a bidder's computations take (key and commitment generation,
 * registration proofs, one round proof, π_lose) and how long an off-chain verifier needs per proof.
 *
 * Runs full auctions off-chain (no contract) for several numbers of bidders n, with c = BIT_LENGTH,
 * and writes the report to OUT (default eval/client-time.md).
 *
 * Usage: yarn bench
 *        N_LIST=4,16 REPS=3 yarn bench
 */
import { cpus } from "os";
import { mkdirSync, writeFileSync } from "fs";
import {
  Bidder, BIT_LENGTH, G1Point, TAGS, bitBranches, computeY, keyBranches, lastDecidingPosition, loseBranches,
  prevDecidingPosition, roundBranches, simulatorContext, tally, verifyOr,
} from "../utils";

const c = BIT_LENGTH;
const N_LIST = (process.env.N_LIST ?? "4,16,100").split(",").map(Number);
/** Number of auctions per n (all bidders of every auction are measured). */
const REPS = Number(process.env.REPS ?? 3);

const ms = (t0: bigint) => Number(process.hrtime.bigint() - t0) / 1e6;
function time<T>(xs: number[], f: () => T): T {
  const t0 = process.hrtime.bigint();
  const out = f();
  xs.push(ms(t0));
  return out;
}

type Summary = { median: number; mean: number; p90: number; count: number };
function summary(xs: number[]): Summary {
  const s = [...xs].sort((a, b) => a - b);
  const q = (p: number) => s[Math.min(s.length - 1, Math.floor(p * s.length))];
  return { median: q(0.5), mean: xs.reduce((a, b) => a + b, 0) / xs.length, p90: q(0.9), count: xs.length };
}

function randomBid(): number {
  return 1 + Math.floor(Math.random() * (2 ** c - 2));
}

type Samples = {
  create: number[];       // new Bidder: ε_ij (c), X_ij, R_ij (c + 1 each), b_i0
  regProofs: number[];    // π_key × (c + 1) and π_bit × c
  regVerify: number[];    // verifying one bidder's c + 1 key proofs and c bit proofs
  round: number[];        // one round for one bidder: Y_ij, d_ij, b_ij, π_ij
  roundVerify: number[];  // verifying one π_ij
  lose: number[];         // π_lose (losers only)
  loseVerify: number[];
  bidderTotal: number[];  // create + registration proofs + c rounds, per bidder
};

function runAuction(n: number, S: Samples) {
  const bids = Array.from({ length: n }, randomBid);
  const total = new Array(n).fill(0);

  // Registration
  const bidders: Bidder[] = bids.map((p, k) => {
    const t0 = process.hrtime.bigint();
    const v = time(S.create, () => new Bidder(p, c));
    v.setContext(simulatorContext(k));
    v.setIndex(k);
    total[k] += ms(t0);
    return v;
  });
  const regs = bidders.map((v) => v.registrationPoints);
  bidders.forEach((v, k) => {
    const t0 = process.hrtime.bigint();
    const { keyProofs, bitProofs } = time(S.regProofs, () => v.registrationProofs());
    total[k] += ms(t0);
    const reg = regs[k];
    const ok = time(S.regVerify, () =>
      reg.X.every((X, j) => verifyOr(TAGS.KEY, v.context, j, 0, keyBranches(j, X, reg.R[j], reg.b0), keyProofs[j])) &&
      reg.epsilon.every((eps, idx) => verifyOr(TAGS.BIT, v.context, idx + 1, 0, bitBranches(eps), bitProofs[idx])));
    if (!ok) throw new Error(`Invalid registration proof of bidder ${k}`);
  });

  // Rounds
  const cols: G1Point[][] = Array.from({ length: c + 1 }, (_, j) => regs.map((r) => r.X[j]));
  const b: G1Point[][] = regs.map((r) => [r.b0]);
  const T = [0];
  for (let j = 1; j <= c; j++) {
    const p = prevDecidingPosition(T, j);
    const bj: G1Point[] = [];
    bidders.forEach((v, k) => {
      const t0 = process.hrtime.bigint();
      const s = time(S.round, () => v.roundPoints(j, cols[j], cols[p], T));
      total[k] += ms(t0);
      const branches = roundBranches({
        eps: regs[k].epsilon[j - 1],
        Xj: regs[k].X[j], Rj: regs[k].R[j], Yj: computeY(cols[j], k), bj: s.b,
        Xp: regs[k].X[p], Rp: regs[k].R[p], Yp: computeY(cols[p], k), bp: b[k][p],
      });
      if (!time(S.roundVerify, () => verifyOr(TAGS.ROUND, v.context, j, p, branches, s.proof))) {
        throw new Error(`Invalid round proof of bidder ${k}, j = ${j}`);
      }
      b[k].push(s.b);
      bj.push(s.b);
    });
    T.push(tally(bj));
  }
  total.forEach((t) => S.bidderTotal.push(t));

  // π_lose (only needed when the winner does not reveal; measured for every loser)
  const jStar = lastDecidingPosition(T);
  bidders.forEach((v, k) => {
    if (v.isWinner(jStar)) return;
    const proof = time(S.lose, () => v.proveLoss(jStar, cols[jStar]));
    const br = loseBranches(regs[k].X[jStar], computeY(cols[jStar], k), b[k][jStar]);
    if (!time(S.loseVerify, () => verifyOr(TAGS.LOSE, v.context, jStar, 0, br, proof))) {
      throw new Error(`Invalid loss proof of bidder ${k}`);
    }
  });
}

const f1 = (x: number) => x.toFixed(1);

function main() {
  // Warm-up (JIT, noble's precomputed tables for G)
  runAuction(2, { create: [], regProofs: [], regVerify: [], round: [], roundVerify: [], lose: [], loseVerify: [], bidderTotal: [] });

  const rows: { n: number; S: Record<keyof Samples, Summary> }[] = [];
  for (const n of N_LIST) {
    const S: Samples = { create: [], regProofs: [], regVerify: [], round: [], roundVerify: [], lose: [], loseVerify: [], bidderTotal: [] };
    const t0 = Date.now();
    for (let r = 0; r < REPS; r++) runAuction(n, S);
    const sum = Object.fromEntries(Object.entries(S).map(([k, xs]) => [k, summary(xs)])) as Record<keyof Samples, Summary>;
    rows.push({ n, S: sum });
    console.log(`n = ${n}: ${REPS} auctions in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  }

  const L: string[] = [];
  L.push("# Client-side computation time", "");
  L.push(`Generated by \`scripts/client-benchmark.ts\` on ${new Date().toISOString().slice(0, 10)}.`);
  L.push(`Machine: ${cpus()[0].model}, ${cpus().length} cores (one used), Node ${process.version}, @noble/curves (BLS12-381 G1), c = ${c}.`);
  L.push(`${REPS} full auctions per n with random bids, run off-chain (no contract, no network). Times in milliseconds, wall clock, single thread.`, "");

  L.push("## Bidder (prover)", "");
  L.push("| n | keys + commitments | registration proofs | one round (Y, b, π_ij) | π_lose | per bidder: registration + c rounds |");
  L.push("|---|---|---|---|---|---|");
  for (const { n, S } of rows) {
    L.push(`| ${n} | ${f1(S.create.median)} | ${f1(S.regProofs.median)} | ${f1(S.round.median)} (p90 ${f1(S.round.p90)}) | ${f1(S.lose.median)} | ${f1(S.bidderTotal.median)} |`);
  }
  L.push("", "## Verifier (off-chain, per bidder and proof)", "");
  L.push("| n | registration (c + 1 π_key, c π_bit) | one π_ij | π_lose |");
  L.push("|---|---|---|---|");
  for (const { n, S } of rows) {
    L.push(`| ${n} | ${f1(S.regVerify.median)} | ${f1(S.roundVerify.median)} | ${f1(S.loseVerify.median)} |`);
  }
  L.push("", "## Notes", "");
  L.push("- Medians over all bidders of all runs (rounds: over all bidders and all c rounds); p90 in brackets.");
  L.push(`- Keys + commitments: ${c} commitments ε_ij (3 scalar multiplications each), ${c + 1} pairs X_ij, R_ij and b_i0.`);
  L.push(`- Registration proofs: ${c + 1} π_key (AND of 2 equations, 3 at j = 0) and ${c} π_bit (1-out-of-2). Done once, before addBidder.`);
  L.push("- One round: Y_ij from the X column (n − 1 point additions), b_ij, and π_ij (1-out-of-3, 16 equations). The only part that grows with n is Y_ij.");
  L.push("- π_lose is needed only if the winner does not reveal in time.");
  L.push("- Scalar multiplications by secrets use noble's constant-time multiply; multiplications by public scalars (simulated branches, verification) use multiplyUnsafe.");
  L.push("- The verifier column is what any observer needs to check the bulletin board off-chain; on-chain verification cost is in gas/nizk.md.");

  mkdirSync("eval", { recursive: true });
  writeFileSync(process.env.OUT ?? "eval/client-time.md", L.join("\n") + "\n");
  console.log("\n" + L.join("\n"));
}

main();
