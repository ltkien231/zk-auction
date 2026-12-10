# Testnet run: points version, scenario stall-round, n = 4

Base Sepolia (chain id 84532), 2026-12-10T00:14:55.649Z, by `scripts/testnet-run.ts`. c = 16, deposit 0.00001 ETH.
Contract: [0x42e642e8B39809b3D9EB13062F460b6e3fF136ae](https://sepolia.basescan.org/address/0x42e642e8B39809b3D9EB13062F460b6e3fF136ae), deployed in block 69698636.
Periods (s): registration 1800, round 90, reveal 600, lose 600, settle 600.
Contract balance at the end: 0 ETH.

## Gas and fees per function

| function | calls | gas (avg) | gas (min-max) | local gas (avg) | calldata bytes | L2 price (gwei, avg) | L1 data fee (ETH, avg) | total fee (ETH) |
|---|---|---|---|---|---|---|---|---|
| deploy | 1 | 4,596,843 | 4,596,843-4,596,843 | 4,625,318 | 21,893 | 0.006000 | 3.861e-14 | 2.758e-5 |
| addBidder | 4 | 9,427,365 | 9,126,418-10,286,490 | 9,427,299 | 23,044 | 0.006004 | 4.364e-14 | 2.264e-4 |
| submitCryptogram | 3 | 781,701 | 753,181-838,717 | 759,132 | 1,252 | 0.006000 | 2.980e-15 | 1.407e-5 |
| timeoutRound | 1 | 168,237 | 168,237-168,237 |  | 4 | 0.006000 | 4.930e-16 | 1.009e-6 |
| withdraw | 4 | 28,602 | 28,602-28,602 | 28,602 | 4 | 0.006000 | 4.930e-16 | 6.864e-7 |

## Cost per party

| party | transactions | gas | L1 data fee (ETH) | total fee (ETH) |
|---|---|---|---|---|
| bidder (average) | 2.5 | 10,035,092 | 4.624e-14 | 6.024e-5 |
| purchaser | 3 | 4,793,682 | 3.959e-14 | 2.876e-5 |
| whole auction | 13 | 44,934,052 | 2.246e-13 | 2.697e-4 |

## Timing

- Registration of 4 bidders: 3.9 s (concurrency 5).
- Rounds: 1, wall time per round avg 2.5 s (min 2.5, max 2.5); blocks spanned per round avg 1.0.
- Time from sending to receipt, per transaction: median 2.2 s, max 2.7 s.
- From deployment to the last withdrawal: 102 s (includes waiting for deadlines in the timeout scenarios).

Local gas: gas/nizk.md for the same n and the same bids (Hardhat). Gas on Base differs only by calldata zero bytes in random proof values.
