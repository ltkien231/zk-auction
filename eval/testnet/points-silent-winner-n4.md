# Testnet run: points version, scenario silent-winner, n = 4

Base Sepolia (chain id 84532), 2026-12-10T00:18:49.104Z, by `scripts/testnet-run.ts`. c = 16, deposit 0.00001 ETH.
Contract: [0xCc1AFe1c0C71995CE711a26d229e2EA6e917EAe0](https://sepolia.basescan.org/address/0xCc1AFe1c0C71995CE711a26d229e2EA6e917EAe0), deployed in block 69699218.
Periods (s): registration 1800, round 600, reveal 60, lose 90, settle 600.
Bids: 1567, 62493, 19653, 10193. Winning price 1567, winner bidder1.
Contract balance at the end: 0 ETH.

## Gas and fees per function

| function | calls | gas (avg) | gas (min-max) | local gas (avg) | calldata bytes | L2 price (gwei, avg) | L1 data fee (ETH, avg) | total fee (ETH) |
|---|---|---|---|---|---|---|---|---|
| deploy | 1 | 4,596,831 | 4,596,831-4,596,831 | 4,625,318 | 21,893 | 0.006002 | 5.184e-14 | 2.759e-5 |
| addBidder | 4 | 9,427,326 | 9,126,406-10,286,202 | 9,427,299 | 23,044 | 0.006246 | 5.696e-14 | 2.356e-4 |
| submitCryptogram | 64 | 759,301 | 732,470-838,725 | 759,132 | 1,252 | 0.005964 | 4.396e-15 | 2.898e-4 |
| proveLoss | 3 | 164,658 | 164,650-164,662 |  | 292 | 0.006000 | 1.236e-15 | 2.964e-6 |
| timeoutReveal | 1 | 168,014 | 168,014-168,014 |  | 4 | 0.006000 | 1.159e-15 | 1.008e-6 |
| withdraw | 4 | 28,602 | 28,602-28,602 | 28,602 | 4 | 0.006000 | 1.159e-15 | 6.864e-7 |

## Cost per party

| party | transactions | gas | L1 data fee (ETH) | total fee (ETH) |
|---|---|---|---|---|
| bidder (average) | 18.5 | 21,721,095 | 1.291e-13 | 1.322e-4 |
| purchaser | 3 | 4,793,447 | 5.416e-14 | 2.877e-5 |
| whole auction | 77 | 91,677,830 | 5.706e-13 | 5.577e-4 |

## Timing

- Registration of 4 bidders: 4.3 s (concurrency 5).
- Rounds: 16, wall time per round avg 2.4 s (min 1.9, max 2.9); blocks spanned per round avg 2.4.
- Time from sending to receipt, per transaction: median 1.8 s, max 3.3 s.
- From deployment to the last withdrawal: 219 s (includes waiting for deadlines in the timeout scenarios).

Local gas: gas/nizk.md for the same n and the same bids (Hardhat). Gas on Base differs only by calldata zero bytes in random proof values.
