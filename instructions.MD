# Sealed-Bid Auction on Blockchain (SEAL-based)

## Overview

Implementation of a smart-contract-based, privacy-preserving sealed-bid auction based on the **SEAL** paper (Bag, Hao, Shahandashti, Ray — *SEAL: Sealed-Bid Auction without Auctioneers*, IEEE TDSC), using **BLS12-381 elliptic curve cryptography** via EIP-2537 precompiles (available since the Ethereum Prague upgrade, May 2025).

The project previously followed SBRAC. It switched to SEAL because SBRAC does not link the per-bit AV-net cryptograms to the committed bid, so a bidder can submit inconsistent bits and break the auction without being identified. SEAL commits every bit and proves, every round, that each cryptogram is consistent with the commitment and with the bidder's race status.

**Roadmap:**

1. **Current target — forward auction (max):** the highest bid wins (first-price), exactly as in SEAL.
2. **Later — reverse auction (min):** the lowest bid wins. Only start once step 1 works end to end (see *Future: Switch to Reverse Auction*).

**Out of scope for now:** Tamarin formal verification (`tamarin/`). NIZK proofs are specified below but implemented only after the auction works without them.

**Auction type (current):**

- Forward auction: highest bid wins
- The seller auctions an item; bidders are buyers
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
| `d_ij` | bit actually submitted: `d_ij = p_ij ∧ d_i(←j)` |
| `b_ij` | cryptogram encoding `d_ij` |
| `T_j` | `j`-th bit of the winning bid: `T_j = OR_i d_ij` |
| `←j` | latest deciding position before `j` (largest `k < j` with `T_k = 1`; `k = 0` if none) |
| `j*` | last deciding position overall (largest `j` with `T_j = 1`) |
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

---

## NIZK Proofs

All proofs are non-interactive via Fiat-Shamir. The challenge is

`e = keccak256(domain || chainId || contractAddress || i || j || all statement points || all first-message points) mod r`.

Every proof must bind its full context so it cannot be replayed for another bidder, another position, or another auction.

### π_key: Schnorr PoK (registration)

For each `X_ij` and `R_ij`, `j ∈ [0, c]`: knowledge of `x_ij` such that `X_ij = x_ij·G`, and of `r_ij` such that `R_ij = r_ij·G`.

### π_bit: `ε_ij` encodes a bit (registration), 1-out-of-2 CDS

- bit 0: `A_ij = α_ij·G ∧ E_ij = α_ij·B_ij`
- bit 1: `A_ij = α_ij·G ∧ E_ij − G = α_ij·B_ij`

### π_0: virtual 1-cryptogram (registration), Chaum-Pedersen

`X_i0 = x_i0·G ∧ b_i0 = x_i0·R_i0`

### π_ij: cryptogram correctness (every round), 1-out-of-3 CDS

Let `← = ←j`. Each branch is an AND of Chaum-Pedersen statements sharing one challenge. A shared witness uses one response.

| Branch | Meaning | current `b_ij` | previous `b_i←` | `ε_ij` |
|---|---|---|---|---|
| 1 | in race, `p = 1` → `d = 1` | `X_ij = x_ij·G ∧ b_ij = x_ij·R_ij` | `X_i← = x_i←·G ∧ b_i← = x_i←·R_i←` | bit 1 |
| 2 | in race, `p = 0` → `d = 0` | `X_ij = x_ij·G ∧ b_ij = x_ij·Y_ij` | `X_i← = x_i←·G ∧ b_i← = x_i←·R_i←` | bit 0 |
| 3 | already lost → `d = 0` | `X_ij = x_ij·G ∧ b_ij = x_ij·Y_ij` | `X_i← = x_i←·G ∧ b_i← = x_i←·Y_i←` | not checked |

This forces exactly `d_ij = p_ij ∧ d_i(←j)`. Requirements when implementing:

- `←j` must be computed by the contract from the public `T` history, never taken from input.
- The simulated branches must use uniformly random challenges and responses, otherwise the proof reveals `d_ij`.
- All points must be validated as on-curve and in the subgroup, and must not be `O`.

---

## Protocol Phases

### Phase 1: Deploy Contract

- The seller deploys `Auction.sol` with the bidder whitelist, `G_POINT`, and a required ETH deposit.

### Phase 2: Register Bidders (`addBidder`)

Each whitelisted bidder `V_i` submits, in one transaction:

- `ε_ij` and `π_bit` for `j ∈ [1, c]` (commits the whole bid)
- `X_ij, R_ij` and `π_key` for `j ∈ [0, c]` (all AV-net keys are published up front, so each bit then needs only one round)
- `b_i0` and `π_0`
- a deposit equal to the seller's

Once submitted, a bid cannot be changed or withdrawn. Bids must be in `[1, 2^c − 1]`: a winning bid of 0 has no real deciding position, so every bidder could claim the win.

### Phase 3: Compute Winning Price (`submitCryptogram`)

- Runs bit by bit from MSB (`j = 1`) to LSB (`j = c`), one round per bit.
- In round `j`, every bidder computes `Y_ij`, `d_ij = p_ij ∧ d_i(←j)`, `b_ij`, and `π_ij`, and submits `(b_ij, π_ij)`.
- Once all `n` bidders have submitted for position `j`, the contract sums `Σ_i b_ij`:
  - Sum `== O`: `T_j = 0`
  - Sum `!= O`: `T_j = 1`, and position `j` becomes the new `←` for later rounds.
- After all `c` bits, `winningPrice` is assembled from `T_1 … T_c` (MSB-first).
- A loser keeps submitting 0-cryptograms (branch 3), so nobody learns when they lost.

### Phase 4: Declare Winner (`declareWinner`)

- The winner `V_w` is the bidder with `d_wj* = 1` at the last deciding position `j*`.
- `V_w` reveals `r_wj*`. The contract checks `R_wj* == r_wj*·G` and `b_wj* == r_wj*·X_wj*`, which proves that `b_wj*` is a 1-cryptogram.
- Tie: if more than one bidder has `d_ij* = 1` (equal highest bids), the first valid `declareWinner` transaction wins. Later claims are rejected (`winner` already set).
  - Only bidders that are actually tied can claim: the check uses the caller's own `R_ij*`, `X_ij*`, `b_ij*`, so copying another bidder's `r_wj*` from the mempool does not work. Among tied bidders, the order is decided by transaction ordering (gas price / MEV).

### Phase 5: Settlement (`settle`)

- The winner pays `winningPrice` into the contract.
- The contract refunds the deposits of all losing bidders.

### Phase 6: Finalize (`finalize`)

- The seller calls `finalize` after delivering the item.
- The contract pays the seller `winningPrice` plus the seller's deposit, and returns the winner's deposit.

---

## Project Structure

```
contracts/
  BLS12381.sol         # Library: G1ADD, G1MSM, MAP_FP_TO_G1 precompile wrappers (EIP-2537)
  Auction.sol          # Main SEAL smart contract

utils/
  constants.ts         # Curve params: G_POINT, G_ZERO, Fr, Fp, BIT_LENGTH (c), N (n in tests)
  math.ts              # EC operations: scalarMul, pointAdd/Sub, pointToViem/viemToPoint helpers
  protocol.ts          # Pure protocol functions (no mutation): createBidder, computeRound, tally, ...
  bidder.ts            # Bidder class: stateful client wrapper over protocol.ts (owns the d history)
  simulator.ts         # Off-chain auction simulator built on Bidder (runAuction)
  index.ts             # Re-exports

test/
  Auction.ts           # Integration tests (full 6-phase auction flow, ties, misuse)
  protocol.test.ts     # Simulator vs max(bids), primitives, edge cases
  bidder.test.ts       # Bidder class through viem encoding, misuse
  math.test.ts         # Unit tests: bit helpers, EC roundtrip
```

---

## Bidder Off-Chain Computation (`Bidder` class)

Each bidder instantiates a `Bidder(p, c)` and calls `setIndex(i)` with the index assigned by the contract (`bidderIndex`). The class:

1. Splits `p` into bits `p_i1 … p_ic` (MSB-first).
2. For each `j ∈ [1, c]`: samples `α_ij, β_ij` and computes `ε_ij` and `π_bit`.
3. For each `j ∈ [0, c]`: samples `x_ij, r_ij` and computes `X_ij, R_ij` and `π_key`.
4. Computes `b_i0 = x_i0·R_i0` and `π_0`.
5. After all bidders have joined, fetches all `X_kj` and computes `Y_ij = Σ_{k<i} X_kj − Σ_{k>i} X_kj`.
6. In round `j`: reads `T_1 … T_{j−1}` from the contract to get `←j` and `d_i(←j)`, then computes `d_ij`, `b_ij`, and `π_ij`.
7. If it is the winner (`d_ij* = 1`), reveals `r_ij*` in `declareWinner`.

---

## Key Invariants

- All scalars are elements of Fr (mod `r`, ~255-bit).
- Bids satisfy `1 ≤ p_i ≤ 2^c − 1`.
- Identity element (point at infinity) = `G1.Point.ZERO`; represented as `(0,0,0,0)` in the contract.
- AV-net correctness: `Σ_i x_ij·Y_ij = O`, so `Σ_i b_ij = O` iff all `d_ij = 0`.
- `d_ij = p_ij ∧ d_i(←j)`, with `d_i0 = 1` for all `i`.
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

- NIZK is **deferred**: build the auction without proofs first, and implement NIZK (generation in `utils/bidder.ts`, on-chain verification in `Auction.sol`) only once the system works end to end. The NIZK Proofs section is the spec for that later step.
- Round gating is enforced in `submitCryptogram`: rounds run in order `j = 1 … c`, each bidder submits once per round, and round 1 opens only after all `n` bidders registered.
- On-chain storage: `X_ij`, `R_ij`, `b_ij` are stored; `ε_ij` is stored only as `epsilonHash[i] = keccak256(abi.encode(ε_i1 … ε_ic))`. When NIZK is added, `ε_ij` is passed back in calldata and checked against the hash.
- The contract stores `T` with `T[0] = 1` (`getT()`), which is the format `Bidder.cryptogram` expects.
- `BIT_LENGTH = 16` is a compile-time constant in Solidity.
- Hardhat is configured with `hardfork: "prague"` so the local test node exposes the EIP-2537 precompiles.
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

### Step 6: NIZK

Add one proof type at a time: `π_key`, then `π_bit` and `π_0`, then `π_ij`. Write negative (soundness) tests alongside each one.

### Step 7: Reverse auction (min)

See *Future: Switch to Reverse Auction*.

---

## Future: Switch to Reverse Auction (min)

Only after the forward auction works end to end. Swap the roles of 0 and 1:

- A deciding position is a round with `AND_i d_ij = 0`, i.e. some in-race bidder has bit 0.
- `d_ij = p_ij ∨ d_i(←j)`, with `d_i0 = 0`. A bidder who has lost submits 1s.
- Branches of `π_ij` and the winner reveal are mirrored accordingly. The same exclusive-privacy argument applies, with `min` instead of `max`.
