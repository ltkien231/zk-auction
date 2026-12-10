// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import "./BLS12381.sol";
import "./NIZK.sol";

/**
 * @title SBRAC: reimplementation for analysis
 * @notice SBRAC (Chen, Li, Xiang, Wang, JISA 65, 2022), sealed-bid reverse auction, written as in the
 *         paper (Section 4.3, Fig. 4, Remark and Table 2) but on BLS12-381 G1 (additive notation) instead
 *         of Z_p^*. Used only by test/SBRAC.ts to show that the per-bit messages are not bound to the
 *         committed bid.
 *
 * Paper → this contract:
 *   combid_i = g^{b_i} h^{comwit_i}      → combid_i = b_i·G + comwit_i·H        (Pedersen, whole bid)
 *   X_ij = g^{x_ij}, S_ij = g^{s_ij}      → X_ij = x_ij·G, S_ij = s_ij·G         (j = 1 … l)
 *   T_ij = Π_{k<i} X_kj / Π_{k>i} X_kj    → T_ij = Σ_{k<i} X_kj − Σ_{k>i} X_kj
 *   e_ij = T_ij^{x_ij} (b_ij = 1)         → e_ij = x_ij·T_ij
 *   e_ij = T_ij^{s_ij} (b_ij = 0)         → e_ij = s_ij·T_ij
 *   E_j = Π e_ij == 1 → price bit 1       → Σ e_ij == O → price bit 1
 *
 * Proof of e_ij, two modes (fixed at deployment):
 *   - paper  (strict = false): exactly the equations of the Remark / Table 2:
 *       h = H(g, X_ij, S_ij, e_ij, w1, w2, i, j),  h == h1 + h2,
 *       w1 == k1·T_ij + h1·e_ij,  w2 == k2·T_ij + h2·e_ij.
 *     X_ij and S_ij enter only the hash, so this proves only knowledge of some k with e_ij = k·T_ij.
 *   - strict (strict = true): a sound 1-out-of-2 Chaum-Pedersen OR proof of what the paper intends,
 *       [X_ij = x·G ∧ e_ij = x·T_ij] ∨ [S_ij = s·G ∧ e_ij = s·T_ij],
 *     verified by the generic NIZK verifier. Neither mode refers to combid_i or to earlier rounds.
 *
 * Simplifications that do not affect the analysis: the paper's time windows (t_beginCommit, TS, TM) are
 * replaced by event-driven rounds (round j closes when all n bidders submitted; the paper defines no
 * action when a window passes either), the clearing-price bit is computed on the n-th submission instead
 * of a separate purchaser call, and n is fixed at deployment.
 */
contract SBRAC {
    uint256 public constant L = 16; // bit length l of a bid
    uint256 private constant R_ORDER = NIZK.R_ORDER;
    bytes32 private constant TAG_ROUND = keccak256("SBRAC_ROUND");

    /// Schnorr proof of x_ij and s_ij (Remark): (g^c1, g^c2, r1 = c1 − x·h, r2 = c2 − s·h).
    struct KeyProof {
        BLS12381.G1Point A1;
        BLS12381.G1Point A2;
        uint256 r1;
        uint256 r2;
    }

    /// Proof of e_ij as in Table 2: (w1, w2, k1, k2, h1, h2).
    struct RoundProof {
        BLS12381.G1Point w1;
        BLS12381.G1Point w2;
        uint256 k1;
        uint256 k2;
        uint256 h1;
        uint256 h2;
    }

    address public immutable purchaser;
    uint256 public immutable deposit;
    uint256 public immutable n;
    bool public immutable strict;
    BLS12381.G1Point private H; // second Pedersen generator, h = g^sh with sh unknown

    address[] public blist;
    mapping(address => uint256) public bidderIndex; // 1-based registration order, 0 = not registered
    mapping(uint256 => BLS12381.G1Point) private combid;
    mapping(uint256 => mapping(uint256 => BLS12381.G1Point)) private X; // X[i][j]
    mapping(uint256 => mapping(uint256 => BLS12381.G1Point)) private S; // S[i][j]
    mapping(uint256 => mapping(uint256 => BLS12381.G1Point)) private e; // e[i][j]

    uint256 public currentRound;   // 0 = registration, 1 … L = rounds, L + 1 = price known
    uint256 public roundCount;     // submissions in the current round
    mapping(uint256 => uint256) public lastRound; // latest round bidder i submitted
    uint256 public clearingPrice;
    address public winnerID;
    bool public hasRefund;
    bool public finished;

    event BidderAdded(address indexed bidder, uint256 index);
    event Submitted(uint256 indexed j, uint256 indexed i);
    event PriceBit(uint256 indexed j, uint256 bit);
    event WinnerDeclared(address indexed winner, uint256 price);

    constructor(uint256 _n, BLS12381.G1Point memory _H, bool _strict) payable {
        require(msg.value > 0, "Purchaser must deposit");
        require(_n >= 2, "Need at least 2 bidders");
        purchaser = msg.sender;
        deposit = msg.value;
        n = _n;
        H = _H;
        strict = _strict;
    }

    // ─── AddBidder ───────────────────────────────────────────────────────────

    function addBidder(
        BLS12381.G1Point calldata _combid,
        BLS12381.G1Point[L] calldata pX,
        BLS12381.G1Point[L] calldata pS,
        KeyProof[L] calldata proofs
    ) external payable {
        require(currentRound == 0, "Registration closed");
        require(msg.sender != purchaser, "Purchaser cannot bid");
        require(bidderIndex[msg.sender] == 0, "Already registered");
        require(msg.value == deposit, "Wrong deposit");

        uint256 i = blist.length + 1;
        for (uint256 j = 1; j <= L; j++) {
            require(_verifyKey(i, j, pX[j - 1], pS[j - 1], proofs[j - 1]), "Invalid key proof");
            X[i][j] = pX[j - 1];
            S[i][j] = pS[j - 1];
        }
        combid[i] = _combid;
        blist.push(msg.sender);
        bidderIndex[msg.sender] = i;
        emit BidderAdded(msg.sender, i);
        if (i == n) currentRound = 1;
    }

    /// g^c1 == g^r1 (g^x)^h and g^c2 == g^r2 (g^s)^h, h = H(g, g^c1, g^c2, g^x, g^s, i, j).
    function _verifyKey(
        uint256 i, uint256 j, BLS12381.G1Point calldata Xj, BLS12381.G1Point calldata Sj, KeyProof calldata p
    ) private view returns (bool) {
        BLS12381.G1Point memory g = BLS12381.generator();
        uint256 h = uint256(keccak256(abi.encode(g, p.A1, p.A2, Xj, Sj, i, j))) % R_ORDER;
        return BLS12381.eq(p.A1, BLS12381.msm2(g, p.r1, Xj, h))
            && BLS12381.eq(p.A2, BLS12381.msm2(g, p.r2, Sj, h));
    }

    // ─── CalculateResult ─────────────────────────────────────────────────────

    /// @notice T_ij = Σ_{k<i} X_kj − Σ_{k>i} X_kj.
    function tallyKey(uint256 i, uint256 j) public view returns (BLS12381.G1Point memory T) {
        for (uint256 k = 1; k <= n; k++) {
            if (k < i) T = BLS12381.add(T, X[k][j]);
            else if (k > i) T = BLS12381.sub(T, X[k][j]);
        }
    }

    /// @notice Submit e_ij with the proof of Table 2 (paper mode).
    function submit(uint256 j, BLS12381.G1Point calldata eij, RoundProof calldata p) external {
        require(!strict, "Paper mode only");
        uint256 i = _checkRound(j);
        BLS12381.G1Point memory T = tallyKey(i, j);
        uint256 h = uint256(keccak256(abi.encode(
            BLS12381.generator(), X[i][j], S[i][j], eij, p.w1, p.w2, i, j
        ))) % R_ORDER;
        require(addmod(p.h1, p.h2, R_ORDER) == h, "Invalid proof");
        require(BLS12381.eq(p.w1, BLS12381.msm2(T, p.k1, eij, p.h1)), "Invalid proof");
        require(BLS12381.eq(p.w2, BLS12381.msm2(T, p.k2, eij, p.h2)), "Invalid proof");
        _accept(i, j, eij);
    }

    /// @notice Submit e_ij with a sound OR proof [X = x·G ∧ e = x·T] ∨ [S = s·G ∧ e = s·T] (strict mode).
    function submitStrict(uint256 j, BLS12381.G1Point calldata eij, NIZK.Proof calldata proof) external {
        require(strict, "Strict mode only");
        uint256 i = _checkRound(j);
        BLS12381.G1Point memory T = tallyKey(i, j);
        BLS12381.G1Point memory g = BLS12381.generator();
        NIZK.Eq[][] memory br = new NIZK.Eq[][](2);
        br[0] = new NIZK.Eq[](2);
        br[0][0] = NIZK.Eq(g, X[i][j], 0);
        br[0][1] = NIZK.Eq(T, eij, 0);
        br[1] = new NIZK.Eq[](2);
        br[1][0] = NIZK.Eq(g, S[i][j], 0);
        br[1][1] = NIZK.Eq(T, eij, 0);
        require(NIZK.verify(TAG_ROUND, msg.sender, j, 0, br, proof), "Invalid proof");
        _accept(i, j, eij);
    }

    function _checkRound(uint256 j) private view returns (uint256 i) {
        i = bidderIndex[msg.sender];
        require(i != 0, "Not a bidder");
        require(currentRound >= 1 && currentRound <= L && j == currentRound, "Wrong round");
        require(lastRound[i] < j, "Already submitted");
    }

    /// Store e_ij; on the n-th submission compute E_j = Σ_i e_ij and append the price bit.
    function _accept(uint256 i, uint256 j, BLS12381.G1Point calldata eij) private {
        e[i][j] = eij;
        lastRound[i] = j;
        emit Submitted(j, i);
        if (++roundCount < n) return;

        BLS12381.G1Point memory E;
        for (uint256 k = 1; k <= n; k++) E = BLS12381.add(E, e[k][j]);
        uint256 bit = BLS12381.isInfinity(E) ? 1 : 0;
        clearingPrice = (clearingPrice << 1) | bit;
        emit PriceBit(j, bit);
        roundCount = 0;
        currentRound = j + 1;
    }

    // ─── WinnerDeclare, Refund, Finalize ─────────────────────────────────────

    /// @notice combid_i == Pedersen(comwit, clearingPrice) = clearingPrice·G + comwit·H.
    function winnerDeclare(uint256 comwit) external {
        uint256 i = bidderIndex[msg.sender];
        require(i != 0, "Not a bidder");
        require(currentRound == L + 1, "Price not known");
        require(winnerID == address(0), "Winner already declared");
        require(BLS12381.eq(combid[i], BLS12381.msm2(BLS12381.generator(), clearingPrice, H, comwit)), "Invalid opening");
        winnerID = msg.sender;
        emit WinnerDeclared(msg.sender, clearingPrice);
    }

    /// @notice The purchaser pays the clearing price and the losers get their deposits back.
    function refund() external payable {
        require(msg.sender == purchaser, "Only purchaser");
        require(winnerID != address(0), "No winner");
        require(!hasRefund, "Already refunded");
        require(msg.value == clearingPrice, "Wrong price");
        hasRefund = true;
        for (uint256 k = 0; k < blist.length; k++) {
            if (blist[k] != winnerID) _send(blist[k], deposit);
        }
    }

    /// @notice The purchaser confirms the service: winner gets price + deposit, purchaser its deposit.
    function finalize() external {
        require(msg.sender == purchaser, "Only purchaser");
        require(hasRefund, "Not refunded");
        require(!finished, "Already finalized");
        finished = true;
        _send(purchaser, deposit);
        _send(winnerID, clearingPrice + deposit);
    }

    function _send(address to, uint256 amount) private {
        (bool ok, ) = payable(to).call{value: amount}("");
        require(ok, "Transfer failed");
    }

    // ─── Views ───────────────────────────────────────────────────────────────

    function bidderCount() external view returns (uint256) {
        return blist.length;
    }

    function getCryptogram(uint256 i, uint256 j) external view returns (BLS12381.G1Point memory) {
        return e[i][j];
    }

    function getX(uint256 i, uint256 j) external view returns (BLS12381.G1Point memory) {
        return X[i][j];
    }
}
