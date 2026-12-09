# Formal Verification of the SEAL-Based Reverse Auction with Tamarin

**Status:** December 2026
**Model:** `tamarin/auction.spthy`, reverse auction (with the goal-ranking oracle `tamarin/oracle.py`). The forward model is kept as `tamarin/seal_auction.spthy`.
**Tool:** Tamarin Prover 1.12.0, Maude 3.5.1

## 1. Summary

We built a symbolic model of our SEAL-based sealed-bid auction in Tamarin and proved its main security properties. The auction is a reverse auction (procurement): the lowest bid wins, and the purchaser pays it to the winner. It uses only SEAL's Stage 2 and adds a virtual deciding position `j = 0`. The bounds are 4 bidders, 2 of them dishonest and colluding, and 3-bit bids.

The reverse auction uses SBRAC's encoding: the two AV-net cryptograms swap names, so that `x·R` is the 0-cryptogram and `x·Y` the 1-cryptogram (Section 2.5). The model was first built and proved for the forward auction (highest bid wins, as in SEAL). The reverse model is obtained from it by swapping the two bit values, and every proof was run again.

**What was proved:**

| Property | Result |
|---|---|
| Correctness under collusion | The published price is always the minimum committed bid, even with `n − 2 = 2` colluding dishonest bidders. |
| Winner | Every valid winner claim comes from a bidder holding the minimum bid. Replaying another bidder's reveal does not help. |
| Completeness | Every honest message is accepted. |
| Fairness | Every bit of every bid is committed before the first result bit `T_1` is public. |
| Key secrecy | The adversary never learns an honest bidder's AV-net key `x` or commitment randomness `α`. It learns `r` only after the owner reveals it. |
| Privacy of losing bids | With 2 honest bidders, the colluders cannot tell which honest bidder holds which losing bid, or in which round each dropped out (observational equivalence). |
| Tightness of the collusion bound | With only 1 honest bidder, Tamarin finds an attack (8 steps) based on AV-net cancellation, exactly as SEAL predicts. |
| Accountability | Every stalled round or stalled reveal is attributed to a dishonest bidder. An honest bidder is never blamed. A stalled reveal always has a dishonest minimum-holder to blame. |

**What we found about the protocol:**

1. **SEAL's reveal phase has a gap.** If the winner never reveals, nobody can be blamed, because privacy hides who the winner is. Neither SEAL nor its blockchain follow-up SBRAC addresses this, and a deadline alone does not help. We proposed a loss proof π_lose and proved that it closes the gap.
2. **Non-responsive bidders are left unspecified.** SEAL mentions deposits only as an informal incentive and has no time bounds; SBRAC forfeits deposits for fraudulent data, but without time bounds a bidder that simply stops responding is never detected. We add a deadline to every phase and prove that every stall is attributed to a dishonest bidder and never to an honest one. Deadlines themselves are standard smart-contract practice; the formal attribution result is the contribution.

Both are now implemented in the smart contract and client (Section 5).

**Totals on the final model:** 42 lemmas in the main model and 55 in the accountability variant, all verified (about 13 and 23 minutes, two lemmas in parallel). The privacy runs take 3 to 75 seconds each. The forward model proves the same lemmas with the same number of steps.

---

## 2. Scope and Approach

### 2.1 We model the protocol, not the contract

SEAL assumes a public, authenticated, append-only bulletin board. The model contains only this layer:

- Bidders post messages to a public channel, tagged with their identity.
- A **public verifier** rule checks every proof against data already on the board, computes the result bits `T_j`, the previous deciding position `←j` and the price, and records the results as action facts.
- The adversary sees every message and controls message order.

The model leaves out deposits, payments, gas, storage layout, reverts, transaction ordering and the "first valid claim wins" tie rule. Invalid messages are simply ignored by the verifier, and the winner lemma covers every valid claimant. The link between the model and the contract is tested with Hardhat integration tests.

### 2.2 Bounds

| Parameter | Value | Note |
|---|---|---|
| Bidders `n` | 4 | `B1`, `B2` honest; `B3`, `B4` dishonest: all their keys, bits and messages are chosen by the adversary. This is the maximum collusion `n − 2` that SEAL allows. |
| Bid length `c` | 3 | 3-bit bids. With two dishonest bidders, the tally lemmas did not terminate at `c = 4` (`c = 4` worked for the honest-only model). |

### 2.3 Three variants in one file

| Variant | Flag | Content |
|---|---|---|
| Main | none | correctness, winner, completeness, fairness, key secrecy (trace properties) |
| Accountability | `-D=ACCOUNT` | the main model plus deadlines, blame and π_lose; every main lemma is proved again in this variant |
| Privacy | `--diff -D=PRIVACY` | a reduced model for observational equivalence; sub-variants `-D=ONE_HONEST`, `-D=NO_CANCEL` |

### 2.4 Abstractions

Tamarin's Diffie-Hellman theory has no point addition with cancellation, so the AV-net sum `Σ_i b_ij` cannot be modelled directly. The AV-net algebra (`Σ_i x_ij·Y_ij = O`) is covered by the TypeScript tests instead.

| Object | In the model | How it is checked |
|---|---|---|
| Commitment `ε_ij` | `com(p, α)` | no destructor, so it is binding and hiding |
| Cryptogram `b_ij` | `cg(d, x, r)` | opaque term; `cg(0, …)` stands for `x·R`, `cg(1, …)` for `x·Y` |
| Honest `d = p ∨ s` | `or2(p, s)` (private function) | equations `or2(0, y) = y`, `or2(1, y) = 1` |
| Registration proofs π_key, π_0, π_bit | proof terms `zkKey(V, …)`, `zkCom(V, j, …)` | the verifier pattern-matches them; the adversary must know the witnesses; `V` and `j` inside the term model Fiat-Shamir context binding |
| Round proof π_ij | ideal proof | the verifier builds the statement from its own data and accepts iff it holds |
| Tally of position `j` | multiset of the accepted bits | `T_j = 1` iff all bits are 1 (`T_j = AND_i d_ij`) |
| Winner reveal | `chk(b, r)` | `chk(cg(0, x, r), r) = ok`, checked against the claimant's own `b_ij*` |
| Loss proof π_lose | ideal proof | accepted iff the bidder's own `b_ij*` is a 1-cryptogram |

**Algebraic capability of colluders.** The opaque `cg` term hides one real capability. Anyone who knows `x_kj` for every bidder except `V_i` can compute `V_i`'s cancelling cryptogram `x_ij·Y_ij` (the 1-cryptogram) and compare it with the posted `b_ij`. The privacy model adds this explicitly as a rule (`AVnetCancel`).

### 2.5 From the forward to the reverse auction

In the reverse auction, a bidder still in the race with bit 0 submits `x·R`, which does not cancel; every other bidder submits `x·Y`. The AV-net sum is `O` iff every bidder submitted `x·Y`. Naming `x·R` the 0-cryptogram (as SBRAC does) turns the tally into `T_j = AND_i d_ij`, which is directly bit `j` of the lowest bid:

- `d_ij = p_ij ∨ d_i(←j)` with `d_i0 = 0`;
- position `j` is deciding iff `T_j = 0`;
- the winner holds `x·R` at the last deciding position `j*`, and a loser holds `x·Y`.

The proof formulas are those of SEAL. Only the bit that the commitment check expects in two branches of π_ij is swapped.

In a symbolic model, the two bits are just two distinct constants. Swapping `bit0` and `bit1` throughout the forward model (rules, equations, restrictions and lemma statements) gives exactly the reverse model. For example, "no committed bid is above the price" becomes "no committed bid is below the price". The swap keeps the structure of every proof. This was confirmed: every lemma was proved again on the reverse model, with exactly as many steps as on the forward model.

---

## 3. Results

Times are wall-clock times of single runs, with two runs in parallel (each with 2 cores, 4 GB), including about 25 s of precomputation per run.

### 3.1 Correctness, winner and completeness

| Property | Lemma | Result |
|---|---|---|
| No committed bid (honest or dishonest) is below the price | `lower_1`, `lower_2`, `lower_3` | verified (129 / 238 / 518 steps, 32–43 s) |
| The price is a committed bid | `price_attained` | verified (86 steps, 29 s) |
| A valid claimant holds the minimum bid | `winner_is_min` | verified (342 steps, 42 s) |
| Every honest message is accepted | `honest_accepted` | verified (358 steps, 37 s) |
| A full run with two dishonest bidders reaches a price and a winner (bids `001`, `100`, `010`, `110`, price `001`) | `executable` | verified (157 steps, 177 s) |
| A dishonest bidder's cryptogram can be accepted | `exec_dishonest_accepted` | verified (35 steps, 30 s) |

**Proof structure.** Tamarin cannot do induction over bit positions. The correctness argument of SEAL is therefore split into a chain of reusable helper lemmas, one per proof step:

| Helper lemmas | Content | Step in SEAL's argument |
|---|---|---|
| `check_in_race`, `check_out` | in the race, `d = p`; after losing, only `d = 1` is accepted | soundness of π_ij |
| `round_bit`, `round_bidbit` | the bit used in round `j` is the committed bit | link between `b_ij` and `ε_ij` |
| `status_*` | `d_i0 = 0`; the race status is updated at deciding positions | `d_ij = p_ij ∨ d_i(←j)` |
| `tally_*`, `step_*` | `T_j = AND_i d_ij`, computed only after all 4 bidders posted | AV-net correctness (abstracted) |
| `in_race_k`, `race_k` | a bidder is in the race at round `k` iff its bid prefix equals `T_1 … T_{k−1}` | core invariant |
| `alive_k`, `winner_zero` | some bidder is always still in the race | the price is attained by a real bid |
| `lower_k`, `price_attained` | the price is the minimum | correctness theorem |

### 3.2 Privacy of losing bids

The full model did not terminate in diff mode. Privacy is therefore proved on a reduced model that reuses the verifier results of Section 3.1:

- Honest bidders publish their commitments and cryptograms exactly as in the protocol, with the bid as a `diff` term.
- Colluders may contribute any bit to the tally at every position. This adversary is **stronger** than the real one, so the result carries over.
- **Setup:** honest `H1` bids `diff(101, 010)` and `H2` bids `diff(010, 101)`, i.e. the two losing bids are swapped (the standard swap formulation of vote privacy, Delaune, Kremer and Ryan). A colluder holds the lowest bid, so price and winner are equal on both sides.

| Run | Result | Time |
|---|---|---|
| 2 honest bidders, swapped bids | **verified** (13 149 steps) | 75 s |
| 1 honest bidder (`-D=ONE_HONEST`, 3 colluders) | **attack found** (8 steps, via `AVnetCancel`) | 5 s |
| 1 honest bidder without the cancellation rule (control) | verified (11 761 steps) | 51 s |
| Sanity: a full run exists on both sides (`priv_executable`) | verified | 3–4 s |

These runs use 4 cores and 8 GB each.

**Interpretation:**

- With 2 honest bidders, the colluders learn neither who holds which losing bid nor where each honest bidder dropped out of the race.
- With 1 honest bidder, the colluders rebuild its 1-cryptogram `x·Y` and compare it with the posted one, so they learn its race status in every round.
- The control run shows that the attack comes from AV-net cancellation, not from the abstraction.
- With 2 honest bidders, the cancellation rule can never fire, since the adversary lacks the other honest key. So the positive result is not obtained by leaving the rule out.

### 3.3 Accountability (`-D=ACCOUNT`)

The main model plus deadlines, blame and π_lose:

- After a round deadline, a timeout records `Stuck(j)` and `Blame(V, j)`.
- **Contract behaviour as restrictions:** no submission is accepted after the deadline (`LateRound`), and only bidders without an accepted submission are blamed (`RoundBlame`).
- **Assumption `honest_responsive`:** honest bidders submit before the deadline.
- **Reveal phase:** each bidder either reveals `r_ij*` or posts π_lose. If nobody has won by the deadline, every bidder that did neither is blamed.

| Property | Lemma | Result |
|---|---|---|
| A round can stall; the honest bidders are accepted and the staller is blamed | `exec_round_stall` | verified (27 steps, 66 s) |
| A silent dishonest winner is blamed; the losers clear themselves with π_lose | `exec_reveal_stall` | verified (151 steps, 518 s) |
| An honest bidder is never blamed | `honest_never_blamed` | verified (78 steps, 34 s) |
| A stalled round blames a dishonest bidder without a submission | `round_stall_attributable` | verified (13 steps, 37 s) |
| A blamed round really cannot complete | `stuck_is_real` | verified (10 736 steps, 204 s) |
| The winner cannot pretend to lose | `lose_sound` | verified (2 steps, 34 s) |
| Not every bidder can prove a loss | `not_all_lost` | verified (22 steps, 33 s) |
| A stalled reveal blames a dishonest bidder | `reveal_stall_attributable` | verified (26 steps, 33 s) |
| A stalled reveal always has a dishonest minimum-holder that neither revealed nor proved a loss | `reveal_stall_min_holder` | verified (32 steps, 32 s) |
| An honest minimum-holder always wins before the reveal deadline | `honest_min_wins` | verified (4 steps, 32 s) |

Liveness ("the auction always terminates") is not a trace property. The model proves the closest trace properties instead: every stall is attributable to a dishonest bidder, and termination is reachable.

### 3.4 Fairness and secrecy

These were added after a review of the properties against the *Property Specification* and *Accountability* chapters of the Tamarin manual.

**Fairness.** As in the contract, where `addBidder` commits all bits in one transaction and round 1 opens only after registration, the verifier accepts a round message only after the bidder has committed its whole bid. The lemmas show that no bid can change once the results start to become public:

| Property | Lemma | Result |
|---|---|---|
| A round message is accepted only after the whole bid is committed | `committed_check` | verified (50 steps, 31 s) |
| All bits are committed before that point | `committed_bits` | verified (410 steps, 39 s) |
| All bits of all bids are committed before `T_1` is public | `bids_fixed` | verified (26 steps, 30 s) |

**Key secrecy** (the manual's secrecy template):

| Property | Lemma | Result |
|---|---|---|
| The adversary never learns an honest bidder's `x_ij` or `α_ij` | `honest_secret_keys` | verified (53 steps, 41 s) |
| The adversary learns `r_ij` only after the owner reveals it | `honest_secret_r` | verified (61 steps, 39 s) |

The bid bits themselves cannot be stated as secrecy, because `0` and `1` are public constants. Bid privacy therefore requires observational equivalence (Section 3.2).

### 3.5 Not proved

- **`winner_authentic`**, non-injective agreement in Lowe's hierarchy: an honest bidder is declared winner only after it revealed. The proof timed out at 600 s (forward model), and splitting it into helper lemmas did not help.
  - **Manual argument:** a valid claim needs `r` with `chk(b, r) = ok` for the claimant's own `b`. By `honest_secret_r`, the adversary knows an honest bidder's `r` only after that bidder revealed it.
- **Manual templates that do not apply:**
  - injective agreement: one auction session only;
  - perfect forward secrecy: no long-term keys;
  - aliveness and weak agreement: weaker than what is argued above.

---

## 4. Findings About the Protocol

1. **Exclusive privacy needs at least 2 honest bidders,** as SEAL states. Tamarin verifies privacy with `n − 2` colluders and finds an attack with `n − 1`.
2. **SEAL's reveal phase cannot attribute a silent winner.** Privacy hides the winner's identity, so a winner who never reveals cannot be distinguished from the losers.
   - **Proposed fix, π_lose:** a Chaum-Pedersen proof that the bidder's cryptogram at the last deciding position `j*` is `x·Y`, i.e. `X_ij* = x·G ∧ b_ij* = x·Y_ij*`. In the reverse auction this is the 1-cryptogram. The winner holds `x·R` and cannot produce the proof without the discrete logarithm of `Y_ij*`.
   - **Why it works:** every loser can clear itself; `not_all_lost` shows that some bidder cannot; `reveal_stall_min_holder` shows that this bidder holds the minimum bid.
   - **Privacy cost:** π_lose reveals only "I did not win".
   - **Novelty:** neither SEAL nor SBRAC discusses a silent winner. SEAL says only that the winner "can come forward" to prove it won. Adding a deadline is not enough: after it passes, it is still unknown whom to blame.
3. **Non-responsive bidders are left unspecified.**
   - SEAL mentions deposits only as an incentive ("in practice, bidders often pay a deposit and get it refunded after showing that they have honestly followed the auction rules") and specifies no deadlines or timeouts.
   - SBRAC forfeits the deposit of a bidder that "submits data fraudulently" and divides it among the other participants, but it has no time bounds either, so a bidder that stops responding is never detected and the auction and all deposits stay frozen.
   - We add a deadline to every phase. Deadlines are standard smart-contract practice. The contribution is the formal result: with these deadlines (and π_lose), every stall is attributed to a dishonest bidder, and an honest bidder is never blamed (Section 3.3).

The findings do not depend on the direction of the auction: the forward model proves them with the same lemmas.

---

## 5. Consequences for the Implementation

Findings 2 and 3 have been implemented in the smart contract (`contracts/Auction.sol`), the client (`utils/bidder.ts`, `utils/nizk.ts`) and the tests. The contract and client implement the reverse auction. 82 tests pass, including tests against `min(bids)` and tests in which a bidder submits the wrong cryptogram or a forged registration proof.

| Extension | Implementation |
|---|---|
| E1: deadlines and round timeout | registration deadline and one deadline per round, set when the round opens; `timeoutRegistration()` refunds everyone; `timeoutRound()` slashes the bidders without a submission |
| E2: π_lose | `proveLoss(proof)`, verified on-chain with the generic NIZK verifier |
| E3: reveal timeout | `timeoutReveal()` slashes every bidder that neither revealed nor proved a loss |
| Beyond the model | the purchaser pays the winning price in `settle` before a settle deadline; otherwise `timeoutSettle()` slashes the purchaser's deposit. Pull payments (`withdraw`), so that a recipient rejecting ETH cannot block a timeout. Slashed deposits are split among the non-blamed bidders (as in SBRAC). |

**Two-stage reveal.** The winner may reveal until the reveal deadline. Only if nobody revealed does a loss window open for π_lose. In the normal case, losers therefore never pay for a loss proof.

**Matching the model.** The contract implements the model's restrictions directly:

| Restriction | Contract |
|---|---|
| `LateRound` | `submitCryptogram` rejects calls after the round deadline |
| `RoundBlame` | `timeoutRound` slashes exactly the bidders without a submission for the current round |
| `LateReveal` | `declareWinner` rejects calls after the reveal deadline |
| `LateLose` | `proveLoss` rejects calls after the loss deadline |
| `RevealStuckNoWinner` | `timeoutReveal` requires that no winner was declared |
| `RevealBlame` | `timeoutReveal` slashes exactly the bidders without a loss proof |

The contract splits the model's single reveal deadline into two and only forbids additional behaviour. Every contract run is therefore a run of the model, with the model's deadline placed at the loss deadline, and the accountability lemmas still apply.

**Deadline lengths.** The model only assumes that honest bidders act in time (`honest_responsive`), and the deadline length is what makes this assumption realistic. The tests use 15 minutes for every phase. A deployment needs different lengths per phase: registration involves people, rounds only an online client. The thesis will discuss this as a synchrony assumption.

---

## 6. Limitations and Assumptions

**The model trusts:**

- perfect DDH hiding, and perfect NIZK soundness and zero-knowledge (symbolic model);
- the contract implements the bulletin board and the verifier faithfully (Hardhat tests);
- the fixed bounds `n = 4`, `c = 3`;
- the AV-net algebra `Σ_i x_ij·Y_ij = O` (TypeScript tests).

**Limits of the results:**

- π_ij and π_lose are ideal proofs in the model. Their Fiat-Shamir context binding and soundness are covered by unit tests of the implementation, not by Tamarin.
- The tally abstracts away `Y_ij` and the bidder index.
- **Privacy:**
  - It is proved on a reduced model with one pair of swapped losing bids (`101`, `010`) and a colluder holding the minimum. The composition with the main model is argued, not machine-checked.
  - It is symbolic: AV-net cancellation is the only algebraic capability of the colluders that is modelled, and we cannot prove that no other capability exists.
- **Accountability:** the contract's blame rule and the responsiveness of honest bidders are restrictions, not proved properties.

**Possible extensions (not done):**

- **Broader privacy:** an honest winner, and non-swap formulations that hide bid values and not just their link to bidders. This risks non-termination, as in the first attempts.
- **Tamarin's built-in accountability lemmas:** these would prove that blame is minimal and unique, instead of stating the blame rule as a restriction.

---

## 7. Methodology: Making the Proofs Terminate

Most of the effort went into making the proofs terminate rather than into describing the protocol (about 20 rules). This work was done on the forward model, and the reverse model inherits all of it through the bit swap. Every fix falls into one of three kinds, and none changes the protocol's semantics:

- an equivalent reformulation;
- redundant information that is already true;
- search control (oracle, hidden lemmas, no precomputation), which does not affect soundness.

| Problem | Fix | Effect (forward model) |
|---|---|---|
| An `n`-party sum breaks the finite variant property | tally as a multiset of wrapped bits | `upper_1` (now `lower_1`): timeout at 400 s → 32 s |
| Duplicate state nodes | state facts with fresh ids; once-only actions | `executable`: timeout at 400 s → 23 s |
| Disjunctive restrictions or conclusions cause early case splits | separate rules per bit value; split lemmas (`upper_k` / `lower_k`, `price_attained`) | |
| `T_j` not known to be a bit | separate tally rules for result 0 and 1 | precomputation 65 s → 3 s |
| Wrong goal order | per-lemma goal-ranking oracle | |
| Too many reusable lemmas visible | each lemma sees only the 1–6 lemmas its proof needs | resolved most remaining timeouts |
| Round proof as a proof term: source saturation does not terminate | ideal proof checked by the verifier rule | |
| Full model in diff mode does not terminate | reduced privacy model with a swap diff | no result in 10 min → 74 s |
| The commit-before-rounds rule multiplies precomputed sources | no precomputation on its premises | precomputation 206 s → 25 s |

**Lessons:**

1. Diagnose before changing the model: log the goals passed to the oracle, use bounded proofs, and time reduced copies of the model.
2. In diff mode, avoid equations in rules whose outputs are combined, and choose the diff as a permutation, so that aggregated values are equal on both sides.
3. Small changes have large effects. One redundant premise turned a timeout into seconds; one new premise slowed every run by 3 minutes.
4. A protocol variant that is a renaming of the original can reuse the whole proof effort. Here the reverse auction is a swap of the two bits; building it from the forward model took about an hour of editing and 40 minutes of proof runs.

---

## 8. Reproducibility

- **Hardware:** Apple M1 (8 cores, 16 GB).
- **Resource limits:** every run is limited to 4 cores and 8 GB, with a hard timeout. Unbounded runs froze the machine.
- **One lemma per run:**

```sh
perl -e 'alarm shift; exec @ARGV' 300 nice -n 10 \
  tamarin-prover +RTS -N4 -M8G -RTS --derivcheck-timeout=1 \
  [--heuristic=o --oraclename=tamarin/oracle.py] [-D=ACCOUNT] \
  --prove=<lemma> tamarin/auction.spthy
```

- **Forward model:** the same commands on `tamarin/seal_auction.spthy`.
- **Privacy:** `--diff -D=PRIVACY [-D=ONE_HONEST [-D=NO_CANCEL]] --prove=Observational_equivalence`, with the default heuristic. Each run takes under 2 minutes.
- **Heuristics:** most main-model lemmas use the oracle. `executable`, `exec_dishonest_accepted`, `tally_all` and most accountability lemmas use the default heuristic.
