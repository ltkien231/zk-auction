# Testnet run: hashes version, scenario happy, n = 4

Base Sepolia (chain id 84532), 2026-12-10T00:20:31.256Z, by `scripts/testnet-run.ts`. c = 16, deposit 0.00001 ETH.
Contract: [0xE4d5069c3483f7A9895EFf33cb638AE4745F51b1](https://sepolia.basescan.org/address/0xE4d5069c3483f7A9895EFf33cb638AE4745F51b1), deployed in block 69700512.
Periods (s): registration 1800, round 600, reveal 600, lose 600, settle 600.
Bids: 1567, 62493, 19653, 10193. Winning price 1567, winner bidder1.
Contract balance at the end: 0 ETH.

## Gas and fees per function

| function | calls | gas (avg) | gas (min-max) | local gas (avg) | calldata bytes | L2 price (gwei, avg) | L1 data fee (ETH, avg) | total fee (ETH) |
|---|---|---|---|---|---|---|---|---|
| deploy | 1 | 4,523,948 | 4,523,948-4,523,948 | 4,523,996 | 21,555 | 0.006000 | 1.557e-13 | 2.714e-5 |
| addBidder | 4 | 4,867,193 | 4,566,291-5,726,315 | 4,867,097 | 23,044 | 0.005506 | 1.716e-13 | 1.077e-4 |
| submitCryptogram | 64 | 634,100 | 604,327-730,278 | 634,100 | 2,180 | 0.005753 | 2.173e-14 | 2.335e-4 |
| declareWinner | 1 | 124,240 | 124,240-124,240 | 124,228 | 580 | 0.006000 | 8.082e-15 | 7.454e-7 |
| settle | 1 | 114,820 | 114,820-114,820 | 114,820 | 4 | 0.006000 | 1.680e-15 | 6.889e-7 |
| finalize | 1 | 77,918 | 77,918-77,918 | 77,918 | 4 | 0.006000 | 1.811e-15 | 4.675e-7 |
| withdraw | 5 | 28,624 | 28,624-28,624 | 28,624 | 4 | 0.006000 | 1.811e-15 | 8.587e-7 |

## Cost per party

| party | transactions | gas | L1 data fee (ETH) | total fee (ETH) |
|---|---|---|---|---|
| bidder (average) | 18.3 | 15,072,482 | 5.231e-13 | 8.567e-5 |
| purchaser | 4 | 4,745,310 | 1.610e-13 | 2.847e-5 |
| whole auction | 77 | 65,035,241 | 2.253e-12 | 3.712e-4 |

## Timing

- Registration of 4 bidders: 3.9 s (concurrency 5).
- Rounds: 16, wall time per round avg 2.3 s (min 1.9, max 2.9); blocks spanned per round avg 2.1.
- Time from sending to receipt, per transaction: median 1.8 s, max 3.3 s.
- From deployment to the last withdrawal: 62 s (includes waiting for deadlines in the timeout scenarios).

Local gas: gas/nizk.md for the same n and the same bids (Hardhat). Gas on Base differs only by calldata zero bytes in random proof values.
