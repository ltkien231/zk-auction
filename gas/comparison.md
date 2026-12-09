# Gas comparison: points in storage vs hashes in storage (G1)

Both versions: Hardhat network, hardfork prague (EIP-2537), solc 0.8.28, optimizer 200 runs, c = 16, the same deterministic bids per n (`scripts/gas-benchmark.ts`).

- **Storage version** (branch `feature/seal`, `gas/nizk-storage.md`): X_ij, R_ij, Q_ij and every b_ij are stored as points (4 slots each); ε_ij as a hash.
- **Hash version** (branch `feature/gas-calldata`, `gas/nizk.md`): one hash per (i, j) of (X_ij, R_ij, Q_ij, hash of ε_ij), and two cryptogram hashes per bidder (latest, and at the latest deciding position). Each call passes the points it needs in calldata and the contract checks them against the hashes. X and R are emitted in BidderAdded, b_ij in CryptogramSubmitted. S_j (column sums) stays in storage.

## Per call (average)

| n | addBidder: storage | addBidder: hash | Δ | submitCryptogram: storage | submitCryptogram: hash | Δ | declareWinner: storage | declareWinner: hash | Δ |
|---|---|---|---|---|---|---|---|---|---|
| 2 | 9,728,312 | 5,168,017 | -46.9% | 781,104 | 656,220 | -16.0% | 138,331 | 124,240 | -10.2% |
| 4 | 9,427,299 | 4,867,097 | -48.4% | 759,132 | 634,100 | -16.5% | 138,343 | 124,228 | -10.2% |
| 8 | 9,276,878 | 4,716,704 | -49.2% | 748,155 | 623,041 | -16.7% | 138,343 | 124,240 | -10.2% |
| 16 | 9,201,666 | 4,641,488 | -49.6% | 742,690 | 617,695 | -16.8% | 138,343 | 124,252 | -10.2% |
| 32 | 9,164,087 | 4,603,839 | -49.8% | 739,925 | 614,746 | -16.9% | 138,343 | 124,240 | -10.2% |
| 64 | 9,145,273 | 4,585,031 | -49.9% | 738,551 | 613,182 | -17.0% | 138,343 | 124,252 | -10.2% |
| 100 | 9,138,487 | 4,578,282 | -49.9% | 738,066 | 613,235 | -16.9% | 138,343 | 124,228 | -10.2% |

## Totals

| n | per bidder (addBidder + c rounds): storage | hash | Δ | whole auction: storage | hash | Δ |
|---|---|---|---|---|---|---|
| 2 | 22,225,981 | 15,667,546 | -29.5% | 49,397,925 | 36,165,709 | -26.8% |
| 4 | 21,573,421 | 15,012,711 | -30.4% | 91,393,095 | 65,034,929 | -28.8% |
| 8 | 21,247,366 | 14,685,368 | -30.9% | 175,385,211 | 122,774,005 | -30.0% |
| 16 | 21,084,711 | 14,524,618 | -31.1% | 343,375,392 | 238,298,862 | -30.6% |
| 32 | 21,002,902 | 14,439,782 | -31.2% | 679,340,331 | 469,205,797 | -30.9% |
| 64 | 20,962,095 | 14,395,943 | -31.3% | 1,351,276,530 | 930,928,808 | -31.1% |
| 100 | 20,947,548 | 14,390,047 | -31.3% | 2,107,219,149 | 1,451,355,795 | -31.1% |

## Deploy

| n | storage | hash | Δ |
|---|---|---|---|
| 2 | 4,579,058 | 4,477,736 | -2.2% |
| 4 | 4,625,318 | 4,523,996 | -2.2% |
| 8 | 4,717,838 | 4,616,516 | -2.1% |
| 16 | 4,902,866 | 4,801,544 | -2.1% |
| 32 | 5,272,934 | 5,171,612 | -1.9% |
| 64 | 6,013,070 | 5,911,748 | -1.7% |
| 100 | 6,845,738 | 6,744,416 | -1.5% |

## Calldata

| call | storage | hash |
|---|---|---|
| addBidder | 23,044 bytes | 23,044 bytes |
| submitCryptogram | 1,252 bytes (b_ij, ε_ij, π_ij) | 2,180 bytes (+ keys at j, opening at ←j) |

The extra calldata is included in the gas numbers above (about 15k gas per submission).

## Where the savings come from

- addBidder: the storage version writes 51 points (X, R, Q for j ∈ [0, c]) = 204 fresh slots plus 3 array lengths, b_i0 (4 slots) and 16 ε hashes. The hash version writes 17 key hashes and 1 cryptogram hash. The proof checks (99 two-term G1MSM calls) and the column sums S_j are the same in both.
- submitCryptogram: the storage version writes b_ij (4 fresh slots, about 88k gas); the hash version overwrites one or two hash slots and pays for the extra calldata and three keccak checks.
- declareWinner: reads from calldata instead of 12 storage slots.

## Trade-offs

- The points are no longer readable from contract state (`getX`, `getR`, `getXColumn`, `getCryptogram` are gone). Clients read X and R from the BidderAdded events, b_ij from CryptogramSubmitted, and ε_ij from the addBidder calldata; `utils/bidder.ts` (`xColumns`, `Bidder.keys`, `Bidder.opening`) does this.
- Public verifiability is unchanged: every point is on-chain (calldata and logs), and the contract accepts only points that match its hashes.
- Clients need access to the logs of the auction. Nodes that prune old history (EIP-4444) may no longer serve them long after the auction; during the auction, and for an archive node or an indexer, this makes no difference.
- The protocol and the proofs are unchanged (same statements, same Fiat-Shamir context), so the Tamarin model applies to both versions.
