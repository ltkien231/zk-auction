# Sealed-Bid Auction on Blockchain (SEAL-based)

## Overview

Implementation of a smart-contract-based, privacy-preserving sealed-bid auction based on the **SEAL** paper (Bag, Hao, Shahandashti, Ray — *SEAL: Sealed-Bid Auction without Auctioneers*, IEEE TDSC), using **BLS12-381 elliptic curve cryptography** via EIP-2537 precompiles (available since the Ethereum Prague upgrade, May 2025).

The project previously followed SBRAC. It switched to SEAL because SBRAC does not link the per-bit AV-net cryptograms to the committed bid, so a bidder can submit inconsistent bits and break the auction without being identified. SEAL commits every bit and proves, every round, that each cryptogram is consistent with the commitment and with the bidder's race status.

**Roadmap:**

1. **Forward auction (max) — done:** the highest bid wins (first-price), exactly as in SEAL. The Tamarin model verifies this version.
2. **Current — reverse auction (min):** the lowest bid wins. Implemented in the contract and the TypeScript client (Step 8, see *Reverse Auction (min)*). The Tamarin model `tamarin/auction.spthy` is the reverse version; the forward model is kept as `tamarin/seal_auction.spthy`.

**Formal verification:** a symbolic Tamarin model in `tamarin/auction.spthy` (reverse) and `tamarin/seal_auction.spthy` (forward); see *Tamarin Model*.

**Auction type (current code):**

- Reverse auction: the lowest bid wins (procurement)
- The purchaser buys an item or service; bidders are suppliers; the purchaser pays the winning (lowest) bid to the winner
- Sealed-bid: bid values remain private; only the winning bid is revealed

---

## Design Decision: Stage 2 Only

SEAL runs two stages: Stage 1 (MSB up to the junction, 1-out-of-2 proof) and Stage 2 (after the junction, 1-out-of-3 proof). **This implementation uses only Stage 2 for every bit.**

- Stage 1 is a special case of Stage 2. Introduce a virtual deciding position `j = 0` where every bidder has `d_i0 = 1` (everyone is in the race at the start). Then `d_ij = p_ij ∧ d_i(←j) = p_ij` until the first real deciding position, which is exactly Stage 1.
- Benefit: one cryptogram format, one proof type, one verifier, and no junction/stage-transition state in the contract.
- Cost: the first `τ` bits use the 1-out-of-3 proof instead of the cheaper 1-out-of-2 proof (about +16 exponentiations and +13 elements per bit, per bidder). Security is unchanged.

---

## Design Goals

1. **Decentralization:** no trusted auctioneer; the smart contract acts as the public bulletin board and enforces the rules.
2. **Bid confidentiality:** every bid bit is committed with a perfectly binding, computationally hiding (DDH) commitment `ε_ij`.
3. **Privacy of losing bids (exclusive-privacy):** a colluding set `C` learns nothing beyond its own bids, the winning bid, and `max` of the honest bids. This requires at least 2 honest bidders, i.e. at most `n − 2` colluders.
4. **Correctness enforced every round:** each cryptogram `b_ij` is proven by NIZK to encode `d_ij = p_ij ∧ d_i(←j)`, linked to `ε_ij` and to the bidder's cryptogram at the previous deciding position.
5. **Identifiable misbehaviour:** an invalid proof or a missing submission identifies the bidder at fault, so the deposit can punish that bidder.
6. **Public verifiability:** all data is on-chain; anyone can verify every proof.
7. **Fairness:** binding commitments make it impossible to change a bid after registration, including raising it after losing.
8. **Non-repudiation:** immutable on-chain records.

---

## Notation (SEAL paper names)

Code identifiers follow the paper's symbols, e.g. `epsilon`, `alpha`, `beta`, `x`, `r`, `X`, `R`, `Y`, `b`, `d`, `T`, `p`. The Solidity constant `BIT_LENGTH` stands for `c`.

| Symbol | Meaning |
|---|---|
| `n` | number of bidders |
| `c` | bid bit-length (`BIT_LENGTH = 16`) |
| `V_i` | bidder `i`, `i ∈ [1, n]` (order = registration order) |
| `p_i` | bid of `V_i`; `p_ij` its `j`-th bit, `j ∈ [1, c]`, `j = 1` is the MSB |
| `ε_ij` | commitment to bit `p_ij` |
| `α_ij, β_ij` | commitment randomness |
| `x_ij, r_ij` | AV-net secret keys of `V_i` for position `j` |
| `X_ij, R_ij` | AV-net public keys: `X_ij = x_ij·G`, `R_ij = r_ij·G` |
| `Y_ij` | AV-net tally key: `Y_ij = Σ_{k<i} X_kj − Σ_{k>i} X_kj` |
| `d_ij` | bit actually submitted. Forward: `d_ij = p_ij ∧ d_i(←j)`, `d_i0 = 1`. Reverse (current code): `d_ij = p_ij ∨ d_i(←j)`, `d_i0 = 0`, i.e. 0 iff still in the race with bit 0 |
| `b_ij` | cryptogram encoding `d_ij` |
| `T_j` | `j`-th bit of the winning bid. Forward: `T_j = OR_i d_ij`, deciding iff `T_j = 1`. Reverse: `T_j = AND_i d_ij`, deciding iff `T_j = 0` |
| `←j` | latest deciding position before `j` (forward: largest `k < j` with `T_k = 1`; reverse: with `T_k = 0`; `k = 0` if none) |
| `j*` | last deciding position overall |
| `τ` | Stage 1 length in SEAL (cost analysis only) |

**Additive notation.** The paper is written multiplicatively; on BLS12-381 G1 we use additive notation:

| Paper (multiplicative) | This project (additive) |
|---|---|
| `g^a` | `a·G` |
| `A · B` | `A + B` |
| `A / B` | `A − B` |
| `A^a` | `a·A` |
| `∏ … = 1` | `Σ … = O` (point at infinity) |

---

## Cryptographic Primitives

| Primitive | Purpose |
|---|---|
| **Bit commitment** `ε_ij = (E_ij, A_ij, B_ij) = ((α_ij·β_ij + p_ij)·G, α_ij·G, β_ij·G)` | Commit to each bid bit; perfectly binding, hiding under DDH |
| **Modified AV-net** (two keys `x_ij, r_ij` per bit) | Compute `OR_i d_ij` per bit without revealing individual bits |
| **NIZK (Fiat-Shamir)**: Schnorr, Chaum-Pedersen, CDS OR-composition | Prove key knowledge, bit-ness of `ε_ij`, and correct cryptograms |

**Curve: BLS12-381 (G1 group)**

- 128-bit security level; IETF-standardized (RFC 9380)
- Used in Ethereum's consensus layer (beacon chain validator signatures)
- EVM-native since Prague (EIP-2537): `G1ADD` (0x0b, 375 gas), `G1MSM` (0x0c, 12 000 gas/pair)

**Group parameters:**

- `G`: standard BLS12-381 G1 generator point (the only generator SEAL needs; the SBRAC second generator `H` is no longer used)
- `Fr`: scalar field (~255-bit prime order `r`, the group order). Not to be confused with the AV-net key `r_ij`.
- `c = 16`: bid bit-length
- `n = 4`: number of bidders (configurable via whitelist)

**Point encoding (EIP-2537):**
Each G1 point is 128 bytes: two Fp coordinates, each encoded as 64 bytes (`16 zero bytes || 48-byte big-endian Fp value`). Stored in Solidity as `struct G1Point { bytes32 x_a; bytes32 x_b; bytes32 y_a; bytes32 y_b; }`.

---

## Cryptograms

For each position `j ∈ [1, c]`, `V_i` submits:

- `d_ij = 1`: `b_ij = x_ij·R_ij` (= `x_ij·r_ij·G`, the "1-cryptogram")
- `d_ij = 0`: `b_ij = x_ij·Y_ij` (the "0-cryptogram")

Then `Σ_i b_ij = O` if and only if every `d_ij = 0`, because the `x_ij·Y_ij` terms cancel. So `T_j = 0` if the sum is `O` and `T_j = 1` otherwise.

Why `x_ij·R_ij` and not `r_ij·Y_ij`:

- Every branch of the proof has the same witness `x_ij`.
- A bidder cannot make a 1-cryptogram equal a 0-cryptogram, because that requires the discrete log of `Y_ij`.

**Virtual position `j = 0`:** each `V_i` publishes `X_i0`, `R_i0`, and the 1-cryptogram `b_i0 = x_i0·R_i0`, so `d_i0 = 1` and `T_0 = 1` by definition. This position is never summed; it exists only as the first `←j` reference.

This section uses the forward naming. In the reverse auction (current code) the names swap: `x_ij·R_ij` is the 0-cryptogram, `x_ij·Y_ij` the 1-cryptogram, `d_i0 = 0`, `T_0 = 0`; see *Reverse Auction (min)*.

---

## NIZK Proofs

Implemented in `contracts/NIZK.sol` (verifier), `utils/nizk.ts` (prover + identical verifier), and the statement builders `_keyBranches` / `_bitBranches` / `_roundBranches` in `Auction.sol` (mirrored by `keyBranches` / `bitBranches` / `roundBranches` in `nizk.ts`). Branch order, equation order and hash encoding must stay identical on both sides.

**Generic format.** Every proof is an OR (CDS) of branches; each branch is an AND of equations `pub = w·base` over the branch's witnesses. A proof is `{ e: uint256[], z: uint256[][] }`: one challenge per branch and one response per witness of that branch. The verifier recomputes each first message `t = z·base − e·pub` (one 2-term G1MSM, which also subgroup-checks both points) and accepts iff all scalars are `< r` and

`Σ_b e[b] ≡ uint256(keccak256(abi.encode(tag, chainid, address(this), bidder, j, aux, [base, pub]…, [t]…))) mod r`.

- `tag` = `keccak256("KEY" | "BIT" | "ROUND")`; `bidder` = `msg.sender` (the index `i` is not known before registration executes); `aux` = `←j` for round proofs, 0 otherwise.
- The context binds each proof to one chain, one contract, one bidder, one position and one proof type, so it cannot be replayed.
- In the prover, simulated branches use uniformly random `e` and `z`. Multiplications by public scalars use noble's variable-time `multiplyUnsafe`; nonces and witnesses use constant-time `multiply`.

### π_key: Schnorr PoK (registration)

For each `j ∈ [0, c]`, one AND proof with witnesses `(x_ij, r_ij)`: `X_ij = x_ij·G ∧ R_ij = r_ij·G`. For `j = 0` it has a third equation, `b_i0 = x_i0·R_i0`, which is π_0 (below), so there is no separate π_0 proof.

### π_bit: `ε_ij` encodes a bit (registration), 1-out-of-2 CDS

- bit 0: `A_ij = α_ij·G ∧ E_ij = α_ij·B_ij`
- bit 1: `A_ij = α_ij·G ∧ E_ij − G = α_ij·B_ij`

### π_0: virtual 1-cryptogram (registration), Chaum-Pedersen

`X_i0 = x_i0·G ∧ b_i0 = x_i0·R_i0`, merged into π_key at `j = 0`.

### π_ij: cryptogram correctness (every round), 1-out-of-3 CDS

Let `← = ←j`. Each branch is an AND of Chaum-Pedersen statements sharing one challenge. A shared witness uses one response.

| Branch | Meaning | current `b_ij` | previous `b_i←` | `ε_ij` |
|---|---|---|---|---|
| 1 | in race, `p = 1` → `d = 1` | `X_ij = x_ij·G ∧ b_ij = x_ij·R_ij` | `X_i← = x_i←·G ∧ b_i← = x_i←·R_i←` | bit 1 |
| 2 | in race, `p = 0` → `d = 0` | `X_ij = x_ij·G ∧ b_ij = x_ij·Y_ij` | `X_i← = x_i←·G ∧ b_i← = x_i←·R_i←` | bit 0 |
| 3 | already lost → `d = 0` | `X_ij = x_ij·G ∧ b_ij = x_ij·Y_ij` | `X_i← = x_i←·G ∧ b_i← = x_i←·Y_i←` | not checked |

This forces exactly `d_ij = p_ij ∧ d_i(←j)` (forward auction). In the reverse auction (current code) the `ε_ij` column of branches 1 and 2 is swapped (branch 1: bit 0, `b_ij = x_ij·R_ij`; branch 2: bit 1, `b_ij = x_ij·Y_ij`), which forces `d_ij = p_ij ∨ d_i(←j)`; see *Reverse Auction (min)*. How the implementation meets the requirements:

- `←j` is the contract's `lastDeciding`, never taken from input; it is also hashed as `aux`.
- `Y_ij` is computed by the contract, never taken from input: `Y_ij = Q_ij − S_j` (see Implementation Notes).
- `ε_ij` is passed in calldata and must match `epsilonHash[i][j]` stored at registration.
- Every statement point passes through G1MSM, which checks it is on the curve and in the subgroup. Keys `X_ij`, `R_ij` and `b_i0` are rejected if they are `O`.

### π_lose: loss at `j*` (reveal phase, E2), Chaum-Pedersen

`X_ij* = x_ij*·G ∧ b_ij* = x_ij*·Y_ij*` with `j* = lastDeciding`, witness `x_ij*`: `b_ij*` is `x·Y` (forward: the 0-cryptogram, `d_ij* = 0`; reverse: the 1-cryptogram, `d_ij* = 1`). The winner holds `x·R` at `j*` and cannot prove it (that would need the discrete log of `Y_ij*`). Tag `LOSE`, `j = j*`, `aux = 0`; `Y_ij*` and `b_ij*` come from the contract. It reveals only "not a winner".

---

## Protocol Phases

### Phase 1: Deploy Contract

- The purchaser deploys `Auction.sol` with the bidder whitelist, the phase lengths `Periods { registration, round, reveal, lose, settle }` (seconds) and a required ETH deposit. The tests use 15 minutes for every phase; a deployment needs different lengths per phase (registration involves people, rounds and reveal only an online client, settle may need time to arrange the payment). The constructor rejects a whitelist with the zero address, a duplicate, or the purchaser (a duplicate or zero entry would make `n` unreachable and lock the deposits). `G` is the standard generator, hardcoded in `BLS12381.generator()` (not a constructor argument, so the purchaser cannot choose it and no storage read is needed).

### Phase 2: Register Bidders (`addBidder`)

Each whitelisted bidder `V_i` submits, in one transaction:

- `ε_ij` and `π_bit` for `j ∈ [1, c]` (commits the whole bid)
- `X_ij, R_ij` and `π_key` for `j ∈ [0, c]` (all AV-net keys are published up front, so each bit then needs only one round)
- `b_i0` (proven by π_key at `j = 0`)
- a deposit equal to the purchaser's

Call: `addBidder(ε[c], X[c+1], R[c+1], b0, keyProofs[c+1], bitProofs[c])`. Every proof is verified before anything is stored.

Deadline: `registrationDeadline = deploy time + registration`. If fewer than `n` bidders registered by then, anyone can call `timeoutRegistration()`: everyone is refunded and the auction ends (nobody is blamed).

Once submitted, a bid cannot be changed or withdrawn. Bids must be in `[1, 2^c − 1]`: a winning bid of 0 has no real deciding position, so every bidder could claim the win.

### Phase 3: Compute Winning Price (`submitCryptogram`)

- Runs bit by bit from MSB (`j = 1`) to LSB (`j = c`), one round per bit.
- In round `j`, every bidder computes `Y_ij`, `d_ij = p_ij ∨ d_i(←j)` (reverse), `b_ij`, and `π_ij`, and calls `submitCryptogram(j, b_ij, ε_ij, π_ij)`. The contract checks `ε_ij` against its hash and verifies `π_ij` against its own `Y_ij`, `Y_i←`, `X`, `R` and `b_i←`.
- Once all `n` bidders have submitted for position `j`, the contract sums `Σ_i b_ij`:
  - Sum `== O` (every bidder submitted `x·Y`): `T_j = 1` (reverse; forward: `T_j = 0`)
  - Sum `!= O`: `T_j = 0`, and position `j` becomes the new `←` for later rounds (reverse; forward: `T_j = 1`).
- After all `c` bits, `winningPrice` is assembled from `T_1 … T_c` (MSB-first).
- A loser keeps submitting `x·Y` (branch 3), so nobody learns when they lost.
- Deadlines: round `j` gets `roundDeadline = now + round` when it opens (round 1: when the `n`-th bidder registers; round `j`: when round `j − 1` closes). Deadlines do not add up: a round closes as soon as all `n` bidders submitted. Late submissions are rejected. After the deadline anyone can call `timeoutRound()` (E1): every bidder without a submission for the current round (`lastRound[i] < j`) is slashed, the others are refunded, the auction ends.

### Phase 4: Declare Winner (`declareWinner`)

- The winner `V_w` is the bidder with `d_wj* = 1` at the last deciding position `j*` (reverse: the lowest bidder, still in the race with bit 0 at `j*`).
- `V_w` reveals `r_wj*`. The contract checks `R_wj* == r_wj*·G` and `b_wj* == r_wj*·X_wj*`, which proves that `b_wj*` is `x·R` (reverse: the 0-cryptogram).
- Deadline: when round `c` closes, `revealDeadline = now + reveal` and `loseDeadline = revealDeadline + lose`. `declareWinner` is accepted until `revealDeadline`.
- Two-stage reveal (E2, E3): only if nobody revealed by `revealDeadline`, the loss window opens. Until `loseDeadline` every loser posts π_lose (`proveLoss`). Then anyone can call `timeoutReveal()`: every bidder that did not prove a loss is slashed (by `not_all_lost` this includes the bidder holding the winning bid), the others are refunded, the auction ends. If the winner reveals in time, losers never pay for π_lose.
- Tie: if more than one bidder has `d_ij* = 1` (equal winning bids), the first valid `declareWinner` transaction wins. Later claims are rejected (`winner` already set).
  - Only bidders that are actually tied can claim: the check uses the caller's own `R_ij*`, `X_ij*`, `b_ij*`, so copying another bidder's `r_wj*` from the mempool does not work. Among tied bidders, the order is decided by transaction ordering (gas price / MEV).

### Phase 5: Settlement (`settle`)

- The purchaser pays `winningPrice` into the contract, before `settleDeadline = declareWinner time + settle`. The contract holds it until `finalize`.
- The losing bidders' deposits are credited (collected with `withdraw`).
- If the purchaser does not pay in time, anyone can call `timeoutSettle()`: the purchaser's deposit is split equally among the bidders (remainder to the winner), every bidder gets its own deposit back, the auction ends.

### Phase 6: Finalize (`finalize`)

- The purchaser calls `finalize` after the winner has delivered (as in SBRAC). No deadline: delivery is off-chain and the purchaser confirms it.
- The contract credits the winner `winningPrice` plus its deposit, and the purchaser its deposit.

### Payouts and slashing

- All payouts are credited to `owed[address]` and collected with `withdraw()` (pull payments). A recipient that rejects ETH therefore cannot block `settle`, `finalize` or a timeout.
- Slashed deposits are split equally among the registered bidders that are not blamed; the remainder (all of it if every bidder is blamed) goes to the purchaser. A purchaser colluding with a staller thus gains nothing from aborting the auction. Splitting among the other participants follows SBRAC. This is policy, not covered by Tamarin.

---

## Project Structure

```
contracts/
  BLS12381.sol         # Library: G1ADD, G1MSM (1 and 2 terms), negation, generator G (EIP-2537)
  NIZK.sol             # Generic OR-of-AND discrete-log proof verifier (Fiat-Shamir)
  Auction.sol          # Main auction contract + proof statement builders

utils/
  constants.ts         # Curve params: G_POINT, G_ZERO, Fr, Fp, BIT_LENGTH (c), N (n in tests)
  math.ts              # EC operations: scalarMul, pointAdd/Sub, pointToViem/viemToPoint helpers
  protocol.ts          # Pure protocol functions (no mutation): createBidder, computeRound, tally, ...
  nizk.ts              # Generic prover/verifier + statement builders (mirror NIZK.sol / Auction.sol)
  bidder.ts            # Bidder class: stateful client wrapper (owns d and b history, generates proofs)
  simulator.ts         # Off-chain auction simulator built on Bidder; verifies every proof (runAuction)
  index.ts             # Re-exports

scripts/
  gas-benchmark.ts     # `yarn gas`: full auctions for several n, writes gas/nizk.md
  client-benchmark.ts  # `yarn bench`: client computation time, writes eval/client-time.md
  cost-table.py        # `yarn cost`: gas to ETH/USD on Ethereum (1 gwei) and Base, writes eval/cost.md
  scaling-benchmark.ts # gas of deploy, settle and the timeouts vs n; largest n under 2^24, writes eval/scaling.md
  base-fee.ts          # read-only Base mainnet: EIP-2537 check, L2 price, L1 data fee, writes eval/base-fee.md
  testnet-run.ts       # real auctions on Base Sepolia (happy, stall-round, silent-winner, sweep), writes eval/testnet/

gas/
  baseline.md          # Step 5: gas without NIZK
  nizk.md              # Step 6: gas with NIZK verification

eval/
  client-time.md       # client proving/verification times
  cost.md              # cost in ETH/USD, Ethereum and Base
  scaling.md           # O(n) transactions and the bidder limit (about 530)
  base-fee.md          # Base mainnet fee snapshot
  static-analysis.md   # Slither results and test coverage
  testnet.md           # summary of the Base Sepolia runs (Step 9); per-run details in eval/testnet/

tamarin/
  auction.spthy        # Symbolic model, reverse auction (min): correctness, privacy, accountability
  seal_auction.spthy   # The same model for the forward auction (max), as in SEAL
  oracle.py            # Goal-ranking oracle for both models (--heuristic=o)

test/
  Auction.ts           # Integration tests (full 6-phase auction flow, ties, misuse)
  protocol.test.ts     # Simulator vs min(bids), primitives, edge cases
  nizk.test.ts         # Proof completeness and soundness (cheating cases per branch, replay, tampering)
  bidder.test.ts       # Bidder class through viem encoding, misuse
  math.test.ts         # Unit tests: bit helpers, EC roundtrip
```

---

## Bidder Off-Chain Computation (`Bidder` class)

Each bidder instantiates a `Bidder(p, c)`, calls `setContext({ chainId, contract, bidder })` before generating proofs, and calls `setIndex(i)` with the index assigned by the contract (`bidderIndex`). Per round it calls `round(j, Xj, Xp, T)` with `Xj = getXColumn(j)`, `Xp = getXColumn(lastDeciding)` and `T = getT()`; it checks that both columns contain its own keys. The class:

1. Splits `p` into bits `p_i1 … p_ic` (MSB-first).
2. For each `j ∈ [1, c]`: samples `α_ij, β_ij` and computes `ε_ij` and `π_bit`.
3. For each `j ∈ [0, c]`: samples `x_ij, r_ij` and computes `X_ij, R_ij` and `π_key`.
4. Computes `b_i0 = x_i0·R_i0` (proven inside π_key at `j = 0`).
5. After all bidders have joined, fetches all `X_kj` and computes `Y_ij = Σ_{k<i} X_kj − Σ_{k>i} X_kj`.
6. In round `j`: reads `T_1 … T_{j−1}` from the contract to get `←j` and `d_i(←j)`, then computes `d_ij`, `b_ij`, and `π_ij`.
7. If it is the winner (`d_ij* = 1`), reveals `r_ij*` in `declareWinner` before `revealDeadline`.
8. If nobody revealed by `revealDeadline` and it lost, posts `proveLoss(jStar, getXColumn(jStar))` before `loseDeadline` (throws for a winner).

---

## Key Invariants

- All scalars are elements of Fr (mod `r`, ~255-bit).
- Bids satisfy `1 ≤ p_i ≤ 2^c − 2` (reverse: a winning bid of `2^c − 1` has no deciding position; the forward auction used `[1, 2^c − 1]`).
- Identity element (point at infinity) = `G1.Point.ZERO`; represented as `(0,0,0,0)` in the contract.
- AV-net correctness: `Σ_i x_ij·Y_ij = O`, so `Σ_i b_ij = O` iff all `d_ij = 0`.
- `d_ij = p_ij ∨ d_i(←j)` with `d_i0 = 0` (reverse; forward: `p_ij ∧ d_i(←j)` with `d_i0 = 1`).
- Bidder index `i` (registration order) is fixed after Phase 2; `Y_ij` depends on it.
- `n` (number of bidders) must match `whitelist.length` passed to the constructor.
- Bit ordering: MSB-first (`j = 1` is the MSB; the winning bits `T` are stored MSB-first).
- `intToBits`/`bitsToInt` in `math.ts` use LSB-first order (only used in unit tests, not in the auction protocol).

---

## Viem / Contract Interface Notes

- G1 points passed to the contract are objects `{ x_a, x_b, y_a, y_b }` with `bytes32` hex strings.
- **Mapping auto-getters** return a **flat array** `[x_a, x_b, y_a, y_b]`; access by index, not by name.
- **Explicit function returns** return **named objects** `{ x_a, x_b, y_a, y_b }`.
- `viemToPoint()` handles both formats transparently.

---

## Implementation Notes

- NIZK is implemented: proofs are generated in `utils/bidder.ts` and verified on-chain (`NIZK.sol`) and off-chain in the simulator.
- Round gating is enforced in `submitCryptogram`: rounds run in order `j = 1 … c`, each bidder submits once per round, and round 1 opens only after all `n` bidders registered.
- On-chain storage: `X_ij`, `R_ij`, `b_ij` are stored; `ε_ij` is stored only as `epsilonHash[i][j] = keccak256(abi.encode(ε_ij))` and passed again in calldata with each round proof.
- `Y_ij` in O(1): computing it from all `X_kj` costs O(n) storage reads per submission. Instead, at registration the contract stores `Q_ij = 2·P_ij + X_ij` (`P_ij` = column sum of earlier registrants) and keeps the column sum `S_j`; then `Y_ij = Q_ij − S_j` (`getY(i, j)`).
- The Solidity optimizer is enabled (200 runs); without it `Auction` exceeds the 24 KB contract size limit (EIP-170).
- Double submission is blocked with `lastRound[i]` (latest round bidder `i` submitted; rounds only increase). After round 1 each write overwrites a non-zero slot (5k gas instead of 22.1k for a fresh `submitted[j][i]` slot). `submitted(j, i)` is a view over it.
- The contract stores `T` with `T[0] = 1` (`getT()`), which is the format `Bidder.round` expects.
- `BIT_LENGTH = 16` is a compile-time constant in Solidity.
- Hardhat is configured with `hardfork: "prague"` so the local test node exposes the EIP-2537 precompiles.
- Network `baseSepolia` (chain id 84532, `https://sepolia.base.org` or `BASE_SEPOLIA_RPC`): accounts from `MNEMONIC` in `.env` (101 HD accounts, account 0 = purchaser), or from `PRIVATE_KEY`. `.env` is git-ignored and loaded with `process.loadEnvFile`.
- `@noble/curves` v2.x API: use `G1.Point` (not `G1.ProjectivePoint`), `G1.Point.ZERO` for identity, `utils.randomSecretKey()` for random scalars.

---

## Implementation Plan

Build one phase at a time. Each phase adds the contract function, the client code and an integration test together. Do not build the whole system at once, and do not build the contract before the client: the contract only sums cryptograms, so it cannot be tested without client-generated data.

### Step 0: Off-chain simulator (TypeScript only, no contract) — done

- A pure-function implementation of the full protocol: `ε_ij`, keys for `j ∈ [0, c]`, `Y_ij`, `d_ij`, `b_ij`, sums, `T_j`, `←j`, and the winner reveal.
- Test it against plain `max(bids)` on random bids and on edge cases: ties, bid = `2^c − 1`, bidders sharing a bit prefix, `n = 2`.
- This validates the SEAL logic before any Solidity is written. Later it serves as the reference oracle for integration tests and the place where the NIZK prover code plugs in.

### Steps 1–4: One protocol phase per step (contract + client + integration test) — done

1. Deploy + `addBidder`: register `ε_ij`, `X_ij`, `R_ij`, `b_i0`.
   - Decided: store `X_ij`, `R_ij`, `b_ij` (needed for `Y_ij`, the winner check, and later proofs), and store `ε_ij` only as a keccak hash. Storing all 83 points per bidder (`c = 16`) would cost roughly 7M gas.
2. `submitCryptogram`: compute `T_j` and track `←j` on-chain. Also fix the round-gating and double-submit TODOs here.
3. `declareWinner`: verify the reveal of `r_wj*`; a tie goes to the first valid claim.
4. `settle` / `finalize`: mostly reused from the SBRAC code.

Code to reuse: `BLS12381.sol`, `math.ts`, `constants.ts` (drop `H`), and the Hardhat test setup.

### Step 5: Gas report — done

Run `yarn gas` (`scripts/gas-benchmark.ts`); results in `gas/baseline.md` for n ∈ {2, 4, 8, 16, 32, 64, 100}, c = 16. Set `N_LIST=2,4` to run a subset.

Measure the system without proofs as a baseline.

### Step 6: NIZK — done

See *NIZK Proofs* and Implementation Notes. Gas with proofs is in `gas/nizk.md`.

Add one proof type at a time: `π_key`, then `π_bit` and `π_0`, then `π_ij`. Write negative (soundness) tests alongside each one.

### Step 7: Tamarin model — done

See *Tamarin Model* below, sub-steps T1–T6, and *Summary of results (T6)* there. Step 7 found two protocol extensions (π_lose and deadlines with slashing); both are implemented, see *Protocol extensions (E1–E3)*.

### Step 8: Reverse auction (min) — done

Contract and TypeScript client switched to the reverse auction; see *Reverse Auction (min)*. The Tamarin model was switched too and every result was proved again; see *Tamarin model of the reverse auction*.

### Step 9: Evaluation and public testnet — done

- Cost on Ethereum (1 gwei) and Base (`eval/cost.md`, `eval/base-fee.md`), bidder limit about 530 from the O(n) transactions (`eval/scaling.md`), client times, Slither and coverage.
- Runs on Base Sepolia (2026-12-10, `scripts/testnet-run.ts`, `eval/testnet.md`): points version n = 4 (normal flow, `timeoutRound`, silent winner with π_lose and `timeoutReveal`) and n = 100, hash version n = 4. Gas equals the local gas up to a few hundred gas; every run ended with a contract balance of 0.

---

## Tamarin Model (`tamarin/auction.spthy`)

This section describes the model as built for the forward auction (max), now kept as `tamarin/seal_auction.spthy`. `tamarin/auction.spthy` is the same model for the reverse auction (min), obtained by swapping `bit0` and `bit1`; see *Reverse Auction (min)*, *Tamarin model of the reverse auction*. All runs, limits and heuristics below apply to both files.

Symbolic verification of the **protocol** as specified in this file (forward auction, Stage 2 only, virtual position `j = 0`). It does not model the smart contract, the Solidity code or the curve arithmetic. Three properties are in scope:

1. **Correctness:** the published price is the maximum committed bid, and only a bidder holding that bid can claim the win.
2. **Privacy of losing bids:** an observational-equivalence (diff) property.
3. **Accountability:** a dishonest bidder can neither make the price wrong nor stall the auction without being identified.

### What is modelled: the protocol, not the contract

SEAL assumes a public, authenticated, append-only **bulletin board** that anyone can verify. Tamarin models only that:

- Bidders post to a public channel, tagged with their identity.
- A **public verifier** rule does the work. It checks each proof against data already on the board, computes `T_j`, `←j` and the price, and records the results as action facts. The adversary sees everything posted and controls message order.

Not modelled. These are contract policy built on top of the protocol:

- Deposits, `settle` and `finalize`.
- Gas, storage layout (Q/S, ε stored as a hash), reverts, transaction ordering.
- Deadlines and slashing.
- The "first valid claim wins" tie rule.

Instead, the verifier ignores invalid messages, and the winner lemma covers every valid claimant.

### Bounds

- **n = 4:** honest bidders `B1`, `B2` (`H1`, `H2`) and dishonest bidders `B3`, `B4` (`D1`, `D2`), whose keys, bits and messages come from the adversary. This is the maximum collusion `n − 2` that SEAL allows. The `ONE_HONEST` privacy variant replaces `H2` with a third colluder `D3`.
- **c = 3 from T3 on** (T1–T2 used `c = 4`): positions 0 to 3, so bids are in `[1, 7]`.
  - With two dishonest bidders, the tally lemmas did not finish at `c = 4`; `c = 3` was the planned first fallback. `n = 4` and the `n − 2` collusion bound are kept.
  - The bidder and verifier rules are generic in the position, using persistent `Succ(j, j')` facts over the constants `'0' … '3'`, so they are not written out per position.
  - Further fallback if needed: reduce to `n = 3` (one colluder).
- **Bits:** the nullary public functions `bit0` and `bit1`, because Tamarin reserves the name `one`. Below, `'zero'` and `'one'` mean `bit0` and `bit1`.
- **Names:** in rules, bidders and positions are public names (`$V`, `$j`). With untyped variables in published messages, Tamarin had to treat them as arbitrary terms (11 partial deconstructions).

### Abstractions (equational theory)

Tamarin's Diffie-Hellman builtin has no point addition with cancellation, so the AV-net sum cannot be modelled directly. The AV-net algebra (`Σ x_ij·Y_ij = O`) is covered by the TypeScript tests. Tamarin uses these abstractions (model of T3):

| Object | Term / rule | How it is checked |
|---|---|---|
| Commitment `ε_ij` | `com(p, alpha)` | no destructor, so it is binding and hiding |
| Cryptogram `b_ij` | `cg(d, x, r)` | opaque |
| `d = p ∧ s` (honest bidder) | `and2(p, s)` (private) | `and2(bit1, y) = y`, `and2(bit0, y) = bit0` |
| π_key, π_0 (registration, `j = 0`) | proof term `zkKey(V, x0, r0)` | rule `DRegister` pattern-matches `<pk(x0), pk(r0), cg(bit1, x0, r0), zkKey(V, x0, r0)>`: `b_i0` is a 1-cryptogram for the registered keys, and the adversary must know `x0`, `r0` |
| π_bit + π_key (`j ≥ 1`) | proof term `zkCom(V, j, p, alpha, x, r)` | rules `DCommit0` / `DCommit1` pattern-match `com(bit0, a)` / `com(bit1, a)`: `ε_ij` commits to a bit, and the adversary must know `a`, `x`, `r` |
| π_ij (every round) | ideal proof: no proof term | rule `Check` builds the statement from its own data (registered keys and commitment, the bidder's accepted `b_i←j`) and accepts iff `(s = 1 ∧ d = p) ∨ (s = 0 ∧ d = 0)` (restriction `RoundProof`), i.e. one of the three branches |
| `b_i←j` | verifier state `VState` / `VReady` per bidder | updated from the public `T` (rules `VStatusDeciding` / `VStatusNotDeciding`) |
| Tally of position `j` | multiset `'z' + e(d_1j) + … + e(d_4j)` of the accepted bits (rule `TallyAdd`, builtin `multiset`) | `TallyDone0` matches `'z' + e(bit0) + e(bit0) + e(bit0) + e(bit0)`, `TallyDone1` matches `e(bit1) + rest`; only the public result selects the rule |
| Winner reveal | `chk(b, r)` | `chk(cg(bit1, x, r), r) = ok`; rule `Claim` checks it against the claimant's own `b_ij*` (`!Final`) |
| π_lose (proposed, see accountability) | `zkLose(V, j, b)` | not modelled yet |

Why the abstractions changed during T3 (each version timed out or did not precompute; see *Found during T3*):

- **π_ij** was first a proof term `zkRound(st, x)` with one `verRound` equation per branch. Together with the adversary's `In` messages, source saturation did not finish. For trace properties a sound NIZK is exactly "accept iff the statement holds", so `Check` now checks the statement directly. Fiat-Shamir context binding still matters only in the registration proofs, where `V` and `j` are part of the proof term.
- **The tally** was first a running OR `add(acc, cg(d, x, r))`, then `add(acc, d)`. Each tally step split into 2–4 precomputed cases, and lemmas that follow the 4-step chain timed out. The multiset tally has no such case split. The wrapper `e(d)` is needed: a bare `d` can unify with a sub-multiset, which produced impossible cases such as `com(bit0 + bit0 + bit0, a)`.

How this mirrors the implementation:

- `←j` and `b_i←j` are computed by the verifier from `T`, never taken from a bidder's message.
- A cryptogram is accepted only with the bidder's registered keys, so a dishonest bidder cannot reuse another bidder's cryptogram.
- The registration proof terms contain `V` and `j` (Fiat-Shamir context binding) and have no destructor.
- Rules match only on public values (`T_j`) or on generic patterns, never on a secret bit, which keeps the diff-equivalence check from reporting false attacks. The verifier rules `DRegister`, `DCommit*`, `Check` pattern-match variables they do not output; Tamarin warns about this ("variables not derivable"), and it is intended.

**AV-net cancellation oracle.** The opaque `cg` term hides one real capability of colluders. Since `Σ_k x_kj·Y_kj = O`, anyone who knows `x_kj` for every bidder except `V_i` can compute `V_i`'s 0-cryptogram, `x_ij·Y_ij = −Σ_{k≠i} x_kj·Y_kj`. They can then compare it with the posted `b_ij` to learn `d_ij`.

- The rule `AVnetCancel_B1` (and `AVnetCancel_B2`) models this in the privacy model. Its conclusion outputs the honest bidder's 0-cryptogram for position `j`. The colluders know their own keys, so its only other premise is the key `x_kj` of the other honest bidder, received from `In`; with `ONE_HONEST` it has no other premise.
- The rule is present in both privacy variants. With two honest bidders it can never fire, because the adversary never learns the other honest bidder's key. So the privacy result with two honest bidders is not an artefact of leaving the rule out.

### Lemmas

**Sanity (exists-trace):**

- `executable`: a full run with concrete bids reaches the price and the winner.
  - T1–T2 (`c = 4`): bids 12, 6, 9, 3 (`1100`, `0110`, `1001`, `0011`) reach `Price(1100)`.
  - T3 (`c = 3`): bids 6, 3, 5, 1 (`110`, `011`, `101`, `001`, with `B3`, `B4` dishonest but following the protocol) reach `Price(110)` and `Winner(B1)`. The lemma fixes the dishonest bidders' secrets to public constants (actions `DKeys`, `DCom`, `DSub`) and lists every accepted check `Check(V, j−1, j, p, s, d)`; without this, Tamarin first tries to reuse honest secrets and guesses which bit in the tally multiset is the 1, and the search did not finish.
  - A generic "some price exists" lemma does not finish, because Tamarin case-splits on all bid bits.
- `exec_dishonest_accepted` (T3): a dishonest bidder's cryptogram can be accepted, i.e. rule `Check` is reachable for an adversary-built message.

**Correctness and soundness:**

Let the price be `T = (T1, T2, T3, T4)`. "The price is the max" means two things:

1. For every registered bid `(p1, p2, p3, p4)`, `p ≤ T` in lexicographic (MSB-first) order. That is, for no `k` does `p1…p(k−1) = T1…T(k−1) ∧ pk = 'one' ∧ Tk = 'zero'` hold.
2. Some registered bid equals `T`.

| Lemma | Statement |
|---|---|
| `correct_price_honest` (T2) | All bidders are honest ⇒ `Price(T)` is the max of the bids. In the file this is `upper_1` … `upper_c` (part 1, one lemma per bit position) and `price_attained` (part 2), because a single lemma with a disjunctive conclusion makes Tamarin case-split up front. |
| `sound_price` (T3) | The same holds with `D1` and `D2` dishonest. Their bids are read from their registered commitments (`BidBit` in `DCommit0` / `DCommit1`). This is the "a dishonest bidder cannot make the price wrong" property. In the T3 file, `upper_1` … `upper_3` and `price_attained` are stated over all four bidders and replace `correct_price_honest`. |
| `winner_is_max` | `Winner(V)` ⇒ `V`'s committed bid equals the price. This holds for every valid claimant, so in a tie each claimant holds the max. A lower bidder, even one replaying another bidder's `r`, cannot claim the win. |
| `honest_accepted` | Every message from an honest bidder is accepted by the verifier (completeness). |

The verifier ignores an invalid message, so a wrong price is impossible rather than merely detected. What remains for a dishonest bidder is stalling.

**Privacy (diff mode, `-D=PRIVACY`, T4):**

Privacy uses a separate, reduced model in the same file (`#ifdef PRIVACY`). The full T3 model did not finish in diff mode (see *Found during T4*), so the privacy model reuses the T3 results instead of repeating the verifier machinery:

- **Honest bidders** publish their registration, commitments `com(p, a)` and cryptograms `cg(d, x, r)` exactly as in the protocol, with `p` and `d` as `diff` terms. The submitted bits `d` are fixed per position (`!HBid(V, j, p, d)`): the colluder restriction below makes `T_1 = T_2 = 1` on every trace, so `d = p ∧ d(←j)` is `000` for the bid `010` and `100` for the bid `101`. The race logic that produces `d` was proved in T2/T3.
- **Colluders** contribute any bit to the tally at every position (rules `DPost0` / `DPost1`). This includes the bits the verifier accepts (`check_in_race`, `check_out`, T3) and more, so the adversary is at least as strong as in the protocol. Their own commitments and cryptograms are known to the adversary and are not published.
- **Honest rounds are not gated** on `T_{j−1}`: the adversary may see an honest cryptogram earlier than in the protocol, which again only adds behaviours.
- **Tally:** one step per position, `e(d_1) + e(d_2) + e(d_3) + e(d_4)`. `T_j` is published.
- **No winner reveal:** the winner is a colluder on both sides, so the reveal is identical, and `chk` is public.

An equivalence proved against this stronger adversary also holds against the protocol's adversary.

*Two honest bidders (default variant), expected and proved to hold:*

- `H1` (`B1`) bids `diff('010', '101')` and `H2` (`B2`) bids `diff('101', '010')`: the two honest losing bids are swapped (the standard swap formulation of vote privacy, Delaune, Kremer and Ryan). The colluders cannot tell which honest bidder holds which losing bid, including where each dropped out of the race (`j = 1` or `j = 2`).
- A colluder holds the highest bid: restriction `D1Bid` makes `B3` submit 1 at positions 1 and 2 (a bid of at least `110`). Otherwise an honest bidder would win, and the winner's identity would differ between the sides (allowed leakage).
- The swap keeps the multiset of honest bits equal at every position on both sides, so the tally mirrors directly. The first plan, `H2` fixed at the max and only `H1` diffed, makes every tally a different multiset on the two sides (see *Found during T4*).

*One honest bidder (`-D=ONE_HONEST`, 3 colluders), expected to fail:*

- Bidders: one honest `H1` and colluders `B2` (`D3`), `B3`, `B4`.
- `H1` bids `diff('010', '101')`. Restriction `D3Bid` makes `B2` submit 1 at positions 1 and 2, so `H1` loses on both sides and the price is the same.
- Result: Tamarin finds the attack in 8 steps. Using `AVnetCancel_B1`, the colluders rebuild `H1`'s 0-cryptogram at `j = 1` and compare it with the posted `b_H1,1`:
  - left (`'010'`): `H1` submits a 0-cryptogram at `j = 1`, so the two are equal;
  - right (`'101'`): `H1` submits a 1-cryptogram at `j = 1`, so they differ.
- The colluders learn `H1`'s race status every round, and so the prefix of `H1`'s losing bid up to where it dropped out.
- Control: with `-D=NO_CANCEL` (the rule left out) the equivalence is verified. So the attack comes from the AV-net cancellation and not from the abstraction.
- What this shows: the `n − 2` collusion bound is tight. Exclusive-privacy needs at least 2 honest bidders, as SEAL states.

*Sanity:* `priv_executable` (exists-trace, proved on both sides): a run publishes `T_1 = T_2 = 1` and `T_3`, so the equivalence is not true only because nothing happens.

**Accountability (stalling, `-D=ACCOUNT`, T5):**

The T3 model plus deadlines, blame and the reveal extension π_lose, selected with `-D=ACCOUNT`. The T3 correctness lemmas are part of this variant and are proved again for it. Deadlines and deposits are how a deployment acts on `Blame`; deposits and slashing are not modelled.

Rounds:

- Rule `Deadline(j)` may fire once round `j` is open (`T_{j−1}` public). After it, rule `RoundTimeout` records `Stuck(j)` and `Blame(V, j)`.
- What the contract does, as restrictions:
  - `LateRound`: no submission is accepted after the deadline.
  - `RoundBlame`: only bidders without an accepted submission for `j` are blamed. The contract reads its record of submissions; a check for absence can only be stated as a restriction in Tamarin.
- Assumption `honest_responsive`: once round `j` is open, an honest bidder's submission is accepted before the deadline. That an honest submission passes the check is `honest_accepted` (T3).

Reveal phase, with the proposed extension π_lose:

- After `T_3`, each bidder must either reveal `r_ij*` (rules `Reveal` / `Claim`) or post π_lose. π_lose is a Chaum-Pedersen proof that `b_ij* = x_ij*·Y_ij*`, i.e. a 0-cryptogram. It reveals only "lost", which is public once the winner is known.
- π_lose is an ideal proof (like π_ij): rule `LoseCheck` accepts `<'lose', V>` iff `V`'s own `b_ij*` (`!Final`) is a 0-cryptogram. Honest losers send it (`HonestLose`).
- Rule `RevealDeadline` fires after `T_3`. If nobody has won by then, `RevealTimeout` records `RevealStuck` and `Blame(V, 'reveal')` for a bidder that neither revealed nor proved that it lost (restrictions `LateReveal`, `LateLose`, `RevealStuckNoWinner`, `RevealBlame`).
- Assumption `honest_responsive_reveal`: an honest bidder reveals or proves that it lost before the reveal deadline.

| Lemma | Statement |
|---|---|
| `exec_round_stall` | exists-trace: the honest bidders are accepted in round 1, `B3` never submits, the round is stuck and `B3` is blamed |
| `exec_reveal_stall` | exists-trace: bids `101`, `011`, `110`, `001`; the dishonest winner `B3` never reveals, the three losers are accepted with π_lose, `B3` is blamed |
| `honest_never_blamed` | `Blame(V, j)` ⇒ `V` is not honest (rounds and reveal) |
| `round_stall_attributable` | `Stuck(j)` ⇒ some `V` is blamed that is not honest and has no accepted message for `j` |
| `stuck_is_real` | `Stuck(j)` ⇒ `T_j` is never published: a blamed round really cannot complete, because the tally needs every bidder (reuses `tally_all`) |
| `lose_sound` | `Lost(V)` ∧ `Winner(V)` is impossible: the winner cannot escape by claiming to lose |
| `not_all_lost` | not all four bidders can prove that they lost: someone holds a 1-cryptogram at `j*` (reuses `winner_one`, `alive_3`). So if nobody reveals, some bidder did neither and can be blamed. |
| `reveal_stall_attributable` | `RevealStuck` ⇒ the blamed bidder is not honest |
| `lost_tallied`, `lost_final1`, `lost_final0` | helpers: `Lost(V)` ⇒ `T_3` is public, and `V` submitted 0 at position 3 (`T_3 = 1`) or was out of the race there (`T_3 = 0`) |

Why the reveal stall needs π_lose: without it, nobody can tell who the winner is when the winner does not reveal, because that is exactly what privacy hides. With π_lose, every loser can clear itself, `not_all_lost` shows that someone cannot, and `lose_sound` shows that this someone is a bidder able to win. So the blame lands on a winner that withheld the reveal.

Liveness ("the auction always terminates") is not a trace property Tamarin can prove. The model proves the next best thing: every stall is attributed to a dishonest bidder, and termination is reachable (`executable`).

### Known limitations

- Symbolic model only:
  - DDH hiding, NIZK zero-knowledge and NIZK soundness are assumed perfect.
  - Fiat-Shamir, subgroup checks and field arithmetic are not modelled.
- Fixed `n = 4` and `c = 4` (T1–T2) or `c = 3` (T3 on).
- The round proof π_ij is modelled as an ideal proof (the verifier checks its statement). Its Fiat-Shamir context binding and the soundness of the CDS composition are covered by `test/nizk.test.ts`, not by Tamarin.
- The tally equations abstract away `Y_ij` and the bidder index.
- The smart contract is assumed to implement the bulletin board and the public verifier faithfully. The TypeScript and Hardhat tests cover that link.
- Accountability (T5): which bidders the contract blames (no accepted submission, no reveal and no π_lose) and the responsiveness of honest bidders are restrictions, not proved. The lemmas show what follows from them: blame never hits an honest bidder, a blamed round is a real stall, and a stalled reveal always has a dishonest bidder to blame. π_lose is an ideal proof.
- Privacy (T4) is proved on a reduced model with fixed bids: one pair of swapped honest bids (`010`, `101`), a colluder holding the max, `c = 3`. It reuses the T3 results for the verifier (see *Privacy*); the composition of the two models is argued, not machine-checked.
- Privacy is symbolic: the opaque `cg` and `com` terms assume DDH. The AV-net cancellation is the only algebraic capability of colluders that is modelled (`AVnetCancel`).

### Implementation plan

| Step | Content | Check |
|---|---|---|
| T1 — done | Skeleton: functions and equations, `Succ` facts, honest registration, generic round rule, verifier tally, `Price` | `executable`: verified, 42 steps, about 23 s |
| T2 — done | Honest correctness and completeness, via a chain of helper lemmas, the goal-ranking oracle `tamarin/oracle.py` and per-lemma `hide_lemma` lists | `correct_price_honest` (`upper_1` … `upper_4`, `price_attained`) and `honest_accepted`: all 42 lemmas verified on the final model, each under 2 min (see *T2 results*) |
| T3 — done | Dishonest `D1`, `D2` (inputs from `In`); the verifier checks the registration proofs (pattern matching) and the round proof (ideal check in `Check`); verifier state for `b_i←j`; multiset tally; winner reveal with `chk`; `c = 3` | `sound_price` (`upper_1` … `upper_3`, `price_attained`), `winner_is_max`, `honest_accepted`, `executable`: all 37 lemmas verified (see *T3 results*) |
| T4 — done | Reduced privacy model under `#ifdef PRIVACY` (swapped honest bids, colluders as free bits, `AVnetCancel`) | 2 honest bidders: `Observational_equivalence` verified (74 s); `ONE_HONEST`: attack found (5 s); `NO_CANCEL` control verified (see *T4 results*) |
| T5 — done | Variant `-D=ACCOUNT`: round and reveal deadlines, `Stuck`, `Blame`, `honest_responsive`, π_lose (ideal) | 11 accountability lemmas and the 35 T3 correctness lemmas verified on the extended model (see *T5 results*) |
| T6 — done | Record results here, including any bound reduction that was needed, and list the protocol extensions to implement | *Summary of results (T6)*, *Protocol extensions (E1–E3)* |

### Summary of results (T6)

One file, three variants: `tamarin/auction.spthy` (T3 model), `-D=ACCOUNT` (T5), `--diff -D=PRIVACY` (T4). Bounds everywhere: `n = 4` bidders, `c = 3` bits.

| Property | Result | Variant | Lemmas |
|---|---|---|---|
| Correctness with dishonest bidders | the price is the maximum committed bid, even with `n − 2 = 2` dishonest bidders | T3 | `upper_1` … `upper_3`, `price_attained` (`sound_price`) |
| Winner | every valid claimant holds the maximum bid; replaying another bidder's `r` does not help | T3 | `winner_is_max` |
| Completeness | every honest submission is accepted | T3 | `honest_accepted` |
| Reachability | a full run with two dishonest bidders reaches the price and the winner | T3 | `executable`, `exec_dishonest_accepted` |
| Privacy of losing bids | with 2 honest bidders, the colluders cannot tell which honest bidder holds which losing bid, nor where each dropped out | T4 | `Observational_equivalence` (verified) |
| Collusion bound is tight | with 1 honest bidder (`n − 1` colluders), the colluders learn the honest bidder's race status via AV-net cancellation | T4 | `Observational_equivalence` (attack, 8 steps); control without the cancellation rule verified |
| Round stalls | never blame an honest bidder; always blame a dishonest bidder without a submission; a blamed round really cannot complete | T5 | `honest_never_blamed`, `round_stall_attributable`, `stuck_is_real` |
| Reveal stalls (with π_lose) | a stalled reveal always has a dishonest bidder to blame; the winner cannot clear itself with π_lose | T5 | `not_all_lost`, `lose_sound`, `reveal_stall_attributable` |

Totals: T3 37 lemmas (about 12 min); T4 4 runs (under 2.5 min); T5 46 lemmas, including the 35 T3 correctness lemmas again (about 17.5 min). All runs within the limits in *Running Tamarin*.

**Bound reductions and modelling decisions that limit the claims:**

- `c = 4` → `c = 3` from T3 on: with two dishonest bidders the tally lemmas did not finish at `c = 4`. `n = 4` and the collusion bound `n − 2` were kept; the `n = 3` fallback was not needed.
- The round proof π_ij and π_lose are ideal proofs (the verifier checks the statement). Their soundness and context binding are covered by `test/nizk.test.ts` (π_ij and π_lose).
- Privacy (T4) is proved on a reduced model: one pair of swapped losing bids (`010`, `101`), a colluder holding the maximum, colluders as free bits, honest bits fixed. It reuses the T3 results (`check_in_race`, `check_out`, `honest_accepted`); the composition is argued, not machine-checked.
- Accountability (T5) states the contract's blame rule and the responsiveness of honest bidders as restrictions.

**What the model trusts:** DDH hiding and NIZK soundness/zero-knowledge (symbolic, perfect); the contract implements the bulletin board and verifier faithfully (Hardhat tests); fixed bounds (`n = 4`, `c = 3`); the AV-net algebra (`Σ x_ij·Y_ij = O`, covered by `test/protocol.test.ts`).

**Findings for the protocol:**

1. Exclusive-privacy needs at least 2 honest bidders, as SEAL states. Tamarin finds the attack for `n − 1` colluders and verifies privacy for `n − 2`.
2. The reveal phase has a gap in the protocol itself. If the winner never reveals, nobody can be blamed, because privacy hides who the winner is. π_lose closes it (`not_all_lost`, `lose_sound`).
3. Every stall must have a deadline, or a dishonest bidder can freeze the auction and all deposits. Implemented as E1–E3.

### Protocol extensions (E1–E3) — implemented

These came out of T5 and are implemented in `Auction.sol`, `utils/nizk.ts` (`loseBranches`), `utils/bidder.ts` (`proveLoss`) and the tests (`test/Auction.ts`, *Deadlines and timeouts*; `test/nizk.test.ts`, *π_lose*). Details are in *Protocol Phases* and *NIZK Proofs*.

- **E1, deadlines and round timeout:** registration deadline (constructor), one deadline per round (set when the round opens), `timeoutRegistration()`, `timeoutRound()`.
- **E2, π_lose:** `proveLoss(proof)`, tag `LOSE`. Two-stage reveal: π_lose is accepted only after `revealDeadline` (nobody revealed) and until `loseDeadline`, so losers pay for it only when the winner is silent.
- **E3, reveal timeout:** `timeoutReveal()` after `loseDeadline` if there is no winner.
- **Beyond the model:** `settleDeadline` and `timeoutSettle()` (the winner does not pay), pull payments (`withdraw`), slashed deposits shared among the non-blamed bidders. `finalize` has no deadline.

How the contract matches the restrictions of the Tamarin model (`-D=ACCOUNT`):

| Restriction | Contract |
|---|---|
| `LateRound` | `submitCryptogram` rejects calls after `roundDeadline` |
| `RoundBlame` | `timeoutRound` slashes exactly the bidders with `lastRound[i] < currentRound` |
| `LateReveal` | `declareWinner` rejects calls after `revealDeadline` |
| `LateLose` | `proveLoss` rejects calls after `loseDeadline` |
| `RevealStuckNoWinner` | `timeoutReveal` requires `winner == address(0)` |
| `RevealBlame` | `timeoutReveal` slashes exactly the bidders with `lost[i] == false` |

The model has one reveal deadline for both claims and π_lose. The contract splits it into two (claims until `revealDeadline`, π_lose only after it, until `loseDeadline`). Every contract run is a run of the model with the model's deadline at `loseDeadline` (the contract only forbids more), so the accountability lemmas still apply. The model's `honest_responsive_reveal` becomes: an honest winner reveals before `revealDeadline`, an honest loser posts π_lose before `loseDeadline`.

### Modelling notes (performance)

Found during T1:

- **Injective state facts.** Linear state facts (`BidderState`, `Ready`, `Acc`) carry a fresh id as their first argument, and rules that happen once per bidder and position carry `OnlyOnce(<'round', V, j>)` or `OnlyOnce(<'T', j>)`. Without this, Tamarin keeps duplicate copies of rounds, and `executable` does not finish in 400 s.
- **Race-status update.** `StatusDeciding` and `StatusNotDeciding` match on `T_{j−1}`. That is safe for diff mode, because `T` is public and equal on both sides. Rules never match on a secret bit; `d` is computed with `and2`.
- **Heuristic.** `heuristic: S` is set in the file. It was the fastest heuristic on small test models.
- **Scaling.** The cost grows mainly with `c`. With the generic lemma and before the injective facts:

| Model | Time |
|---|---|
| n = 2, c = 2 | 4 s |
| n = 4, c = 2 | 90 s |
| n = 2, c = 4 | over 120 s |

Found during T2:

- **No disjunctions.** A restriction `p = bit0 | p = bit1` on the 16 bid bits, or a lemma with a disjunctive conclusion, makes Tamarin case-split up front (up to 16^4 cases). Bits are chosen by two rules `Commit0` / `Commit1`, so Tamarin splits on a bit only where a proof needs it. Persistent `!Bit(..)` facts made source saturation hang.
- **T_j is a bit by construction.** `TallyDone0` / `TallyDone1` publish `T_j` only if the tally is `bit0` / `bit1`. Before, every lemma about later rounds had to prove from the whole tally chain that `T_j` is a bit; with the split, precomputation dropped from about 65 s to about 3 s.
- **`!Slot(V)` premise** in `Round`, `Commit0` and `Commit1`. It is redundant, but it tells Tamarin at once that a bidder variable is one of `B1` … `B4`; otherwise a witness bidder from a lemma is traced back to `Register` through its whole history.
- **`OnlyOnce(<'commit', V, j>)`** on the Commit rules merges duplicate commitment nodes (each bidder commits each bit once anyway).
- **Helper lemma chain.** The main lemmas are proved from small `[reuse]` lemmas, each about one step: `round_bit`, `status_*`, `step_*` (one tally step), `tally_*`, `round_exists`, `round_history`, `in_race_k` / `race_k` (in the race at `k` iff the bid prefix equals `T_1 … T_{k−1}`), `alive_k` (someone is in the race at every round), `winner_one`.
- **Goal-ranking oracle** `tamarin/oracle.py`, chosen per lemma from the lemma name (Tamarin passes it as `argv[1]`):
  - tally lemmas: solve the tally chain (`Acc`, `Step`, `Done`) first and other bidders' round history (`Ready`, `BidderState`) last;
  - `alive_*`, `race_*`, `upper_*`, `price_*`, `winner_*`: solve `!Slot`, actions, `!T` and `!Succ` first, and `BidBit`, case splits, round history and the tally chain last, so the proof goes through the reused lemmas.
  - `status_deciding`, `status_not_deciding` and `tally_all` are faster with the default heuristic `S`.
- **`hide_lemma=` lists.** With all earlier `[reuse]` lemmas visible, each proof step becomes very slow (every lemma fires on every matching combination of rounds and tallies). The higher-level lemmas therefore hide every earlier lemma except the 1–6 their proof uses, e.g. `upper_3` keeps only `round_exists`, `round_bit`, `race_3`, `tally_one`. This fixed most timeouts.
- **Debugging a timeout.** Wrap the oracle in a script that appends its input (the open goals) to a log file; the repeated goals show where the search is stuck. `--bound=N` prints a partial proof.

Found during T3 (adding dishonest bidders):

- **Diagnose before changing the model.** Each fix below came from timing reduced copies of the model (`--precompute-only` with one rule group removed) or from bounded proofs (`--bound=N`) that show the case names of each precomputed source.
- **Round proof as a proof term** (`zkRound(st, x)` with one `verRound` equation per branch): source saturation did not finish once `In` rules existed. Replaced by an ideal check in rule `Check`.
- **Lookups of earlier cryptograms** from persistent `!Cg(V, j, b)` facts: each lookup depends on an earlier check, which depends on an earlier lookup; precomputation took several minutes. Replaced by a linear verifier state per bidder (`VState` / `VReady`), updated from `T` like the honest bidder's status in T2.
- **Untyped `V`, `j` in published messages**: 11 partial deconstructions. Bidders and positions are public names (`$V`, `$j`) in rules.
- **Variable names that differ only in case** (`~v` and `V`): Tamarin rejects them as possibly the same variable. Renamed to `~vs`.
- **Revealing `r` as a plain variable**: Tamarin treats the output as an arbitrary message. Written as `~r` (a fresh name).
- **Tally lemmas did not finish** at `c = 4` (and at first not at `c = 3`): `step_all` ran 20 minutes. Bounded proofs showed that every tally step split into several precomputed cases:
  - a running OR `add(acc, d)` splits on the value of `acc`; replaced by a multiset of the accepted bits (builtin `multiset`);
  - the precomputed sources of each step also solved two premises of `Check` behind the posted bit (verifier status rule × committed bit, 2 × 2 cases); marked `[no_precomp]`;
  - a bare bit `d` can unify with a sub-multiset (cases such as `com(bit0 + bit0 + bit0, a)`), refuted only late; each bit is wrapped as one element `e(d)`. This cut `upper_1` from a timeout at 400 s to 32 s.
  - The step-by-step tally helpers are no longer needed except `step_post` and `step_all` for `tally_all`.
- **Dishonest messages in exists-trace lemmas**: Tamarin first tries to build the adversary's messages from honest secrets. Actions `DKeys`, `DCom`, `DSub` let a lemma fix the dishonest bidder's choices to public constants.
- **Adding an action label** (as `DSub` was) does not change the set of traces, so it does not invalidate proofs; changing a rule's premises or conclusions does.
- **Oracle.** `tamarin/oracle.py` gained a ranking for lemmas about the verifier state (`status_*`, `step_post`, `round_history`, `round_prev_bid`): follow `VReady` / `VState` and `Post` first, and leave submissions (`Sub`) and adversary knowledge (`!KU`) to the end.

Found during T4 (privacy, diff mode):

- **The T3 model in diff mode** (only `H1` diffed, `H2` fixed): no result in 10 minutes. A bounded proof (`--bound=6`) showed open cases in every rule, most in `DSubmit` (about 800), `Check`, `VStatusDeciding`, `Final`, `Claim`, `Equality`. Diff mode must mirror every rule instance on both sides, so the whole verifier machinery is re-explored.
- **Colluders as accepted bits** (no dishonest registration, submission, check or reveal): the open cases moved to the race-status rules (about 1400) and `TallyDone1`. Mirroring a status step needs `T_{j−1}` equal on both sides, which unfolds the whole tally history.
- **Status inside the round and a one-step tally**: worse. Every round got several equation variants (`and2`, `sel`), and the tally combined four rounds into 76 precomputed cases.
- **Swapped honest bids**: halved the open cases, because the multiset of honest bits is the same on both sides.
- **Fixed honest bits and colluders as free bits** (no equations in any round rule), and honest rounds not gated on `T`: verified in 74 s.
- Lesson: in diff mode, avoid equations in rules whose outputs are combined (variants multiply), and make the diff a permutation, so that aggregated values are equal on both sides by construction.

Found during T5 (accountability):

- **`Deadline` as both an action and a fact** (`!Deadline`): Tamarin reports a fact multiplicity error. The facts are `!Closed(j)` and `!RevealClosed()`.
- **π_lose as a proof term** `zkLose(V, x)`: the helper lemmas timed out while Tamarin searched for how the adversary could know `x`. π_lose is an ideal proof instead, like π_ij.
- **Oracle for the π_lose helpers** (`lost_*`): the base ranking solves `Tallied` and then expands the whole tally chain, and the default ranking follows other bidders' verifier state back to position 0. The ranking `rank_lost` in `tamarin/oracle.py` solves `!Final` first and then the action goals, so `OnlyOnce(<'T', '3'>)` closes the wrong branch at once.
- **Exists-trace lemmas over a full run** (`exec_reveal_stall`) need the dishonest choices and all checks fixed, as `executable` in T3.
- `stuck_is_real` needs many steps (about 10 000) with `tally_all` as its only visible helper, but finishes in about 3.5 minutes.

### T5 results

Variant `-D=ACCOUNT`: all 46 lemmas verified in one run, two lemmas in parallel (`-N2 -M4G`), about 17.5 minutes in total. That is the 11 accountability lemmas below plus the 35 T3 correctness lemmas (`check_in_race` … `winner_is_max`), proved again on the extended model with the same steps as in T3. Times include about 25 s of precomputation per run.

| Lemma | Steps | Time | Meaning |
|---|---|---|---|
| `exec_round_stall` | 19 | 61 s | a round stall with the honest bidders accepted, `B3` blamed |
| `exec_reveal_stall` | 132 | 403 s | a reveal stall: the dishonest winner is blamed, the losers are cleared by π_lose |
| `honest_never_blamed` | 78 | 30 s | no honest bidder is blamed |
| `round_stall_attributable` | 13 | 31 s | a stuck round blames a dishonest bidder without an accepted message |
| `stuck_is_real` | 10736 | 162 s | a stuck round never gets a `T_j` |
| `lost_tallied`, `lost_final1`, `lost_final0` | 25 each | 29–30 s | π_lose helpers |
| `lose_sound` | 2 | 30 s | a bidder cannot both win and prove that it lost |
| `not_all_lost` | 22 | 30 s | not every bidder can prove that it lost |
| `reveal_stall_attributable` | 26 | 28 s | a stalled reveal blames a dishonest bidder |

### T4 results

Privacy model (`-D=PRIVACY`), each run with `-N2 -M4G`, wall time:

| Run | Result | Time |
|---|---|---|
| default (2 honest, swap) | `Observational_equivalence` verified, 13149 steps | 74 s |
| `-D=ONE_HONEST` | falsified, trace found in 8 steps (rule `AVnetCancel_B1` + equality test) | 5 s |
| `-D=ONE_HONEST -D=NO_CANCEL` (control) | verified, 11761 steps | 57 s |
| `--prove=priv_executable`, both variants | verified on both sides, 8 steps | 3–6 s |

### T3 results

All 37 lemmas verified on the final T3 model (`c = 3`, two dishonest bidders), in one run, two lemmas in parallel (about 12 minutes in total). Times include about 25 s of precomputation per run.

| Lemma | Steps | Time | Meaning |
|---|---|---|---|
| `executable` (default heuristic) | 137 | 166 s | full run with two dishonest bidders reaches `Price(110)` and `Winner(B1)` |
| `exec_dishonest_accepted` | 19 | 30 s | a dishonest cryptogram can be accepted |
| `upper_1`, `upper_2`, `upper_3` | 129, 238, 518 | 33–46 s | `sound_price` part 1: no committed bid is above the price |
| `price_attained` | 86 | 30 s | `sound_price` part 2: the price is a committed bid |
| `winner_is_max` | 342 | 33 s | a valid claimant's bid equals the price |
| `honest_accepted` | 358 | 40 s | every honest submission is accepted |
| `round_history` | 1870 | 99 s | slowest helper |
| `tally_zero`, `tally_witness`, `tally_one` | 958, 697, 502 | 55–69 s | tally helpers |
| all other helpers | 2–400 | 1–42 s | |

### T2 results

All lemmas verified on the final model (one lemma per run, limits as below). The slowest:

| Lemma | Steps | Time |
|---|---|---|
| `upper_4` | 2704 | 111 s |
| `step_zero` | 2001 | 108 s |
| `upper_3` | 1732 | 87 s |
| `alive_3` | 254 | 66 s |
| `step_witness` | 1208 | 62 s |
| `upper_2` | 1090 | 52 s |
| `step_stays_one` | 1310 | 50 s |
| `status_deciding` | 2226 | 46 s |
| `status_not_deciding` | 2006 | 44 s |
| `honest_accepted` | 714 | 36 s |

All other lemmas take under 35 s, most under 10 s; `executable` takes 88 steps, 23 s. Summed run times suggest a full run of all 42 lemmas, two in parallel, takes roughly 10–15 minutes (not measured as one run).

### Running Tamarin: always limit resources and time

Never run `tamarin-prover` without limits. Unbounded runs have frozen the computer several times.

- **CPU:** `+RTS -N4` (at most 4 of the 8 cores) and `nice -n 10` (low priority). `taskpolicy -b` also works, but it made Tamarin about 4× slower.
- **RAM:** `+RTS -M8G` (at most 8 GB of the 16 GB).
- **Time:** a hard timeout. macOS has no `timeout` command, so use `perl -e 'alarm shift; exec @ARGV' <seconds> …`. Exit code 142 means the timeout was hit.
- **Scope:**
  - Prove one lemma at a time (`--prove=<lemma>`), not `--prove`.
  - Run only `tamarin/auction.spthy` (or `tamarin/seal_auction.spthy` for the forward model).
  - Write output to a log file.
- **Derivation check:** use `--derivcheck-timeout=1`. The derivation check times out on this model anyway and only gives a warning.
- Before starting a new run, check that no `tamarin-prover` or `maude` process is still running (`pgrep -fl "tamarin-prover|maude"`). If one is stuck, kill it (`pkill -f tamarin-prover; pkill -x maude`).

Template:

```sh
perl -e 'alarm shift; exec @ARGV' 300 nice -n 10 \
  tamarin-prover +RTS -N4 -M8G -RTS --derivcheck-timeout=1 \
  --prove=executable tamarin/auction.spthy > tamarin.log 2>&1; echo rc=$?
```

Commands (each with the limits above):

- Trace lemma, with the oracle (the default for this model): `… tamarin-prover +RTS -N4 -M8G -RTS --derivcheck-timeout=1 --heuristic=o --oraclename=tamarin/oracle.py --prove=<lemma> tamarin/auction.spthy`
- Trace lemma, default heuristic: the same without `--heuristic=o --oraclename=…`. T3 model: `tally_all` and `executable`. (T2 model: `status_deciding`, `status_not_deciding`, `tally_all`.)
- Many lemmas: run two at a time, each with `+RTS -N2 -M4G`, so the total stays within 4 cores and 8 GB. A limit of 120 s per lemma is enough for all but `upper_4` and `step_zero` (use 240 s).
- Privacy: `… tamarin-prover +RTS -N4 -M8G -RTS --derivcheck-timeout=1 --diff -D=PRIVACY --prove=Observational_equivalence tamarin/auction.spthy` (default heuristic). Under 2 minutes.
- Privacy, 3 colluders: `… --diff -D=PRIVACY -D=ONE_HONEST --prove=Observational_equivalence …` (attack); control: add `-D=NO_CANCEL` (verified).
- Privacy sanity: `… --diff -D=PRIVACY [-D=ONE_HONEST] --prove=priv_executable …`.
- Accountability: `… tamarin-prover +RTS -N4 -M8G -RTS --derivcheck-timeout=1 -D=ACCOUNT [--heuristic=o --oraclename=tamarin/oracle.py] --prove=<lemma> tamarin/auction.spthy`. Default heuristic for `exec_*`, `honest_never_blamed`, `round_stall_attributable`, `stuck_is_real`, `lose_sound`, `reveal_stall_attributable`, `tally_all`; the oracle for the `lost_*` helpers, `not_all_lost` and the other T3 lemmas.
- Without `-D=PRIVACY` or `-D=ACCOUNT` the file is the T3 model, unchanged. Tamarin does not support nested `#ifdef`/`#else`, so the file uses flat conditions such as `#ifdef PRIVACY & not ONE_HONEST`.
- Interactive: `nice -n 10 tamarin-prover +RTS -N4 -M8G -RTS interactive tamarin/auction.spthy`. Stop the server when you are done.

---

## Reverse Auction (min)

Implemented in the contract and the TypeScript client (Step 8). The lowest bid wins; the purchaser pays it to the winner.

**Encoding (as in SBRAC).** The two cryptograms swap names: `x_ij·R_ij` (does not cancel) is the **0-cryptogram**, `x_ij·Y_ij` (cancels) is the **1-cryptogram**.

- `d_ij = p_ij ∨ d_i(←j)`, with `d_i0 = 0` (everyone starts in the race; `b_i0 = x_i0·R_i0` is the virtual 0-cryptogram). `d_ij = 0` iff `V_i` is still in the race and its bit is 0. A bidder that has lost submits 1-cryptograms.
- `Σ_i b_ij = O` iff every `d_ij = 1`, so the AV-net computes `T_j = AND_i d_ij`, which is bit `j` of the winning (lowest) bid. `T_0 = 0`.
- A deciding position is `T_j = 0` (some bidder still in the race has bit 0); `←j` is the largest `k < j` with `T_k = 0`, `j*` the last one.
- Example, bids `101` and `110`: `j = 1` both submit `x·Y` → `T_1 = 1`; `j = 2` the first submits `x·R` → `T_2 = 0`, the second loses; `j = 3` both `x·Y` → `T_3 = 1`. Price `101`.

**What changes, compared with the forward auction.** The proof formulas are the same; only the meaning of the symbols flips.

| Proof | Formula | Forward meaning | Reverse meaning |
|---|---|---|---|
| π_key at `j = 0` (π_0) | `X_0 = x_0·G ∧ R_0 = r_0·G ∧ b_0 = x_0·R_0` | `b_i0` is the 1-cryptogram, `d_i0 = 1` | `b_i0` is the 0-cryptogram, `d_i0 = 0` |
| π_bit | `A = α·G ∧ (E = α·B ∨ E − G = α·B)` | commits `p_ij` | commits `p_ij` |
| π_ij, branch 1 | `b_j = x_j·R_j ∧ b_← = x_←·R_← ∧ ε` checked | in race, bit **1** (`E − G = α·B`) → `d = 1` | in race, bit **0** (`E = α·B`) → `d = 0` |
| π_ij, branch 2 | `b_j = x_j·Y_j ∧ b_← = x_←·R_← ∧ ε` checked | in race, bit **0** (`E = α·B`) → `d = 0` | in race, bit **1** (`E − G = α·B`) → `d = 1` |
| π_ij, branch 3 | `b_j = x_j·Y_j ∧ b_← = x_←·Y_←` | lost → `d = 0` | lost → `d = 1` |
| Reveal | `R_j* = r·G ∧ b_j* = r·X_j*` | winner holds the 1-cryptogram `x·R` | winner holds the 0-cryptogram `x·R` |
| π_lose | `X_j* = x·G ∧ b_j* = x·Y_j*` | loser holds the 0-cryptogram `x·Y` | loser holds the 1-cryptogram `x·Y` |

So the only change to a proof statement is the `ε` check in branches 1 and 2 of π_ij (bit 0 and bit 1 swap). Other changes:

| Part | Change |
|---|---|
| Tally | `T_j = 1` iff `Σ_i b_ij = O`; `lastDeciding` moves when `T_j = 0`; `T_0 = 0` |
| Price | `winningPrice` = `T_1 … T_c` directly |
| Bids | `[1, 2^c − 2]`: a winning bid of all ones has no deciding position, so every bidder would hold `x·R` at `j* = 0` |
| Roles | the seller becomes the purchaser; the purchaser pays the winning price in `settle` and releases it to the winner in `finalize` (as in SBRAC); `timeoutSettle` slashes the purchaser |

By De Morgan this is the same protocol as the forward one run on the complemented bits `¬p_ij` (with `d_forward = ¬d_reverse`), with the commitments on the real bits `p_ij`. The exclusive-privacy argument is unchanged, with `min` instead of `max`.

### Tamarin model of the reverse auction

`tamarin/auction.spthy` is `tamarin/seal_auction.spthy` with `bit0` and `bit1` swapped everywhere: rules, equations, restrictions and lemma statements. In a symbolic model the two bits are just two distinct constants, so the swap gives exactly the reverse protocol and keeps the structure of every proof:

| Forward (`seal_auction.spthy`) | Reverse (`auction.spthy`) |
|---|---|
| `and2(bit1, y) = y`, `and2(bit0, y) = bit0` | `or2(bit0, y) = y`, `or2(bit1, y) = bit1`: `d = p ∨ d(←j)` |
| `d_i0 = 1`, `!T('0', bit1)` | `d_i0 = 0`, `!T('0', bit0)` |
| `TallyDone1` on `e(bit1) + rest` (OR) | `TallyDone0` on `e(bit0) + rest`, `TallyDone1` on four `e(bit1)` (AND) |
| deciding iff `T_j = 1` (`StatusDeciding`) | deciding iff `T_j = 0` |
| `chk(cg(bit1, x, r), r) = ok` | `chk(cg(bit0, x, r), r) = ok`: the winner holds `x·R`, the 0-cryptogram |
| π_lose accepts `cg(bit0, …)` | π_lose accepts `cg(bit1, …)`: `x·Y`, the 1-cryptogram |
| `AVnetCancel` outputs `cg(bit0, …)` | outputs `cg(bit1, …)`: the cancelling cryptogram is `x·Y` in both |
| `upper_k`: no bid above the price | `lower_k`: no bid below the price |

Names tied to a bit value were swapped with it (`Commit0`/`Commit1`, `DCommit*`, `TallyDone*`, `DPost*`, `tally_one`/`tally_zero`, `alive_3_one`/`alive_3_zero`, `lost_final1`/`lost_final0`); `winner_one` became `winner_zero`, `DZero` became `DOne`, `*max*` became `*min*` (`winner_is_min`, `min_holder_exists`, `min_not_lost`, `honest_min_wins`, `reveal_stall_min_holder`). The concrete runs map accordingly: `executable` uses bids `001, 100, 010, 110` and reaches `Price(001)`, `Winner(B1)`; the privacy model swaps the honest bids `101` and `010` with a colluder holding a bid of at most `001`. The oracle selects `lower_*` like `upper_*`.

Results (2026-12-08, same limits and heuristics as before, two lemmas in parallel):

| Variant | Result | Time |
|---|---|---|
| T3 (default) | 42/42 lemmas verified, incl. `lower_1` … `lower_3`, `price_attained`, `winner_is_min`, `honest_accepted`, `bids_fixed`, `executable` | about 13 min |
| `-D=ACCOUNT` | 55/55 lemmas verified, incl. `not_all_lost`, `lose_sound`, `reveal_stall_attributable`, `reveal_stall_min_holder`, `honest_min_wins` | about 23 min |
| `--diff -D=PRIVACY` | `Observational_equivalence` verified, 13149 steps | 75 s |
| `-D=ONE_HONEST` | falsified, attack in 8 steps (`AVnetCancel_B1`) | 5 s |
| `-D=ONE_HONEST -D=NO_CANCEL` | verified, 11761 steps | 51 s |
| `priv_executable`, both variants | verified on both sides, 8 steps | 3–4 s |

Every lemma took exactly as many steps as in the forward model (e.g. `executable` 157, `lower_3` 518, `stuck_is_real` 10736, `exec_reveal_stall` 151), as expected from a renaming. So every property in *Summary of results (T6)* holds for the reverse auction, with `min` in place of `max`.
