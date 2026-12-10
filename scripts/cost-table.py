"""
Gas -> ETH / USD cost table from a gas report (default gas/nizk.md), written to eval/cost.md.

Usage: python3 scripts/cost-table.py [gas-report] [out]
The assumptions (gas prices, ETH price, block gas limit) are the constants below; change them
and rerun to update the table.
"""
import sys

GAS_PRICE_GWEI = 1               # Ethereum L1 gas price; costs scale linearly with it
ETH_USD = 1400                   # ETH price used for USD amounts
# Base (OP Stack L2), snapshot in eval/base-fee.md (scripts/base-fee.ts, 9 December 2026):
# execution gas is the same as on L1; Base adds an L1 data fee per transaction.
BASE_GAS_PRICE_GWEI = 0.006      # eth_gasPrice on Base (base fee 0.005 + priority fee)
BASE_L1_FEE_WEI = dict(deploy=764_762_865_128, add=843_706_345_751, submit=58_691_392_246, small=7_338_534_776)
BLOCK_GAS_LIMIT = 60_000_000     # Ethereum block gas limit (target = half)
SOURCES = [
    "Etherscan gas tracker, snapshots of 5 and 8 December 2026: ETH about 1,405-1,409 USD, average gas price about 0.2-0.5 gwei",
    "YCharts, Ethereum average gas price (daily): 0.86 gwei on 6 December 2026, 7-8 gwei on 4-5 December 2026",
    "ethereum.org, Gas and fees: block gas limit 60,000,000, target 30,000,000",
    "Base mainnet, eval/base-fee.md (9 December 2026): gas price 0.006 gwei (base fee median 0.005, p90 0.0099, max 0.106 gwei over 7 days), L1 data fee per transaction from GasPriceOracle.getL1Fee",
]

src = sys.argv[1] if len(sys.argv) > 1 else "gas/nizk.md"
out = sys.argv[2] if len(sys.argv) > 2 else "eval/cost.md"
num = lambda s: int(s.replace(",", ""))

per, tot = {}, {}
for line in open(src):
    c = [x.strip() for x in line.strip().strip("|").split("|")]
    if len(c) == 11 and c[0].isdigit():
        per[int(c[0])] = dict(deploy=num(c[1]), add=num(c[2]), submit=num(c[6]), declare=num(c[7]),
                              settle=num(c[8]), finalize=num(c[9]), withdraw=num(c[10]))
    if len(c) == 4 and c[0].isdigit():
        tot[int(c[0])] = dict(bidder=num(c[1]), whole=num(c[2]))

def eth(gas, gwei): return gas * gwei * 1e-9
def usd(x): return f"${x * ETH_USD:,.2f}"
def l1(gas): return f"{eth(gas, GAS_PRICE_GWEI):.4f} ETH ({usd(eth(gas, GAS_PRICE_GWEI))})"
def base(gas, l1_fee_wei):
    x = eth(gas, BASE_GAS_PRICE_GWEI) + l1_fee_wei * 1e-18
    return f"{x:.6f} ETH ({usd(x)})"
F = BASE_L1_FEE_WEI

prices = f"{GAS_PRICE_GWEI} gwei" 
L = ["# Cost of an auction in ETH and USD", "",
     f"Gas from `{src}` (c = 16). Ethereum at {prices}; Base at {BASE_GAS_PRICE_GWEI} gwei plus the L1 data fee; ETH = {ETH_USD:,} USD.",
     "Costs scale linearly with the gas price: at p gwei on Ethereum, multiply the Ethereum column by p.", "",
     "Assumptions (December 2026):", ""]
L += [f"- {s}" for s in SOURCES]
L += ["", "Gas prices move a lot (sub-gwei most of the time, daily averages of several gwei on busy days).", ""]

L += ["## Per party", "", f"| n | role | gas | Ethereum at {prices} | Base |", "|---|---|---|---|---|"]
for n in sorted(per):
    p, t = per[n], tot[n]
    purchaser = p["deploy"] + p["settle"] + p["finalize"] + p["withdraw"]
    winner_extra = p["declare"]
    g_b = t['bidder'] + p['withdraw']
    f_b = F['add'] + 16 * F['submit'] + F['small']
    f_p = F['deploy'] + 3 * F['small']
    f_w = F['deploy'] + n * F['add'] + 16 * n * F['submit'] + (n + 4) * F['small']  # + declare, settle, finalize, n+1 withdraws
    L.append(f"| {n} | bidder (addBidder + {16} rounds + withdraw) | {g_b:,} | {l1(g_b)} | {base(g_b, f_b)} |")
    L.append(f"| {n} | winner, in addition (declareWinner) | {winner_extra:,} | {l1(winner_extra)} | {base(winner_extra, F['small'])} |")
    L.append(f"| {n} | purchaser (deploy, settle, finalize, withdraw) | {purchaser:,} | {l1(purchaser)} | {base(purchaser, f_p)} |")
    L.append(f"| {n} | whole auction | {t['whole']:,} | {l1(t['whole'])} | {base(t['whole'], f_w)} |")

L += ["", "## Block capacity", "",
      f"Block gas limit {BLOCK_GAS_LIMIT:,} (target {BLOCK_GAS_LIMIT // 2:,}).", "",
      "| n | addBidder, share of a block | one round (n submissions), blocks at the limit | whole auction, blocks at the limit | whole auction, blocks at the target |",
      "|---|---|---|---|---|"]
for n in sorted(per):
    p, t = per[n], tot[n]
    L.append(f"| {n} | {p['add'] / BLOCK_GAS_LIMIT * 100:.1f}% | {p['submit'] * n / BLOCK_GAS_LIMIT:.2f} | "
             f"{t['whole'] / BLOCK_GAS_LIMIT:.1f} | {t['whole'] / (BLOCK_GAS_LIMIT / 2):.1f} |")
L += ["", "## Notes", "",
      "- Every single transaction fits easily in one block (the largest, addBidder, uses about 15% of the limit), so the protocol is deployable on Ethereum mainnet as is.",
      "- The cost per bidder does not grow with n (registration and each round are O(1) per bidder); only settle (O(n) credits) and the purchaser's deploy (whitelist) grow with n.",
      "- A round with many bidders spreads over several blocks; with 12 s blocks this is far below any reasonable round period (the tests use 15 minutes).",
      "- Base supports EIP-2537 (checked on mainnet, eval/base-fee.md) and uses the same execution gas; its cost is the Base column.",
      ]
L += ["", "## Comparison with SBRAC", "",
      "| | this work (storage version) | this work (hash version, branch feature/gas-calldata) | SBRAC paper, Table 5 (10 bidders) |",
      "|---|---|---|---|",
      "| deploy | 4.6M | 4.5M | 1.24M |",
      "| register (per bidder) | 9.1M | 4.6M | 0.53M (AddBidder) |",
      "| one bit round (per bidder) | 0.74M | 0.61M | 0.16M (Submit) |",
      "| tally of a round | inside the last submission | same | 0.21M (Determine, purchaser) |",
      "| winner claim | 0.14M | 0.12M | WinnerDeclare (see the paper) |",
      "",
      "The SBRAC numbers come from a 2020 private Ethereum network; the paper does not give the group size used for them, and",
      "the EVM then had no elliptic-curve precompile for a 128-bit-secure curve. This work verifies every NIZK on-chain on",
      "BLS12-381 (EIP-2537); most of its gas is storage of 128-byte points and the proof checks (see gas/nizk.md). So the",
      "comparison shows orders of magnitude, not a like-for-like benchmark.",
      "SEAL is not implemented on a blockchain and reports no gas; its cost model is 11c + 17τ + 33(c − τ) exponentiations",
      "per bidder. This implementation uses Stage 2 for all c bits (see instructions.MD, Design Decision).",
      ]
open(out, "w").write("\n".join(L) + "\n")
print("\n".join(L))
