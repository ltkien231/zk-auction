# Sealed-Bid Reverse Auction on Ethereum

A sealed-bid reverse (procurement) auction without an auctioneer, based on the SEAL protocol
(Bag, Hao, Shahandashti, Ray, *SEAL: Sealed-Bid Auction without Auctioneers*):

- The lowest bid wins. The purchaser pays the winning bid to the winner.
- Bids stay secret: only the winning bid is revealed. Losing bids stay private as long as at least
  two bidders are honest.
- Every message is checked on-chain with a NIZK proof on BLS12-381, using the EIP-2537
  precompiles (Prague).
- Every phase has a deadline. A party that stalls is identified and loses its deposit.
- The protocol is verified symbolically in Tamarin: correctness, swap privacy of losing bids, and
  accountability. Privacy is SEAL's exclusive privacy: a coalition may learn the lowest honest bid
  (see the tests *Exclusive privacy* in `test/protocol.test.ts`).

## Protocol in brief

Each bid is an integer of c = 16 bits. The smart contract is the public bulletin board and checks
every message.

1. **Deploy.** The purchaser deploys `Auction.sol` with the whitelist of bidders, the length of each
   phase and a deposit.
2. **Registration.** Each bidder commits to every bit of its bid, publishes its AV-net keys for
   positions 0 … c with proofs of knowledge, and pays the same deposit.
3. **Rounds.** For each bit j (most significant first), every bidder submits a cryptogram with a
   1-out-of-3 proof that it is consistent with its committed bit and its race status. The sum of
   the n cryptograms gives bit j of the lowest bid.
4. **Winner claim.** A holder of the lowest bid reveals one key. If nobody claims in time, every
   loser can post a loss proof, and the bidders that did neither are slashed.
5. **Settlement and finalisation.** The purchaser pays the price, confirms delivery, and every party
   withdraws its payout (pull payments).

Each phase has a timeout that anyone may call after its deadline (`timeoutRegistration`,
`timeoutRound`, `timeoutReveal`, `timeoutSettle`). It ends the auction, slashes the parties that
stalled and refunds the others.

## Layout

| Path | Content |
|---|---|
| `contracts/Auction.sol` | Auction contract (registration, rounds, winner, settlement, timeouts) |
| `contracts/NIZK.sol`, `contracts/BLS12381.sol` | Generic on-chain proof verifier, EIP-2537 wrappers |
| `utils/` | TypeScript client: `Bidder` class, prover/verifier (`nizk.ts`), off-chain simulator |
| `test/` | Hardhat integration tests and unit tests (90 tests: 82 for the protocol, 8 for the SBRAC attack) |
| `scripts/gas-benchmark.ts` | Full auctions for several n; writes `gas/nizk.md` |
| `scripts/client-benchmark.ts` | Client computation time; writes `eval/client-time.md` |
| `scripts/cost-table.py` | Gas to ETH/USD (Ethereum and Base) and block-capacity table; writes `eval/cost.md` |
| `scripts/scaling-benchmark.ts` | Gas of the functions that grow with n, largest n under the 2^24 gas cap; writes `eval/scaling.md` |
| `scripts/base-fee.ts` | Reads Base mainnet: EIP-2537 check, L2 gas price, L1 data fee of our transactions; writes `eval/base-fee.md` |
| `contracts/SBRAC.sol`, `test/SBRAC.ts`, `utils/sbrac.ts` | Reimplementation of SBRAC from its paper (not the original code) and the attacks showing that its bit messages are not bound to the committed bid |
| `scripts/sbrac-gas.ts` | Gas of the SBRAC reimplementation on the same platform, compared with `Auction.sol`; writes `gas/sbrac.md` |
| `scripts/testnet-run.ts` | Runs real auctions on Base Sepolia; writes `eval/testnet/` (summary in `eval/testnet.md`) |
| `tamarin/auction.spthy` | Tamarin model of the reverse auction |
| `tamarin/seal_auction.spthy` | The same model for the forward auction (highest bid wins), from which the reverse one was derived |
| `tamarin/oracle.py` | Goal-ranking oracle for the Tamarin models |
| `gas/`, `eval/` | Measured results |

Branches:

- `master`: the main version. It stores the curve points in contract storage.
- `feature/gas-calldata`: an alternative version that stores only hashes and passes the points in
  calldata. It uses about 31% less gas per bidder; see `gas/comparison.md` on that branch.

## Results

| What | Result | Source |
|---|---|---|
| Gas per bidder (registration + 16 rounds) | about 21 million, independent of n | `gas/nizk.md` |
| Cost per bidder | about 30 USD on Ethereum at 1 gwei, about 0.18 USD on Base (1,400 USD/ETH) | `eval/cost.md` |
| Largest number of bidders | about 530 (deployment reaches the 2^24 gas cap first) | `eval/scaling.md` |
| Client time per bidder | about 1.1 s for the whole auction (Apple M1, one thread) | `eval/client-time.md` |
| Public testnet | full runs on Base Sepolia with n = 4 and n = 100, and both timeout scenarios | `eval/testnet.md` |
| Static analysis | Slither: no high-impact results; coverage 99.2% of lines | `eval/static-analysis.md` |

## Requirements

- Node.js 20 or later and Yarn. Hardhat runs with `hardfork: "prague"`, so the EIP-2537
  precompiles are available locally.
- Optional:
  - Python 3, for the cost table;
  - Slither, for static analysis;
  - Tamarin prover (results obtained with 1.12.0 and Maude 3.5.1), for the formal model.

## Running

```sh
yarn install
yarn compile                      # solc 0.8.28, optimizer 200 runs (needed to stay under 24 KB)
yarn test                         # all tests (about 7 minutes; the n = 100 simulator test dominates)
npx hardhat test test/Auction.ts  # contract integration tests only (about 2 minutes)
```

Evaluation:

```sh
yarn gas                          # gas of full auctions, n = 2 … 100 -> gas/nizk.md
N_LIST=2,4 yarn gas               # subset of n
yarn bench                        # client computation time, n = 4, 16, 100 -> eval/client-time.md
N_LIST=4 REPS=1 yarn bench        # quick run
yarn cost                         # ETH/USD cost from gas/nizk.md -> eval/cost.md (assumptions in the script)
yarn coverage                     # solidity-coverage on test/Auction.ts -> coverage/
yarn slither                      # Slither static analysis (run yarn compile first)
npx hardhat run scripts/scaling-benchmark.ts   # gas that grows with n -> eval/scaling.md
npx hardhat run scripts/base-fee.ts            # Base mainnet fees (read-only) -> eval/base-fee.md
```

## Base Sepolia (public testnet)

Put the accounts in `.env` (git-ignored):

```sh
MNEMONIC="twelve words ..."   # account 0 = purchaser, accounts 1..100 = bidders
# BASE_SEPOLIA_RPC=...        # optional, default https://sepolia.base.org
```

Account 0 needs testnet ETH; the script tops up the bidders from it.

```sh
N=4 SCENARIO=happy npx hardhat run --network baseSepolia scripts/testnet-run.ts
N=4 SCENARIO=stall-round P_ROUND=90 npx hardhat run --network baseSepolia scripts/testnet-run.ts
N=4 SCENARIO=silent-winner P_REVEAL=60 P_LOSE=90 npx hardhat run --network baseSepolia scripts/testnet-run.ts
N=100 SCENARIO=happy CONCURRENCY=8 npx hardhat run --network baseSepolia scripts/testnet-run.ts
N=100 SCENARIO=sweep npx hardhat run --network baseSepolia scripts/testnet-run.ts   # return the bidders' ETH
```

Results of the runs of 2026-12-10 (contract addresses, gas, fees, timing) are in `eval/testnet.md`.
The hash version runs on branch `feature/gas-calldata` with `eval/testnet/hashes-variant.patch`
applied to the script.

## Tamarin

The model covers the protocol, not the Solidity code: 4 bidders (2 honest, 2 dishonest), 3-bit bids.
One file has three variants:

| Variant | Flags | What it checks | Result |
|---|---|---|---|
| correctness | (none) | price = minimum committed bid, only a holder of it can claim, completeness, bids fixed | 42/42 lemmas verified, about 13 min |
| accountability | `-D=ACCOUNT` | every stall is attributed to a dishonest bidder; π_lose | 55/55 lemmas verified, about 23 min |
| control without π_lose | `-D=ACCOUNT -D=NO_LOSE --prove=exec_no_lose_honest_blamed` | silent winner, honest loser blamed (counterexample to `honest_never_blamed`) | trace found, 157 steps, about 5 min |
| privacy | `--diff -D=PRIVACY --prove=Observational_equivalence` | swapping 2 honest losing bids is not observable | verified, about 75 s |
| privacy, more swaps | add `-D=SWAP_SAME`, `-D=SWAP_LATE` or `-D=SWAP_PREFIX` | same, other pairs of drop-out rounds (with the default: all pairs for 3-bit bids) | verified, about 60 s each |
| collusion bound | `--diff -D=PRIVACY -D=ONE_HONEST` | 1 honest bidder | attack found in 8 steps (bound is tight) |
| control | `--diff -D=PRIVACY -D=ONE_HONEST -D=NO_CANCEL` | same, without the AV-net cancellation rule | verified |

Always run Tamarin with resource limits: an unbounded run can freeze the machine. Prove one lemma
per run. This template proves one lemma with a 5-minute timeout, at low priority, on at most 4 cores
and 8 GB of RAM:

```sh
perl -e 'alarm shift; exec @ARGV' 300 nice -n 10 \
  tamarin-prover +RTS -N4 -M8G -RTS --derivcheck-timeout=1 \
  --heuristic=o --oraclename=tamarin/oracle.py \
  --prove=lower_1 tamarin/auction.spthy > tamarin.log 2>&1; echo rc=$?
```

Exit code 142 means the timeout was hit. To run two lemmas in parallel, give each `+RTS -N2 -M4G`.

Heuristic per lemma:

- Default heuristic (drop `--heuristic=o --oraclename=…`): `tally_all` and `executable`; with
  `-D=ACCOUNT` also `exec_*`, `honest_never_blamed`, `round_stall_attributable`, `stuck_is_real`,
  `lose_sound`, `reveal_stall_attributable`; and every privacy run.
- Oracle (`--heuristic=o --oraclename=tamarin/oracle.py`): all other lemmas.
- Longest runs: `exec_reveal_stall` (about 9 min) and `stuck_is_real` (about 3.5 min); give them a
  longer timeout.
