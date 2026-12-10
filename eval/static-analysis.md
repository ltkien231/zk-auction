# Static analysis and test coverage

Contracts on `master` (`Auction.sol`, `NIZK.sol`, `BLS12381.sol`), solc 0.8.28, optimizer 200 runs. Generated on 2026-12-09.

## Slither

Slither 0.11.6, all 102 detectors (`yarn slither`). 54 results, none of high impact. Each detector is assessed below.

| Detector | Impact | Count | Where | Assessment |
|---|---|---|---|---|
| `divide-before-multiply` | Medium | 1 | `timeoutSettle`: `share = deposit / total`, then `deposit - share * total` | Intended. The second expression is the remainder of the division (`deposit mod total`), which goes to the winner, so no wei is lost. |
| `uninitialized-local` | Medium | 4 | `NIZK.verify` (`sumE`, `m`, `idx`), `_endAfterTimeout` (`nBlamed`) | False positive. Solidity initializes locals to zero, and these are counters and accumulators that start at 0. |
| `timestamp` | Low | 9 | Every deadline check (`registrationDeadline`, `roundDeadline`, `revealDeadline`, `loseDeadline`, `settleDeadline`) | Accepted. The deadlines are minutes to days long. After the Merge, the block timestamp is fixed by the 12-second slot, so a proposer can shift a deadline by at most one slot. That matters only for a party that acts in the last seconds. |
| `low-level-calls` | Info | 4 | `BLS12381.add`, `scalarMul`, `msm2` (`staticcall` to the EIP-2537 precompiles); `withdraw` (`call` with value) | Required. A precompile can only be reached with a low-level call, and every result is checked. `withdraw` follows checks-effects-interactions (`owed` is zeroed before the call). Slither reports no reentrancy. |
| `assembly` | Info | 3 | The same three `BLS12381` functions | Required for the precompile calls. |
| `naming-convention` | Info | 27 | `T_j`, `X`, `R`, `S`, `Q`, `G_POINT`, parameters with a leading underscore | Intended. The names follow the paper's notation (see instructions.MD, *Notation*). |
| `too-many-digits` | Info | 3 | Curve constants (generator coordinates, group order) | Intended. These are curve constants. |
| `immutable-states` | Optimization | 2 | `purchaser`, `deposit` | Valid. Both are set only in the constructor. Making them `immutable` would save one storage read per use (about 2,100 gas in `settle`, `finalize` and the timeouts). This has not been changed, so that the gas tables stay comparable. |
| `cache-array-length` | Optimization | 1 | `settle` loop over `joinedList.length` | Valid. The saving is about 100 gas per iteration. Not changed. |

**Result:** Slither finds no vulnerability. The two optimizations are small and do not affect the gas tables.

## Test coverage

solidity-coverage 0.8.17, `yarn coverage`, measured with the contract integration tests (`test/Auction.ts`, 32 tests, all passing). The other test files run off-chain and do not touch the contracts.

| File | Statements | Branches | Functions | Lines |
|---|---|---|---|---|
| `Auction.sol` | 98.6% | 87.0% | 94.1% | 99.5% |
| `BLS12381.sol` | 94.7% | 70.0% | 100% | 96.3% |
| `NIZK.sol` | 95.7% | 83.3% | 100% | 100% |
| **All** | **97.8%** | **85.9%** | **95.5%** | **99.2%** |

The only uncovered lines are the view `submitted(j, i)`, which is never called (`Auction.sol`), and the infinity case of `BLS12381.neg`.

The uncovered branches are the failing side of `require`s that the tests do not trigger. They fall into four groups:

| Group | Branches | Why not covered |
|---|---|---|
| Calls in the wrong phase | `addBidder` after registration closed or after the end; `timeoutRegistration`/`timeoutRound`/`timeoutReveal`/`timeoutSettle` in the wrong phase or after the end; `declareWinner`/`proveLoss` after the end or after a winner; `settle` before a winner | Each is a one-line state check of the same kind as the checks that are tested (for example "Rounds not finished", "Winner already declared", "Auction already ended" in other functions). |
| Unreachable with valid inputs | `declareWinner`: "No deciding position" (j* = 0) | j* = 0 requires every bid to be 2^c − 1, which the client rejects (bids are in [1, 2^c − 2]). On-chain it only blocks a claim; the reveal timeout then handles it. |
| Failure of the environment | `withdraw`: "Withdraw failed" (the recipient rejects ETH); `G1ADD`/`G1MSM` precompile failure in `add`/`scalarMul` | A failed withdraw reverts only that call; the amount stays in `owed` (pull payments). The precompile failures are covered through `msm2` (off-curve point test). |
| Edge cases | `_endAfterTimeout` with every bidder blamed (share = 0, everything to the purchaser); `NIZK.verify` with a challenge ≥ r or a wrong number of challenges | The proof edge cases are covered off-chain by `test/nizk.test.ts` against the identical TypeScript verifier; the on-chain test covers a response ≥ r and a wrong number of branches. |

**Possible additions** (each a short test): timeouts called in the wrong phase, every bidder silent in a round (all blamed), and `withdraw` to a contract that rejects ETH.
