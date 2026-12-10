# Base (OP Stack L2): fee snapshot

Read from Base mainnet (chain id 8453) at 2026-12-09T13:38:44.032Z, block 68165706, by `scripts/base-fee.ts`.

- EIP-2537 precompile G1ADD(G, G) = 2G on Base: yes
- Block gas limit: 40,000,000
- Block time over the last 1000 blocks: 0.2 s
- eth_gasPrice: 0.006001591 gwei
- L2 base fee over the last 1024 blocks (~3 min): min 0.005, median 0.005, p90 0.005040394, max 0.0051582 gwei
- L2 base fee, one block per hour over the last 7 days (168 blocks): min 0.005, median 0.005, p90 0.00992491, max 0.105991139 gwei
- GasPriceOracle: l1BaseFee 0.755243333 gwei, blobBaseFee 43539163 wei, baseFeeScalar 2269, blobBaseFeeScalar 1055762

## L1 data fee per transaction (n = 4 calldata)

| transaction | calldata bytes | L1 data fee (wei) | L1 data fee (ETH) |
|---|---|---|---|
| deploy | 21,893 | 764762865128 | 7.64762865128e-7 |
| addBidder | 23,044 | 843706345751 | 8.43706345751e-7 |
| submitCryptogram | 1,252 | 58691392246 | 5.8691392246e-8 |
| declareWinner (any small call) | 36 | 7338534776 | 7.338534776e-9 |

The L1 data fee depends on the transaction size and on the L1 base and blob fees, not on the execution gas.
