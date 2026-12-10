/**
 * Cost of the auction on Base (OP Stack L2), read from Base mainnet (read-only RPC calls):
 *  - checks that the EIP-2537 precompiles work on Base (G1ADD of G + G),
 *  - L2 execution gas price (eth_gasPrice and the base fee over the last 1024 blocks),
 *  - L1 data fee of our real transactions (GasPriceOracle.getL1Fee on the serialized tx).
 * The execution gas is the same as on L1 (gas/nizk.md); Base adds the L1 data fee per transaction.
 *
 * Usage: npx hardhat run scripts/base-fee.ts   (env BASE_RPC, default https://mainnet.base.org)
 */
import hre from "hardhat";
import { mkdirSync, writeFileSync } from "fs";
import {
  createPublicClient, http, encodeFunctionData, encodeDeployData, serializeTransaction, parseAbi, getAddress,
  formatGwei, Hex,
} from "viem";
import { base } from "viem/chains";
import { Bidder, BIT_LENGTH, viemToPoint, G_POINT, pointToViem } from "../utils";

const c = BIT_LENGTH;
const ORACLE = "0x420000000000000000000000000000000000000F";
const oracleAbi = parseAbi([
  "function getL1Fee(bytes) view returns (uint256)",
  "function l1BaseFee() view returns (uint256)",
  "function blobBaseFee() view returns (uint256)",
  "function baseFeeScalar() view returns (uint32)",
  "function blobBaseFeeScalar() view returns (uint32)",
]);

async function main() {
  const client = createPublicClient({ chain: base, transport: http(process.env.BASE_RPC ?? "https://mainnet.base.org") });
  const art = await hre.artifacts.readArtifact("Auction");

  // EIP-2537 on Base: G1ADD(G, G) must return 2G
  const g = pointToViem(G_POINT);
  const enc = (p: typeof g) => (p.x_a + p.x_b.slice(2) + p.y_a.slice(2) + p.y_b.slice(2)) as Hex;
  const sum = await client.call({ to: "0x000000000000000000000000000000000000000b", data: (enc(g) + enc(g).slice(2)) as Hex });
  const twoG = enc(pointToViem(G_POINT.double()));
  const precompileOk = sum.data?.toLowerCase() === twoG.toLowerCase();

  // Real calldata for n = 4: deploy, addBidder, submitCryptogram (round 1)
  const n = 4;
  const addrs = Array.from({ length: n }, (_, k) => getAddress(`0x${(k + 1).toString(16).padStart(40, "0")}`));
  const contract = getAddress("0x00000000000000000000000000000000000a0c71");
  const bidders = [100, 200, 300, 400].map((p, k) => {
    const v = new Bidder(p, c);
    v.setContext({ chainId: BigInt(base.id), contract, bidder: addrs[k] });
    v.setIndex(k);
    return v;
  });
  const DAY = 86400n;
  const deployData = encodeDeployData({
    abi: art.abi, bytecode: art.bytecode as Hex,
    args: [addrs, { registration: DAY, round: DAY, reveal: DAY, lose: DAY, settle: DAY }],
  });
  const reg = bidders[0].registration;
  const addData = encodeFunctionData({
    abi: art.abi, functionName: "addBidder", args: [reg.epsilon, reg.X, reg.R, reg.b0, reg.keyProofs, reg.bitProofs],
  });
  const col = (j: number) => bidders.map((b) => viemToPoint(b.registration.X[j]));
  const s = bidders[0].round(1, col(1), col(0), [0]);
  const submitData = encodeFunctionData({ abi: art.abi, functionName: "submitCryptogram", args: [1n, s.b, s.epsilon, s.proof] });

  const ser = (data: Hex, to?: Hex) =>
    serializeTransaction({
      chainId: base.id, type: "eip1559", nonce: 1, gas: 16_000_000n, maxFeePerGas: 10n ** 9n,
      maxPriorityFeePerGas: 10n ** 6n, to, data, value: 10n ** 18n,
    });
  const l1Fee = async (data: Hex, to?: Hex) =>
    (await client.readContract({ address: ORACLE, abi: oracleAbi, functionName: "getL1Fee", args: [ser(data, to)] })) as bigint;

  const smallData = encodeFunctionData({ abi: art.abi, functionName: "declareWinner", args: [2n ** 254n + 12345n] });
  const [fDeploy, fAdd, fSubmit, fSmall] = await Promise.all([
    l1Fee(deployData), l1Fee(addData, contract), l1Fee(submitData, contract), l1Fee(smallData, contract),
  ]);
  const read = (fn: "l1BaseFee" | "blobBaseFee" | "baseFeeScalar" | "blobBaseFeeScalar") =>
    client.readContract({ address: ORACLE, abi: oracleAbi, functionName: fn }) as Promise<bigint | number>;
  const [l1Base, blobBase, sc, bsc] = await Promise.all([read("l1BaseFee"), read("blobBaseFee"), read("baseFeeScalar"), read("blobBaseFeeScalar")]);

  const gasPrice = await client.getGasPrice();
  const hist = await client.getFeeHistory({ blockCount: 1024, rewardPercentiles: [50] });
  const fees = hist.baseFeePerGas.map(Number).sort((a, b) => a - b);
  const q = (p: number) => fees[Math.min(fees.length - 1, Math.floor(p * fees.length))];
  const block = await client.getBlock();
  const older = await client.getBlock({ blockNumber: block.number - 1000n });
  const blockTime = Number(block.timestamp - older.timestamp) / 1000;

  // Base fee over the last 7 days: one block per hour
  const perHour = BigInt(Math.round(3600 / blockTime));
  const sampled: number[] = [];
  for (let h = 1; h <= 168; h += 12) {
    const batch = await Promise.all(
      Array.from({ length: 12 }, (_, k) => client.getBlock({ blockNumber: block.number - BigInt(h + k) * perHour })),
    );
    for (const b of batch) sampled.push(Number(b.baseFeePerGas ?? 0n));
  }
  sampled.sort((a, b) => a - b);
  const qs = (p: number) => formatGwei(BigInt(sampled[Math.min(sampled.length - 1, Math.floor(p * sampled.length))]));
  const bytes = (d: Hex) => (d.length - 2) / 2;
  const now = new Date().toISOString();
  const L = [
    "# Base (OP Stack L2): fee snapshot", "",
    `Read from Base mainnet (chain id ${base.id}) at ${now}, block ${block.number}, by \`scripts/base-fee.ts\`.`, "",
    `- EIP-2537 precompile G1ADD(G, G) = 2G on Base: ${precompileOk ? "yes" : "NO"}`,
    `- Block gas limit: ${block.gasLimit.toLocaleString("en-US")}`,
    `- Block time over the last 1000 blocks: ${blockTime} s`,
    `- eth_gasPrice: ${formatGwei(gasPrice)} gwei`,
    `- L2 base fee over the last 1024 blocks (~${Math.round(1024 * blockTime / 60)} min): min ${formatGwei(BigInt(fees[0]))}, median ${formatGwei(BigInt(q(0.5)))}, p90 ${formatGwei(BigInt(q(0.9)))}, max ${formatGwei(BigInt(fees[fees.length - 1]))} gwei`,
    `- L2 base fee, one block per hour over the last 7 days (${sampled.length} blocks): min ${qs(0)}, median ${qs(0.5)}, p90 ${qs(0.9)}, max ${qs(0.999)} gwei`,
    `- GasPriceOracle: l1BaseFee ${formatGwei(l1Base as bigint)} gwei, blobBaseFee ${blobBase} wei, baseFeeScalar ${sc}, blobBaseFeeScalar ${bsc}`,
    "", "## L1 data fee per transaction (n = 4 calldata)", "",
    "| transaction | calldata bytes | L1 data fee (wei) | L1 data fee (ETH) |", "|---|---|---|---|",
    `| deploy | ${bytes(deployData).toLocaleString("en-US")} | ${fDeploy} | ${Number(fDeploy) / 1e18} |`,
    `| addBidder | ${bytes(addData).toLocaleString("en-US")} | ${fAdd} | ${Number(fAdd) / 1e18} |`,
    `| submitCryptogram | ${bytes(submitData).toLocaleString("en-US")} | ${fSubmit} | ${Number(fSubmit) / 1e18} |`,
    `| declareWinner (any small call) | ${bytes(smallData).toLocaleString("en-US")} | ${fSmall} | ${Number(fSmall) / 1e18} |`,
    "", "The L1 data fee depends on the transaction size and on the L1 base and blob fees, not on the execution gas.",
  ];
  const out = process.env.OUT ?? "eval/base-fee.md";
  mkdirSync("eval", { recursive: true });
  writeFileSync(out, L.join("\n") + "\n");
  console.log(L.join("\n"));
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
