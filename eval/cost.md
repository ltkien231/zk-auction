# Cost of an auction in ETH and USD

Gas from `gas/nizk.md` (c = 16). Ethereum at 1 gwei; Base at 0.006 gwei plus the L1 data fee; ETH = 1,400 USD.
Costs scale linearly with the gas price: at p gwei on Ethereum, multiply the Ethereum column by p.

Assumptions (December 2026):

- Etherscan gas tracker, snapshots of 5 and 8 December 2026: ETH about 1,405-1,409 USD, average gas price about 0.2-0.5 gwei
- YCharts, Ethereum average gas price (daily): 0.86 gwei on 6 December 2026, 7-8 gwei on 4-5 December 2026
- ethereum.org, Gas and fees: block gas limit 60,000,000, target 30,000,000
- Base mainnet, eval/base-fee.md (9 December 2026): gas price 0.006 gwei (base fee median 0.005, p90 0.0099, max 0.106 gwei over 7 days), L1 data fee per transaction from GasPriceOracle.getL1Fee

Gas prices move a lot (sub-gwei most of the time, daily averages of several gwei on busy days).

## Per party

| n | role | gas | Ethereum at 1 gwei | Base |
|---|---|---|---|---|
| 2 | bidder (addBidder + 16 rounds + withdraw) | 22,259,591 | 0.0223 ETH ($31.16) | 0.000135 ETH ($0.19) |
| 2 | winner, in addition (declareWinner) | 138,343 | 0.0001 ETH ($0.19) | 0.000001 ETH ($0.00) |
| 2 | purchaser (deploy, settle, finalize, withdraw) | 4,722,012 | 0.0047 ETH ($6.61) | 0.000029 ETH ($0.04) |
| 2 | whole auction | 49,379,538 | 0.0494 ETH ($69.13) | 0.000301 ETH ($0.42) |
| 4 | bidder (addBidder + 16 rounds + withdraw) | 21,604,671 | 0.0216 ETH ($30.25) | 0.000131 ETH ($0.18) |
| 4 | winner, in addition (declareWinner) | 138,343 | 0.0001 ETH ($0.19) | 0.000001 ETH ($0.00) |
| 4 | purchaser (deploy, settle, finalize, withdraw) | 4,818,242 | 0.0048 ETH ($6.75) | 0.000030 ETH ($0.04) |
| 4 | whole auction | 91,375,272 | 0.0914 ETH ($127.93) | 0.000556 ETH ($0.78) |
| 8 | bidder (addBidder + 16 rounds + withdraw) | 21,277,391 | 0.0213 ETH ($29.79) | 0.000129 ETH ($0.18) |
| 8 | winner, in addition (declareWinner) | 138,343 | 0.0001 ETH ($0.19) | 0.000001 ETH ($0.00) |
| 8 | purchaser (deploy, settle, finalize, withdraw) | 5,010,702 | 0.0050 ETH ($7.01) | 0.000031 ETH ($0.04) |
| 8 | whole auction | 175,368,180 | 0.1754 ETH ($245.52) | 0.001067 ETH ($1.49) |
| 16 | bidder (addBidder + 16 rounds + withdraw) | 21,113,625 | 0.0211 ETH ($29.56) | 0.000128 ETH ($0.18) |
| 16 | winner, in addition (declareWinner) | 138,343 | 0.0001 ETH ($0.19) | 0.000001 ETH ($0.00) |
| 16 | purchaser (deploy, settle, finalize, withdraw) | 5,395,610 | 0.0054 ETH ($7.55) | 0.000033 ETH ($0.05) |
| 16 | whole auction | 343,351,961 | 0.3434 ETH ($480.69) | 0.002090 ETH ($2.93) |
| 32 | bidder (addBidder + 16 rounds + withdraw) | 21,031,727 | 0.0210 ETH ($29.44) | 0.000128 ETH ($0.18) |
| 32 | winner, in addition (declareWinner) | 138,343 | 0.0001 ETH ($0.19) | 0.000001 ETH ($0.00) |
| 32 | purchaser (deploy, settle, finalize, withdraw) | 6,165,438 | 0.0062 ETH ($8.63) | 0.000038 ETH ($0.05) |
| 32 | whole auction | 679,319,076 | 0.6793 ETH ($951.05) | 0.004134 ETH ($5.79) |
| 64 | bidder (addBidder + 16 rounds + withdraw) | 20,990,873 | 0.0210 ETH ($29.39) | 0.000128 ETH ($0.18) |
| 64 | winner, in addition (declareWinner) | 138,343 | 0.0001 ETH ($0.19) | 0.000001 ETH ($0.00) |
| 64 | purchaser (deploy, settle, finalize, withdraw) | 7,705,094 | 0.0077 ETH ($10.79) | 0.000047 ETH ($0.07) |
| 64 | whole auction | 1,351,259,363 | 1.3513 ETH ($1,891.76) | 0.008223 ETH ($11.51) |
| 100 | bidder (addBidder + 16 rounds + withdraw) | 20,976,173 | 0.0210 ETH ($29.37) | 0.000128 ETH ($0.18) |
| 100 | winner, in addition (declareWinner) | 138,343 | 0.0001 ETH ($0.19) | 0.000001 ETH ($0.00) |
| 100 | purchaser (deploy, settle, finalize, withdraw) | 9,437,222 | 0.0094 ETH ($13.21) | 0.000057 ETH ($0.08) |
| 100 | whole auction | 2,107,192,982 | 2.1072 ETH ($2,950.07) | 0.012823 ETH ($17.95) |

## Block capacity

Block gas limit 60,000,000 (target 30,000,000).

| n | addBidder, share of a block | one round (n submissions), blocks at the limit | whole auction, blocks at the limit | whole auction, blocks at the target |
|---|---|---|---|---|
| 2 | 16.2% | 0.03 | 0.8 | 1.6 |
| 4 | 15.7% | 0.05 | 1.5 | 3.0 |
| 8 | 15.5% | 0.10 | 2.9 | 5.8 |
| 16 | 15.3% | 0.20 | 5.7 | 11.4 |
| 32 | 15.3% | 0.39 | 11.3 | 22.6 |
| 64 | 15.2% | 0.79 | 22.5 | 45.0 |
| 100 | 15.2% | 1.23 | 35.1 | 70.2 |

## Notes

- Every single transaction fits easily in one block (the largest, addBidder, uses about 15% of the limit), so the protocol is deployable on Ethereum mainnet as is.
- The cost per bidder does not grow with n (registration and each round are O(1) per bidder); only settle (O(n) credits) and the purchaser's deploy (whitelist) grow with n.
- A round with many bidders spreads over several blocks; with 12 s blocks this is far below any reasonable round period (the tests use 15 minutes).
- Base supports EIP-2537 (checked on mainnet, eval/base-fee.md) and uses the same execution gas; its cost is the Base column.

## Comparison with SBRAC

| | this work (storage version) | this work (hash version, branch feature/gas-calldata) | SBRAC paper, Table 5 (10 bidders) |
|---|---|---|---|
| deploy | 4.6M | 4.5M | 1.24M |
| register (per bidder) | 9.1M | 4.6M | 0.53M (AddBidder) |
| one bit round (per bidder) | 0.74M | 0.61M | 0.16M (Submit) |
| tally of a round | inside the last submission | same | 0.21M (Determine, purchaser) |
| winner claim | 0.14M | 0.12M | WinnerDeclare (see the paper) |

The SBRAC numbers come from a 2020 private Ethereum network; the paper does not give the group size used for them, and
the EVM then had no elliptic-curve precompile for a 128-bit-secure curve. This work verifies every NIZK on-chain on
BLS12-381 (EIP-2537); most of its gas is storage of 128-byte points and the proof checks (see gas/nizk.md). So the
comparison shows orders of magnitude, not a like-for-like benchmark.
SEAL is not implemented on a blockchain and reports no gas; its cost model is 11c + 17τ + 33(c − τ) exponentiations
per bidder. This implementation uses Stage 2 for all c bits (see instructions.MD, Design Decision).
