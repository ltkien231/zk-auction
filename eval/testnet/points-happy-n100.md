# Testnet run: points version, scenario happy, n = 100

Base Sepolia (chain id 84532), 2026-12-10T00:29:26.202Z, by `scripts/testnet-run.ts`. c = 16, deposit 0.00001 ETH.
Contract: [0xE69561F5188585538A6c6585c598816d0d244b74](https://sepolia.basescan.org/address/0xE69561F5188585538A6c6585c598816d0d244b74), deployed in block 69701056.
Periods (s): registration 1800, round 600, reveal 600, lose 600, settle 600.
Bids: 50103, 54785, 35627, 50753, 53587, 50765, 18493, 22151, 55375, 6965, 25651, 50655, 62159, 63311, 59725, 61835, 54611, 6151, 45809, 52063, 37565, 3719, 39029, 34465, 61269, 27031, 41645, 56125, 11767, 64237, 57217, 32951, 63069, 2517, 49041, 38933, 57645, 3538, 25777, 41901, 26897, 42969, 12678, 43717, 29953, 46515, 7863, 24981, 18409, 37955, 39631, 64943, 901, 63919, 32313, 283, 54113, 26533, 8575, 53161, 9395, 27123, 25933, 37715, 64485, 32497, 58893, 47139, 18631, 34061, 10037, 24699, 37993, 17853, 64055, 10243, 38091, 34343, 31113, 7611, 45063, 35243, 42017, 45417, 41659, 51019, 55155, 58555, 64835, 28489, 56241, 6075, 54903, 23765, 55969, 36313, 36203, 26231, 8873, 38507. Winning price 283, winner bidder56.
Contract balance at the end: 0 ETH.

## Gas and fees per function

| function | calls | gas (avg) | gas (min-max) | local gas (avg) | calldata bytes | L2 price (gwei, avg) | L1 data fee (ETH, avg) | total fee (ETH) |
|---|---|---|---|---|---|---|---|---|
| deploy | 1 | 6,817,263 | 6,817,263-6,817,263 | 6,845,738 | 24,965 | 0.006001 | 2.816e-13 | 4.091e-5 |
| addBidder | 100 | 9,138,483 | 9,126,262-10,286,502 | 9,138,487 | 23,044 | 0.006031 | 2.871e-13 | 5.511e-3 |
| submitCryptogram | 1600 | 738,061 | 732,446-838,739 | 738,066 | 1,252 | 0.005952 | 3.132e-14 | 7.029e-3 |
| declareWinner | 1 | 138,343 | 138,343-138,343 | 138,343 | 36 | 0.006002 | 4.567e-15 | 8.304e-7 |
| settle | 1 | 2,513,424 | 2,513,424-2,513,424 | 2,513,424 | 4 | 0.006000 | 4.273e-15 | 1.508e-5 |
| finalize | 1 | 77,873 | 77,873-77,873 | 77,873 | 4 | 0.006000 | 4.273e-15 | 4.672e-7 |
| withdraw | 101 | 28,602 | 28,602-28,602 | 28,602 | 4 | 0.005826 | 4.096e-15 | 1.683e-5 |

## Cost per party

| party | transactions | gas | L1 data fee (ETH) | total fee (ETH) |
|---|---|---|---|---|
| bidder (average) | 18.0 | 20,977,452 | 7.923e-13 | 1.256e-4 |
| purchaser | 4 | 9,437,162 | 2.944e-13 | 5.660e-5 |
| whole auction | 1805 | 2,107,182,442 | 7.952e-11 | 1.261e-2 |

## Timing

- Registration of 100 bidders: 44.1 s (concurrency 8).
- Rounds: 16, wall time per round avg 23.7 s (min 23.0, max 27.0); blocks spanned per round avg 108.9.
- Time from sending to receipt, per transaction: median 1.7 s, max 5.2 s.
- From deployment to the last withdrawal: 490 s (includes waiting for deadlines in the timeout scenarios).

Local gas: gas/nizk.md for the same n and the same bids (Hardhat). Gas on Base differs only by calldata zero bytes in random proof values.
