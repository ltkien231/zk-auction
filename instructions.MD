# Sealed-Bid Reverse Auction on Blockchain

## Overview

Implementation of a smart-contract-based, privacy-preserving sealed-bid reverse auction based on the SBRAC paper, using **BLS12-381 elliptic curve cryptography** via EIP-2537 precompiles (available since the Ethereum Prague upgrade, May 2025).

**Auction type:**

- Reverse auction: lowest bid wins
- Purchaser procures, bidders are suppliers
- Sealed-bid: bid values remain private

---

## Design Goals

The scheme simultaneously achieves:

1. **Decentralization** — no trusted auctioneer; smart contract replaces the auctioneer.
2. **Bid confidentiality** — bids are hidden via Pedersen commitments; only the winning bid is ever revealed.
3. **Privacy of losing bids** — even after the auction, losing bid values remain private as long as at least one honest bidder exists.
4. **Collusion resistance** — guaranteed under the DDH assumption; all-but-one collusion cannot expose the honest bidder's bid.
5. **Public verifiability** — all data is on-chain; anyone can verify correctness using ZK proofs.
6. **Fairness** — binding commitments prevent bid changes after submission.
7. **Non-repudiation** — immutable on-chain records.

---

## Cryptographic Primitives

| Primitive | Purpose |
|---|---|
| **Pedersen Commitment** `C = bid·G + r·H` | Commit to bid without revealing it; hiding and binding under DDH |
| **NIZK (Schnorr-based, Fiat-Shamir)** | Prove knowledge of commitment secret; prove correct AV-net bit encoding |
| **Anonymous Veto Network (AV-net)** | Aggregate bits across all bidders without revealing individual bits |

**Curve: BLS12-381 (G1 group)**
- 128-bit security level; IETF-standardized (RFC 9380)
- Used in Ethereum's consensus layer (beacon chain validator signatures)
- EVM-native since Prague (EIP-2537): `G1ADD` (0x0b, 375 gas), `G1MSM` (0x0c, 12 000 gas/pair)

**Group parameters:**
- `G` — standard BLS12-381 G1 generator point
- `H` — `hashToCurve("SBRAC_H")` via RFC 9380; verifiably random, no known discrete log w.r.t. `G`
- `Fr` — scalar field (~255-bit prime order `r`)
- `L = 16` — bid bit-length
- `N = 4` — number of bidders (configurable via whitelist)

**Point encoding (EIP-2537):**
Each G1 point is 128 bytes: two Fp coordinates, each encoded as 64 bytes (`16 zero bytes || 48-byte big-endian Fp value`). Stored in Solidity as `struct G1Point { bytes32 x_a; bytes32 x_b; bytes32 y_a; bytes32 y_b; }`.

---

## Protocol Phases

### Phase 1: Deploy Contract
- Purchaser deploys `Auction.sol` with the bidder whitelist, `G_POINT`, `H_POINT`, and a required ETH deposit.
- `H_POINT` is computed off-chain via `bls12_381.G1.hashToCurve("SBRAC_H")` and passed to the constructor.

### Phase 2: Add Bidders (`addBidder`)
- Each whitelisted bidder calls `addBidder`, submitting:
  - `_commitment` — Pedersen commitment `C = bid·G + r·H` (G1 point)
  - `_publicXs[L]` — per-bit AV-net public keys `X_ij = x_ij·G` (G1 points)
  - `_publicSs[L]` — per-bit AV-net public keys `S_ij = s_ij·H` (G1 points)
- Bidder pays the same deposit as the purchaser.
- Once submitted, a bid cannot be withdrawn.

### Phase 3: Calculate Clearing Price (`submitBitCommitment`)
- Conducted bit-by-bit from MSB to LSB over `L` rounds.
- In each round, every bidder submits a **bit cryptogram** (AV-net round-2 value):
  - **bit = 0** (winner at this position): `s_j · T_i`
  - **bit = 1** (loser at this position): `x_j · T_i`
  - where `T_i = (∑_{k<i} X_k[j]) - (∑_{k>i} X_k[j])` (computed off-chain)
  - Losers continue submitting bit-1 encodings for remaining rounds, hiding when they lost.
- When all `N` bidders have submitted for a bit position, the contract sums all G1 points:
  - Sum `== point at infinity` → all bidders have bit `1` → clearing price bit = `1`
  - Sum `!= point at infinity` → at least one bidder has bit `0` → clearing price bit = `0`
- After all `L` bits, `clearingPrice` is assembled from `clearingPriceBits` (MSB-first).

### Phase 4: Declare Winner (`declareWinner`)
- The bidder whose bid equals the clearing price calls `declareWinner` with their randomness `r`.
- Contract verifies on-chain via EIP-2537 precompiles: `clearingPrice·G + r·H == commitments[BID]`
- If valid, `winner` is set.

### Phase 5: Refund Losers (`refundLosers`)
- Purchaser calls `refundLosers`, sending `clearingPrice` ETH.
- Contract returns deposits to all non-winning bidders.

### Phase 6: Finalize (`finalize`)
- Purchaser calls `finalize` after delivery.
- Contract pays winner `deposit + clearingPrice` and returns the purchaser's deposit.

---

## Project Structure

```
contracts/
  BLS12381.sol         # Library: G1ADD, G1MSM, MAP_FP_TO_G1 precompile wrappers (EIP-2537)
  Auction.sol          # Main SBRAC smart contract

utils/
  constants.ts         # Curve params: G_POINT, H_POINT, G_ZERO, Fr, Fp, L, N
  math.ts              # EC operations: scalarMul, pointAdd/Sub, pedersenCommit,
                       # pointToViem/viemToPoint encoding helpers
  bidder.ts            # Bidder class: key gen, commitment, AV-net tally key + cryptograms
  index.ts             # Re-exports

test/
  Auction.ts           # Integration tests (full 6-phase auction flow)
  math.test.ts         # Unit tests: bit helpers, EC roundtrip, Pedersen commitment
```

---

## Bidder Off-Chain Computation (`Bidder` class)

Each bidder instantiates a `Bidder(id, bid)` which:
1. Generates a random scalar `salt` and computes `commitment = bid·G + salt·H` (G1 point).
2. For each bit position `j ∈ [0, L)`:
   - Generates private scalars `x_j`, `s_j` and public keys `X_j = x_j·G`, `S_j = s_j·H`.
3. After all bidders have joined, calls `computeBitCommitments(allPubXs)`:
   - Fetches all public keys from `contract.getPublicXs()`.
   - Computes tally key `T_i = (∑_{k<i} X_k[j]) - (∑_{k>i} X_k[j])` for each bit `j`.
   - Computes `bitZeroCommitment[j] = s_j · T_i` (submitted when bid bit = 0).
   - Computes `bitOneCommitment[j]  = x_j · T_i` (submitted when bit = 1 or already lost).

---

## Key Invariants

- All scalars are elements of Fr (mod `r`, ~255-bit). Bids and randomness must be `< r`.
- `G` and `H` are independent generators with no known discrete log relationship.
- Identity element (point at infinity) = `G1.Point.ZERO`; represented as `(0,0,0,0)` in the contract.
- AV-net correctness: sum of all bit cryptograms equals the point at infinity iff all bidders have bit `1` at that position (telescoping cancellation of `x_i · T_i` terms).
- `N` (number of bidders) must match `whitelist.length` passed to the constructor.
- Bit ordering: MSB-first (`bidBinary[0]` = MSB, `clearingPriceBits[0]` = MSB).
- `intToBits`/`bitsToInt` in `math.ts` use LSB-first order (only used in unit tests, not in the auction protocol).

---

## Viem / Contract Interface Notes

- G1 points passed to the contract are objects `{ x_a, x_b, y_a, y_b }` with `bytes32` hex strings.
- **Mapping auto-getters** (e.g. `commitments([id])`, `publicXs([i,j])`) return a **flat array** `[x_a, x_b, y_a, y_b]` — access by index, not by name.
- **Explicit function returns** (e.g. `getPublicXs()`) return **named objects** `{ x_a, x_b, y_a, y_b }`.
- `viemToPoint()` handles both formats transparently.

---

## Implementation Notes

- ZK proof verification is **omitted** in the smart contract (TODO); proofs are generated off-chain but not verified on-chain.
- Per-bidder submission ordering and round gating are not enforced (TODOs in `submitBitCommitment`).
- `BIT_LENGTH = 16` is a compile-time constant in Solidity.
- Hardhat is configured with `hardfork: "prague"` so the local test node exposes the EIP-2537 precompiles.
- `@noble/curves` v2.x API: use `G1.Point` (not `G1.ProjectivePoint`), `G1.Point.ZERO` for identity, `utils.randomSecretKey()` for random scalars.
