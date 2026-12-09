#!/usr/bin/env python3
"""
Goal-ranking oracle for tamarin/auction.spthy (reverse) and tamarin/seal_auction.spthy (forward).

Tamarin passes the lemma name as argv[1] and the open goals on stdin, one per line,
as "N: goal". The oracle prints goal indices in the order they should be solved.

Idea: solve the structure of the tally chain and the cheap bookkeeping facts first,
and the round history of other bidders (Ready / BidderState) last. With Tamarin's
built-in heuristics the search kept chasing every bidder's history behind each tally
step and timed out.

Use: tamarin-prover ... --heuristic=o --oraclename=tamarin/oracle.py --prove=<lemma> ...
"""
import re
import sys


# Lemmas about the race and the price: they should use the reused tally and status lemmas,
# not unroll the tally chain or the bidders' round history.
HIGH_LEVEL = ("alive_", "race_", "upper_", "lower_", "price_", "winner_")


def rank_high_level(goal: str) -> int:
    g = goal.strip()
    if g.startswith("!Slot("):
        return -1
    # A committed bit is used through round_bit / round_exists; solving BidBit itself only
    # splits into Commit0 / Commit1 per bidder and position.
    if g.startswith(("BidBit(", "Pending(")):
        return 5
    if re.match(r"^[A-Za-z]+\(.*@", g):
        return 0
    if g.startswith(("!Succ(", "!NextBidder(", "!T(")):
        return 1
    # Case splits from reused lemmas (e.g. round_history's "jp = '0' or ..."): each split adds
    # more rounds with their own splits, and the contradiction is usually found without them.
    if "∥" in g or g.startswith("splitEqs"):
        return 2
    if g.startswith(("Acc(", "Post(", "Sub(")):
        return 4
    if g.startswith(("!KU(", "KU(")):
        return 5
    return 3  # Ready, BidderState, VReady, VState, !BidderPos, !Reg


# Lemmas about the verifier's own state (T3): follow the verifier state and the posted
# cryptograms, and leave submissions (Sub) and adversary knowledge (KU) to the end.
STRUCT = ("status_", "step_post", "round_history", "round_prev_bid", "round4_bids")


def rank_struct(goal: str) -> int:
    g = goal.strip()
    if g.startswith("!Slot("):
        return -1
    if re.match(r"^[A-Za-z]+\(.*@", g) and not g.startswith(("BidBit(",)):
        return 0
    if g.startswith(("VReady(", "VState(", "Post(", "!T(", "!Succ(", "!NextBidder(")):
        return 1
    if "∥" in g or g.startswith("splitEqs"):
        return 2
    if g.startswith(("Acc(", "Ready(", "BidderState(", "!BidderPos(", "!Reg(", "BidBit(")):
        return 3
    if g.startswith(("Sub(", "Pending(", "DPending(")):
        return 4
    return 5  # KU and the rest


# Accountability helpers (T5) about pi_lose: follow !Final back to the verifier state first;
# solving the Tallied action first expands the whole tally chain.
LOST = ("lost_",)


def rank_lost(goal: str) -> int:
    g = goal.strip()
    if g.startswith(("!Final(", "!Slot(")):
        return 0
    if re.match(r"^[A-Za-z]+\(.*@", g) and not g.startswith("!"):
        return 1  # actions such as Tallied: OnlyOnce merges them with the !T sources
    if g.startswith(("!T(", "!Succ(")):
        return 2
    if g.startswith(("VReady(", "VState(")):
        return 3
    if "∥" in g or g.startswith("splitEqs"):
        return 4
    if g.startswith(("Acc(", "Ready(", "BidderState(", "!BidderPos(", "!Reg(", "Sub(", "Post(")):
        return 5
    return 6  # KU and the rest


# Tally-chain lemmas: only the accumulator chain matters; posted cryptograms come after it,
# and the verifier's checks, submissions and adversary knowledge last.
TALLY = ("step_stays_one", "step_all", "step_zero", "step_witness")


def rank_tally(goal: str) -> int:
    g = goal.strip()
    if g.startswith("!Slot("):
        return -1
    if re.match(r"^(Step|Done|Tallied)\(.*@", g) or g.startswith(("Acc(", "!NextBidder(", "!Succ(")):
        return 0
    if g.startswith("Post("):
        return 2
    if "∥" in g or g.startswith("splitEqs"):
        return 3
    return 6


def rank(goal: str) -> int:
    g = goal.strip()
    # Which of B1 … B4 a bidder variable is: a cheap 4-way split that lets the reused lemmas
    # (tally_all etc.) close the case at once. Before the tally chain (Acc), which is expensive.
    if g.startswith("!Slot("):
        return -1
    # Action goals (formula atoms "Fact( ... ) @ #t") and bookkeeping premises.
    if re.match(r"^(Step|Done|Tallied|Check|BidBit|Submitted|Accepted|Price|Honest|Dishonest|Winner)\(.*@", g):
        return 0
    if re.match(r"^(Acc|!Slot|!Succ|!NextBidder|Pending)\(", g):
        return 0
    if g.startswith(("!BidderPos(", "!Reg(")):
        return 1
    if g.startswith(("Post(", "Sub(")):
        return 2
    if g.startswith("!T("):
        return 3
    if "∥" in g or g.startswith("splitEqs"):
        return 4
    if g.startswith(("Ready(", "BidderState(", "VReady(", "VState(")):
        return 5
    return 6


# Fairness helpers: follow the gate !Committed to the registered commitments first; the
# verifier state and the submissions behind a Check are not needed.
COMMITTED = ("committed_",)


def rank_committed(goal: str) -> int:
    g = goal.strip()
    if g.startswith(("!Committed(", "!Reg(", "!Slot(")):
        return 0
    if re.match(r"^[A-Za-z]+\(.*@", g) and not g.startswith("!"):
        return 1
    if g.startswith(("Pending(", "DPending(", "!Succ(")):
        return 2
    if "∥" in g or g.startswith("splitEqs"):
        return 3
    return 5  # VReady, VState, Sub, KU and the rest


def main() -> None:
    goals = []
    for line in sys.stdin.read().splitlines():
        m = re.match(r"^\s*(\d+):(.*)$", line)
        if m:
            goals.append((int(m.group(1)), m.group(2)))
    lemma = sys.argv[1] if len(sys.argv) > 1 else ""
    if lemma.startswith(HIGH_LEVEL):
        r = rank_high_level
    elif lemma.startswith(TALLY):
        r = rank_tally
    elif lemma.startswith(COMMITTED):
        r = rank_committed
    elif lemma.startswith(LOST):
        r = rank_lost
    elif lemma.startswith(STRUCT):
        r = rank_struct
    else:
        r = rank
    for idx, _ in sorted(goals, key=lambda ig: (r(ig[1]), ig[0])):
        print(idx)


if __name__ == "__main__":
    main()
