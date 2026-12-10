# Testnet run: points version, scenario happy, n = 4

Base Sepolia (chain id 84532), 2026-12-10T00:12:49.166Z, by `scripts/testnet-run.ts`. c = 16, deposit 0.00001 ETH.
Contract: [0xC4BcEd29E6c2E41DA56A8a151a0a3DD6F4C216Bb](https://sepolia.basescan.org/address/0xC4BcEd29E6c2E41DA56A8a151a0a3DD6F4C216Bb), deployed in block 69698176.
Periods (s): registration 1800, round 600, reveal 600, lose 600, settle 600.
Bids: 1567, 62493, 19653, 10193. Winning price 1567, winner bidder1.
Contract balance at the end: 0 ETH.

## Gas and fees per function

| function | calls | gas (avg) | gas (min-max) | local gas (avg) | calldata bytes | L2 price (gwei, avg) | L1 data fee (ETH, avg) | total fee (ETH) |
|---|---|---|---|---|---|---|---|---|
| deploy | 1 | 4,596,855 | 4,596,855-4,596,855 | 4,625,318 | 21,893 | 0.006000 | 3.822e-14 | 2.758e-5 |
| addBidder | 4 | 9,427,353 | 9,126,286-10,286,490 | 9,427,299 | 23,044 | 0.006001 | 4.203e-14 | 2.263e-4 |
| submitCryptogram | 64 | 759,296 | 732,408-838,717 | 759,132 | 1,252 | 0.006313 | 2.603e-15 | 3.067e-4 |
| declareWinner | 1 | 138,343 | 138,343-138,343 | 138,343 | 36 | 0.006200 | 3.600e-16 | 8.577e-7 |
| settle | 1 | 114,864 | 114,864-114,864 | 114,864 | 4 | 0.006000 | 3.600e-16 | 6.892e-7 |
| finalize | 1 | 77,873 | 77,873-77,873 | 77,873 | 4 | 0.006000 | 3.600e-16 | 4.672e-7 |
| withdraw | 5 | 28,602 | 28,602-28,602 | 28,602 | 4 | 0.006000 | 3.600e-16 | 8.581e-7 |

## Cost per party

| party | transactions | gas | L1 data fee (ETH) | total fee (ETH) |
|---|---|---|---|---|
| bidder (average) | 18.3 | 21,639,278 | 8.414e-14 | 1.336e-4 |
| purchaser | 4 | 4,818,194 | 3.930e-14 | 2.891e-5 |
| whole auction | 77 | 91,375,308 | 3.758e-13 | 5.635e-4 |

## Timing

- Registration of 4 bidders: 3.7 s (concurrency 5).
- Rounds: 16, wall time per round avg 2.1 s (min 1.9, max 2.8); blocks spanned per round avg 1.9.
- Time from sending to receipt, per transaction: median 1.8 s, max 3.1 s.
- From deployment to the last withdrawal: 67 s (includes waiting for deadlines in the timeout scenarios).

Local gas: gas/nizk.md for the same n and the same bids (Hardhat). Gas on Base differs only by calldata zero bytes in random proof values.
