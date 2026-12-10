# Auction on Base Sepolia: summary

Runs of 2026-12-10 on Base Sepolia (chain id 84532, OP Stack, public RPC `https://sepolia.base.org`) with
`scripts/testnet-run.ts`. c = 16, deposit 0.00001 ETH. Accounts from the mnemonic in `.env`: account 0 is the
purchaser, accounts 1..n are bidders. The bids are the same deterministic bids as in `scripts/gas-benchmark.ts`, so the
gas can be compared with the local Hardhat run. Details per run (every function, every party, timing) are in
`eval/testnet/<variant>-<scenario>-n<N>.md`; every transaction (hash, block, gas, L2 price, L1 data fee) is in the
matching `.json`.

## Runs

| version | scenario | n | contract | transactions | gas (whole auction) | fees paid (ETH) | deployment to last withdrawal |
|---|---|---|---|---|---|---|---|
| points | happy path | 4 | [0xC4Bc…16Bb](https://sepolia.basescan.org/address/0xC4BcEd29E6c2E41DA56A8a151a0a3DD6F4C216Bb) | 77 | 91,375,308 | 5.64e-4 | 67 s |
| points | stall in round 1 → `timeoutRound` | 4 | [0x42e6…36ae](https://sepolia.basescan.org/address/0x42e642e8B39809b3D9EB13062F460b6e3fF136ae) | 13 | 44,934,052 | 2.70e-4 | 102 s (90 s round period) |
| points | silent winner → `proveLoss` ×3 → `timeoutReveal` | 4 | [0xCc1A…EAe0](https://sepolia.basescan.org/address/0xCc1AFe1c0C71995CE711a26d229e2EA6e917EAe0) | 77 | 91,677,830 | 5.58e-4 | 219 s (60 s reveal, 90 s loss period) |
| hashes | happy path | 4 | [0xE4d5…51b1](https://sepolia.basescan.org/address/0xE4d5069c3483f7A9895EFf33cb638AE4745F51b1) | 77 | 65,035,241 | 3.71e-4 | 62 s |
| points | happy path | 100 | [0xE695…4b74](https://sepolia.basescan.org/address/0xE69561F5188585538A6c6585c598816d0d244b74) | 1,805 | 2,107,182,442 | 1.26e-2 | 490 s |

Every run ended with a contract balance of 0: all deposits, refunds, slashed shares and the price were withdrawn.
In the stall run the silent bidder had nothing to withdraw; in the silent-winner run the winner had nothing to
withdraw (both slashed), as specified.

## Gas: testnet vs local

| function | n | Base Sepolia (avg) | local Hardhat (avg) |
|---|---|---|---|
| deploy | 4 | 4,596,855 | 4,596,903 |
| addBidder | 4 | 9,427,353 | 9,427,329 |
| submitCryptogram | 4 | 759,296 | 759,296 |
| declareWinner | 4 | 138,343 | 138,343 |
| settle | 4 | 114,864 | 114,864 |
| finalize | 4 | 77,873 | 77,873 |
| withdraw | 4 | 28,602 | 28,602 |
| deploy | 100 | 6,817,263 | 6,817,323 |
| addBidder | 100 | 9,138,483 | 9,138,497 |
| submitCryptogram | 100 | 738,061 | 738,067 |
| settle | 100 | 2,513,424 | 2,513,424 |
| addBidder (hashes) | 4 | 4,867,193 | 4,867,097 |
| submitCryptogram (hashes) | 4 | 634,100 | 634,100 |

The gas on Base Sepolia equals the local gas up to a few hundred gas, which comes from the number of zero bytes in
random proof values. Local values are from gas/nizk.md, regenerated on 2026-12-10 for the current contract (the
previous gas/nizk.md of 2026-12-08 had deploy figures about 28,400 gas higher, from an older build).

Timeout and loss functions (n = 4): `timeoutRound` 168,237 and `timeoutReveal` 168,014 (equal to eval/scaling.md),
`proveLoss` 164,650–164,662.

## Fees

- L2 gas price 0.0055–0.0063 gwei during the runs.
- A bidder paid about 1.3e-4 ETH (points version) or 8.6e-5 ETH (hashes version) for the whole auction.
- The L1 data fee on Base Sepolia was about 1e-13 ETH per bidder, i.e. negligible, because the L1 (Ethereum Sepolia)
  fees are tiny. On Base mainnet it is about 1.8e-6 ETH per bidder (eval/base-fee.md), still below one cent.

## Timing

- Transaction latency (send to receipt): median 1.7–1.8 s, at most 5.2 s over all 2,049 transactions.
- n = 4: about 2 s per round, a whole auction in about one minute.
- n = 100: 23–27 s per round, about 109 blocks per round; registration of 100 bidders in 44 s; a whole auction in
  about 8 minutes. The round time is set by the client sending 100 transactions with 8 in flight at a time, not by
  the chain (100 submissions over about 109 blocks, i.e. about one per block, far below the 120M block gas limit).
- Deadlines and timeouts worked in real time: `timeoutRound`, `proveLoss` (only after the reveal deadline) and
  `timeoutReveal` (only after the loss deadline) were accepted when expected.

## Reproduce

```sh
N=4 SCENARIO=happy npx hardhat run --network baseSepolia scripts/testnet-run.ts
N=4 SCENARIO=stall-round P_ROUND=90 npx hardhat run --network baseSepolia scripts/testnet-run.ts
N=4 SCENARIO=silent-winner P_REVEAL=60 P_LOSE=90 npx hardhat run --network baseSepolia scripts/testnet-run.ts
N=100 SCENARIO=happy CONCURRENCY=8 npx hardhat run --network baseSepolia scripts/testnet-run.ts
N=100 SCENARIO=sweep npx hardhat run --network baseSepolia scripts/testnet-run.ts   # return the bidders' ETH
```

The hashes version runs on branch `feature/gas-calldata` with the same script after applying
`eval/testnet/hashes-variant.patch` (the X columns come from `BidderAdded` events, and `submitCryptogram`,
`declareWinner`, `proveLoss` take the openings as extra arguments).
