# Thesis report progress

Report: `../internship2/` (`main.tex`, `ref.bib`, one `chapter_*.tex` per chapter). One section per chapter. Status values: **done**, **open**.

# Background chapter (`chapter_background.tex`)

## 1. Content to add (missing but used later in the thesis)

### a. Hardness assumptions beyond DLP: **done**

Added as "Diffie-Hellman Problems" and "Security Level", in multiplicative notation.

- **CDH and DDH**, and how they relate (DLP ⇒ CDH ⇒ DDH). SEAL's commitment hiding and the privacy of losing bids rest on DDH, not DLP.
- **Security level**: why a group of order about 2^255 gives 128-bit security against Pollard's rho, with a table comparing key sizes for finite fields and elliptic curves. This also explains why BLS12-381 was chosen over alt_bn128.

### b. Notation subsection: **open**

TODO at the top of the chapter.

- The background uses multiplicative notation (`g^x`). The implementation, EIP-2537 and the architecture chapter use additive notation (`x·G`).
- Add the mapping table from instructions.MD, and say that the thesis uses additive notation from then on.
- The DH section already ends with a one-line note on additive notation.

### c. Commitments: formal properties and the scheme SEAL uses: **open**

- Define perfect vs computational hiding and binding, and state that no scheme can have both perfectly.
- The Pedersen section is unfinished: it is missing the opening phase, the properties, and the requirement that the discrete log of `h` with respect to `g` is unknown. Pedersen is perfectly hiding and computationally binding.
- Add the SEAL bit commitment `ε = ((αβ + p)·G, α·G, β·G)`, which is perfectly binding and DDH-hiding. Explain why this trade-off is right for auctions: a bidder must not be able to change a bid after losing.

### d. ZKP foundations: **done**

- Proof of membership vs proof of knowledge (extractor).
- Sigma protocols: the three-move structure, special soundness and special HVZK.
- NIZK, which filled the old `%TODO`:
  - Fiat-Shamir in the random oracle model and the forking lemma;
  - weak vs strong Fiat-Shamir (Bernhard, Pereira and Warinschi 2012, Helios);
  - context binding.
- After CDS: why the simulated branch looks the same as the real one.
- "Composing statements": AND, 1-out-of-n OR, and OR of ANDs.
- References checked: BG92, Cramer97 (Sigma protocol), BR93, PS00, BPW12.

### e. AV-net: veto protocol and collusion bound: **done**

- The voting ("count yes") description was replaced by the original veto protocol of Hao and Zieliński (2006).
  - Round 2 sends `(g^{y_i})^{c_i}` with `c_i = x_i` (no veto) or a random `r_i` (veto).
  - The product is 1 iff nobody vetoes, so it gives the OR of all inputs.
- New subsubsection "Privacy and the collusion bound":
  - privacy rests on DDH;
  - n−1 colluders learn the remaining input, and that leak is unavoidable;
  - privacy holds for up to n−2 colluders;
  - two further limitations: the last sender can adapt its input, and one silent participant blocks the result.

### f. Ethereum execution and cost model: **done**

Added as subsubsection "Execution and cost model", with table `tab:gas-costs`. It covers:

- accounts, transactions, gas and fees (EIP-1559);
- calldata vs storage, the 2^24 per-transaction gas cap (Fusaka), the 24 KB code size limit;
- `block.timestamp`, the mempool, front-running and MEV, and Layer 2;
- a closing paragraph "Why gas matters".

EIP-2537 details (G1ADD, G1MSM, the 128-byte encoding, the subgroup check in MSM only) were added to "Solidity support for ECDLP".

The user removed some citations: EIP-7825, EIP-170, Daian20, But21, Eth, Wood. The bib entries are still in `ref.bib`.

### g. Formal verification background: **done**

Section 2.4 "Formal Verification", about 7.7 pages. It does not mention SEAL or the auction.

- 2.4.1 Introduction:
  - computational vs symbolic models, with examples CryptoVerif, Squirrel, ProVerif and Tamarin;
  - the Dolev-Yao adversary;
  - security properties: secrecy, and authentication with Lowe's hierarchy and injective agreement; equivalence properties (vote privacy by swapping);
  - decidability and tools, including why this thesis uses Tamarin.
- 2.4.2 Tamarin Verification:
  - terms and equational theories, facts and rules;
  - lemmas, with an example model (Listing `lst:tamarin-example`);
  - observational equivalence with `diff`;
  - proof search and limitations.
- The Tamarin manual is cited as a footnote.

### h. Security requirements for sealed-bid e-auctions: **open**

In the Auction section.

- List the standard properties: bid confidentiality, losing-bid privacy, fairness, public verifiability, robustness/accountability, non-repudiation.
- This lets later chapters refer back to them, and it bridges the attack taxonomy to the design goals.
- Add a short note that procurement uses reverse first-price auctions, which supports step 8.

## 2. Connective text that is missing: **open**

- The chapter has no introduction paragraph saying which primitive is used for what in the auction.
- The TODO "role of Pedersen Commitment and other primitives…" asks for this. A small table mapping each primitive to its role in the protocol would cover it.

## 3. Content to trim or move: **open**

- The ffdhe2048 hex dump: one sentence and a citation is enough. It is also the source of the remaining overfull hbox (lines ~157–189).
- Auction history (Babylon, Sotheby's) and the market-size statistics: shorten them, or move them to the Introduction's motivation.
- The double auction example is not used later. Keep at most one sentence.

## 4. Errors to fix

| Error | Status |
|---|---|
| CDS authors: **Cramer**, Damgård and Schoenmakers (1994); the text says "David Chaum" | open |
| DC-net year: "In 1998, David Chaum" should be 1988 (`Chaum1988`) | open |
| Schnorr correctness: `g^{x^c}` should be `(g^x)^c` | done |
| DLP section: the Pohlig-Hellman sentence is cut off; the ffdhe2048 bullet mixes in `p = 2^256 − 189` | open |
| "Solidity support for ECDLP": curves are supported by EVM precompiles, not by Solidity; secp256k1 only through `ecrecover`; typo "introdced" | open |
| Table `tab:ec_solidity` says BLS12-381 has 128 bits; the Security Level section says about 126 | open |
| Pedersen needs `log_g h` unknown, otherwise binding breaks | open (see 1c) |
| DH/Security Level text uses `q` for the group order, while the DH figure and the AV-net section use `p` | open |

## 5. Other additions

- `Image/dh.png`: Diffie-Hellman key exchange figure (no Eve, `p` as group order, boxes without fill).
- `main.tex`: `\lstdefinelanguage{Tamarin}` for `.spthy` listings.

# Across chapters

| Issue | Status |
|---|---|
| "This proposal" appears in several chapters (abstract, introduction, background, architecture, conclusion, declaration); replace with "this thesis" | open |
| Chapter list in the Introduction and title of chapter 4 still say SBRAC | open |
| Chapter 5 (`chapter_verification.tex`) repeats the Tamarin overview from 2.4.2; replace with a pointer to section 2.4 | open |

# Build note

VS Code's LaTeX extension runs `latexmk` every time a file is saved. Running `pdflatex` by hand at the same time corrupts the `.aux` files. If that happens, delete `*.aux main.bbl main.toc` and rebuild once.
