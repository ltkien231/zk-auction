// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.28;

import "./BLS12381.sol";
import "./NIZK.sol";

/**
 * @title Auction - decentralized sealed-bid reverse auction (lowest bid wins)
 * @notice A purchaser buys an item or service; bidders are suppliers, and the purchaser pays
 *         the lowest bid to its bidder. Per-bit commitments + modified AV-net, Stage-2-only with
 *         a virtual deciding position j = 0. BLS12-381 G1 via EIP-2537 (Prague) precompiles.
 *         Notation follows the paper, written additively:
 *           X_ij = x_ij·G, R_ij = r_ij·G,
 *           b_ij = x_ij·R_ij (0-cryptogram, d_ij = 0) or x_ij·Y_ij (1-cryptogram, d_ij = 1).
 *
 *         Reverse auction (min, as in SBRAC): d_ij = p_ij ∨ d_i(←j) with d_i0 = 0, so d_ij = 0
 *         iff V_i is still in the race and its bit is 0. Only 1-cryptograms cancel, so
 *         Σ_i b_ij = O iff every d_ij = 1: the AV-net computes T_j = AND_i d_ij, which is bit j of
 *         the winning (lowest) bid. T_j = 0 marks a deciding position. Bids must be in
 *         [1, 2^c − 2] (a winning bid of 2^c − 1 has no deciding position). The proof formulas are
 *         those of the forward auction, except that π_ij checks the opposite committed bit in
 *         branches 1 and 2.
 *         Every message is checked with a NIZK proof (see NIZK.sol and the statement builders
 *         below; utils/nizk.ts builds the same statements off-chain).
 *
 *         Every phase that waits for a party has a deadline. When it passes, anyone can call the
 *         matching timeout: the parties that did not act lose their deposit, everyone else is
 *         refunded, and the auction ends (registration, rounds, reveal, settle; finalize has none).
 *         All payouts are credited and collected with withdraw(), so a recipient that rejects
 *         ETH cannot block a timeout or the settlement.
 */
contract Auction {
    using BLS12381 for BLS12381.G1Point;

    // ============ Types & Constants ============

    /// @notice Bit commitment ε_ij = (E, A, B) = ((α·β + p)·G, α·G, β·G)
    struct Epsilon {
        BLS12381.G1Point E;
        BLS12381.G1Point A;
        BLS12381.G1Point B;
    }

    /// @notice Lengths of the phases, in seconds (set by the purchaser at deploy time).
    struct Periods {
        uint256 registration; // from deployment until all n bidders have registered
        uint256 round;        // per round j, from the moment round j opens
        uint256 reveal;       // for the winner's reveal, from the end of round c
        uint256 lose;         // for π_lose, from the reveal deadline (only if nobody revealed)
        uint256 settle;       // for the purchaser's payment, from declareWinner
    }

    /// @notice Which timeout ended the auction.
    enum Timeout { Registration, Round, Reveal, Settle }

    /// @notice Bid bit-length c
    uint16 public constant BIT_LENGTH = 16;

    // ============ Participants ============

    address public purchaser;
    uint256 public deposit;

    /// @notice Number of bidders n (= whitelist length)
    uint256 public immutable n;
    mapping(address => bool) public whitelisted;

    /// @notice Registration order: joinedList[i] is bidder V_{i+1} (array index i)
    address[] public joinedList;
    mapping(address => bool) public joined;
    mapping(address => uint256) public bidderIndex;

    // ============ Deadlines ============

    uint256 public immutable registrationDeadline;
    uint256 public immutable roundPeriod;
    uint256 public immutable revealPeriod;
    uint256 public immutable losePeriod;
    uint256 public immutable settlePeriod;

    /// @notice Deadline of the round in progress (set when the round opens).
    uint256 public roundDeadline;
    /// @notice After round c: the winner may reveal until revealDeadline; if nobody did, losers
    ///         may post π_lose until loseDeadline (two-stage reveal).
    uint256 public revealDeadline;
    uint256 public loseDeadline;
    /// @notice The winner must pay until settleDeadline (set by declareWinner).
    uint256 public settleDeadline;

    // ============ Bulletin Board ============

    /// @dev epsilonHash[i][j] = keccak256(abi.encode(ε_ij)), j ∈ [1, c]. The full ε_ij is in the
    ///      addBidder calldata and is passed again with each round's proof.
    mapping(uint256 => mapping(uint256 => bytes32)) public epsilonHash;
    /// @dev X[i][j] = X_ij, j ∈ [0, c]
    mapping(uint256 => BLS12381.G1Point[]) internal X;
    /// @dev R[i][j] = R_ij, j ∈ [0, c]
    mapping(uint256 => BLS12381.G1Point[]) internal R;
    /// @dev b[i][j] = b_ij, j ∈ [0, c] (b[i][0] = virtual 0-cryptogram, d_i0 = 0)
    mapping(uint256 => mapping(uint256 => BLS12381.G1Point)) internal b;
    /// @dev Q[i][j] = 2·P_ij + X_ij, where P_ij = Σ_{k<i} X_kj. Then Y_ij = Q_ij − S_j in O(1).
    mapping(uint256 => BLS12381.G1Point[]) internal Q;
    /// @dev S[j] = Σ_k X_kj (column sum, final once registration closes)
    mapping(uint256 => BLS12381.G1Point) internal S;

    // ============ Rounds ============

    /// @notice Winning bits T_0 … T_j, MSB-first; T[0] = 0 (virtual deciding position).
    ///         T_j = 0: some bidder still in the race has bit 0 (a deciding position).
    uint8[] public T;
    /// @notice Round in progress: 0 = registration, j ∈ [1, c] = round j, c + 1 = rounds finished
    uint256 public currentRound;
    /// @notice ← : last deciding position so far (largest k < currentRound with T_k = 0).
    ///         After all rounds this is j*.
    uint256 public lastDeciding;
    /// @notice lastRound[i]: latest round in which bidder i submitted (0 = none yet). Rounds only
    ///         increase, so "submitted in round j" is lastRound[i] >= j. After round 1 every write
    ///         overwrites a non-zero slot (5k gas instead of 22.1k for a fresh slot per round).
    mapping(uint256 => uint256) public lastRound;
    uint256 public roundCount;
    BLS12381.G1Point internal roundSum; // starts at (0,0,0,0) = point at infinity

    uint256 public winningPrice;

    // ============ Outcome ============

    address public winner;
    bool public settled;
    bool public auctionEnded;

    /// @notice lost[i]: bidder i proved with π_lose that b_ij* is a 1-cryptogram.
    mapping(uint256 => bool) public lost;
    /// @notice ETH each address can collect with withdraw().
    mapping(address => uint256) public owed;

    // ============ Events ============

    event BidderAdded(address indexed bidder, uint256 index);
    event RoundStarted(uint256 indexed j, uint256 deadline);
    event CryptogramSubmitted(uint256 indexed j, uint256 indexed index);
    event RoundCompleted(uint256 indexed j, uint8 T_j);
    event WinnerDeclared(address indexed winner, uint256 winningPrice);
    event LossProved(address indexed bidder);
    event Slashed(address indexed bidder, Timeout phase);
    event TimedOut(Timeout phase);

    // ============ Modifiers ============

    modifier onlyPurchaser() {
        require(msg.sender == purchaser, "Only purchaser can call");
        _;
    }

    modifier onlyBidder() {
        require(joined[msg.sender], "Not a registered bidder");
        _;
    }

    modifier notEnded() {
        require(!auctionEnded, "Auction already ended");
        _;
    }

    // ============ Phase 1: Deploy ============

    /**
     * @param _whitelist  Addresses allowed to bid; n = _whitelist.length.
     * @param _periods    Phase lengths in seconds (see Periods).
     *         The generator G is the fixed standard generator (BLS12381.generator()).
     */
    constructor(address[] memory _whitelist, Periods memory _periods) payable {
        require(msg.value > 0, "Purchaser must deposit");
        require(_whitelist.length >= 2, "Need at least 2 bidders");

        purchaser = msg.sender;
        deposit = msg.value;
        n       = _whitelist.length;

        registrationDeadline = block.timestamp + _periods.registration;
        roundPeriod  = _periods.round;
        revealPeriod = _periods.reveal;
        losePeriod   = _periods.lose;
        settlePeriod = _periods.settle;

        // A zero or duplicate entry would make n larger than the number of addresses that can
        // register, so registration would never complete and the deposits would stay locked.
        // The purchaser may not bid in its own auction.
        for (uint256 k = 0; k < _whitelist.length; k++) {
            address a = _whitelist[k];
            require(a != address(0), "Zero address in whitelist");
            require(a != msg.sender, "Purchaser cannot bid");
            require(!whitelisted[a], "Duplicate in whitelist");
            whitelisted[a] = true;
        }
        T.push(0); // T_0 = 0
    }

    // ============ Phase 2: Register Bidders ============

    /**
     * @notice Register: commit the bid bit by bit and publish all AV-net keys up front.
     * @param _epsilon    ε_ij for j ∈ [1, c]  (length c)
     * @param _X          X_ij for j ∈ [0, c]  (length c + 1)
     * @param _R          R_ij for j ∈ [0, c]  (length c + 1)
     * @param _b0         b_i0 = x_i0·R_i0, the virtual 0-cryptogram (d_i0 = 0)
     * @param _keyProofs  π_key for j ∈ [0, c]; for j = 0 it also proves b_i0 = x_i0·R_i0 (π_0)
     * @param _bitProofs  π_bit for j ∈ [1, c]: ε_ij encodes 0 or 1
     */
    function addBidder(
        Epsilon[] calldata _epsilon,
        BLS12381.G1Point[] calldata _X,
        BLS12381.G1Point[] calldata _R,
        BLS12381.G1Point calldata _b0,
        NIZK.Proof[] calldata _keyProofs,
        NIZK.Proof[] calldata _bitProofs
    ) external payable notEnded {
        require(block.timestamp <= registrationDeadline, "Registration deadline passed");
        require(whitelisted[msg.sender], "Not whitelisted");
        require(!joined[msg.sender], "Already registered");
        require(currentRound == 0, "Registration closed");
        require(msg.value == deposit, "Must match purchaser deposit");
        require(_epsilon.length == BIT_LENGTH && _bitProofs.length == BIT_LENGTH, "Wrong number of commitments");
        require(
            _X.length == BIT_LENGTH + 1 && _R.length == BIT_LENGTH + 1 && _keyProofs.length == BIT_LENGTH + 1,
            "Wrong number of public keys"
        );
        require(!BLS12381.isInfinity(_b0), "b0 is infinity");

        for (uint256 j = 0; j <= BIT_LENGTH; j++) _verifyKey(j, _X[j], _R[j], _b0, _keyProofs[j]);
        for (uint256 j = 1; j <= BIT_LENGTH; j++) _verifyBit(j, _epsilon[j - 1], _bitProofs[j - 1]);

        uint256 i = joinedList.length;
        bidderIndex[msg.sender] = i;
        joined[msg.sender]      = true;
        joinedList.push(msg.sender);

        for (uint256 j = 0; j <= BIT_LENGTH; j++) {
            BLS12381.G1Point memory Xj = _X[j];
            X[i].push(Xj);
            R[i].push(_R[j]);
            // Q_ij = 2·P_ij + X_ij with P_ij = current column sum; then S_j += X_ij
            BLS12381.G1Point memory P = S[j];
            Q[i].push(BLS12381.add(BLS12381.add(P, P), Xj));
            S[j] = BLS12381.add(P, Xj);
        }
        for (uint256 j = 1; j <= BIT_LENGTH; j++) {
            epsilonHash[i][j] = keccak256(abi.encode(_epsilon[j - 1]));
        }
        b[i][0] = _b0;

        emit BidderAdded(msg.sender, i);

        if (joinedList.length == n) {
            currentRound  = 1;
            roundDeadline = block.timestamp + roundPeriod;
            emit RoundStarted(1, roundDeadline);
        }
    }

    /**
     * @notice After the registration deadline, if fewer than n bidders registered: refund
     *         everyone (nobody is blamed: not registering costs nobody a deposit) and end.
     */
    function timeoutRegistration() external notEnded {
        require(currentRound == 0, "Registration complete");
        require(block.timestamp > registrationDeadline, "Deadline not reached");
        _endAfterTimeout(Timeout.Registration);
    }

    function _verifyKey(
        uint256 j,
        BLS12381.G1Point memory Xj,
        BLS12381.G1Point memory Rj,
        BLS12381.G1Point memory b0,
        NIZK.Proof calldata proof
    ) private view {
        require(!BLS12381.isInfinity(Xj) && !BLS12381.isInfinity(Rj), "Key is infinity");
        require(NIZK.verify(NIZK.TAG_KEY, msg.sender, j, 0, _keyBranches(j, Xj, Rj, b0), proof), "Invalid key proof");
    }

    function _verifyBit(uint256 j, Epsilon memory eps, NIZK.Proof calldata proof) private view {
        require(NIZK.verify(NIZK.TAG_BIT, msg.sender, j, 0, _bitBranches(eps), proof), "Invalid bit proof");
    }

    // ============ Phase 3: Compute Winning Price ============

    /**
     * @notice Submit b_ij for the current round j with π_ij. When all n bidders have submitted:
     *           Σ_i b_ij == O  → T_j = 1 (every d_ij = 1)
     *           Σ_i b_ij != O  → T_j = 0, and j becomes the new deciding position ←
     * @param _j        Bit position, must equal currentRound (1 = MSB).
     * @param _b        The cryptogram b_ij.
     * @param _epsilon  ε_ij (checked against the hash stored at registration).
     * @param _proof    π_ij: b_ij encodes d_ij = p_ij ∨ d_i(←j).
     */
    function submitCryptogram(
        uint256 _j,
        BLS12381.G1Point calldata _b,
        Epsilon calldata _epsilon,
        NIZK.Proof calldata _proof
    ) external onlyBidder notEnded {
        require(currentRound >= 1 && currentRound <= BIT_LENGTH, "Not in a round");
        require(_j == currentRound, "Wrong round");
        require(block.timestamp <= roundDeadline, "Round deadline passed");

        uint256 i = bidderIndex[msg.sender];
        require(lastRound[i] < _j, "Already submitted");
        require(keccak256(abi.encode(_epsilon)) == epsilonHash[i][_j], "Commitment mismatch");
        require(
            NIZK.verify(NIZK.TAG_ROUND, msg.sender, _j, lastDeciding, _roundBranches(i, _j, lastDeciding, _b, _epsilon), _proof),
            "Invalid round proof"
        );

        lastRound[i] = _j;
        b[i][_j] = _b;
        roundSum = BLS12381.add(roundSum, _b);
        roundCount += 1;
        emit CryptogramSubmitted(_j, i);

        if (roundCount == n) {
            uint8 T_j = BLS12381.isInfinity(roundSum) ? 1 : 0;
            T.push(T_j);
            if (T_j == 0) lastDeciding = _j;
            emit RoundCompleted(_j, T_j);

            delete roundSum;
            roundCount = 0;
            currentRound = _j + 1;

            if (currentRound > BIT_LENGTH) {
                winningPrice   = _bitsToPrice();
                revealDeadline = block.timestamp + revealPeriod;
                loseDeadline   = revealDeadline + losePeriod;
            } else {
                roundDeadline = block.timestamp + roundPeriod;
                emit RoundStarted(currentRound, roundDeadline);
            }
        }
    }

    /**
     * @notice After the round deadline, if round j is incomplete: every bidder without a
     *         submission for j loses its deposit, everyone else is refunded, and the auction ends.
     */
    function timeoutRound() external notEnded {
        require(currentRound >= 1 && currentRound <= BIT_LENGTH, "Not in a round");
        require(block.timestamp > roundDeadline, "Deadline not reached");
        _endAfterTimeout(Timeout.Round);
    }

    // ============ Phase 4: Declare Winner ============

    /**
     * @notice The lowest bidder has d_ij* = 0 (in the race with bit 0 at the last deciding
     *         position). It reveals r_ij* to prove b_ij* is a 0-cryptogram (x·R):
     *           R_ij* == r·G  and  b_ij* == r·X_ij*
     *         Ties: the first valid claim wins.
     * @param _r  r_ij* of the caller.
     */
    function declareWinner(uint256 _r) external onlyBidder notEnded {
        require(currentRound == BIT_LENGTH + 1, "Rounds not finished");
        require(winner == address(0), "Winner already declared");
        require(block.timestamp <= revealDeadline, "Reveal deadline passed");
        uint256 jStar = lastDeciding;
        require(jStar > 0, "No deciding position");

        uint256 i = bidderIndex[msg.sender];
        require(BLS12381.eq(BLS12381.scalarMul(BLS12381.generator(), _r), R[i][jStar]), "Invalid reveal");
        require(BLS12381.eq(BLS12381.scalarMul(X[i][jStar], _r), b[i][jStar]), "Invalid reveal");

        winner = msg.sender;
        settleDeadline = block.timestamp + settlePeriod;
        emit WinnerDeclared(msg.sender, winningPrice);
    }

    /**
     * @notice π_lose: after the reveal deadline, if nobody revealed, a loser proves that its
     *         b_ij* is a 1-cryptogram (X_ij* = x·G ∧ b_ij* = x·Y_ij*), i.e. d_ij* = 1. The winner
     *         holds a 0-cryptogram at j* and cannot produce this proof.
     */
    function proveLoss(NIZK.Proof calldata _proof) external onlyBidder notEnded {
        require(currentRound == BIT_LENGTH + 1, "Rounds not finished");
        require(winner == address(0), "Winner already declared");
        require(block.timestamp > revealDeadline, "Loss window not open");
        require(block.timestamp <= loseDeadline, "Loss window closed");

        uint256 i = bidderIndex[msg.sender];
        require(!lost[i], "Loss already proved");
        uint256 jStar = lastDeciding;
        require(
            NIZK.verify(NIZK.TAG_LOSE, msg.sender, jStar, 0, _loseBranches(i, jStar), _proof),
            "Invalid loss proof"
        );

        lost[i] = true;
        emit LossProved(msg.sender);
    }

    /**
     * @notice After the loss window, if nobody revealed: every bidder that did not prove a loss
     *         loses its deposit (some bidder holds the 0-cryptogram at j* and cannot prove a loss),
     *         everyone else is refunded, and the auction ends.
     */
    function timeoutReveal() external notEnded {
        require(currentRound == BIT_LENGTH + 1, "Rounds not finished");
        require(winner == address(0), "Winner already declared");
        require(block.timestamp > loseDeadline, "Deadline not reached");
        _endAfterTimeout(Timeout.Reveal);
    }

    // ============ Phase 5: Settlement ============

    /**
     * @notice The purchaser pays the winning price into the contract (held until finalize);
     *         losing bidders' deposits become withdrawable.
     */
    function settle() external payable onlyPurchaser notEnded {
        require(winner != address(0), "Winner not declared");
        require(!settled, "Already settled");
        require(block.timestamp <= settleDeadline, "Settle deadline passed");
        require(msg.value == winningPrice, "Must pay winning price");

        settled = true;
        for (uint256 k = 0; k < joinedList.length; k++) {
            address bidder = joinedList[k];
            if (bidder != winner) owed[bidder] += deposit;
        }
    }

    /**
     * @notice After the settle deadline, if the purchaser has not paid: the purchaser loses its
     *         deposit, which is split equally among the bidders (the remainder goes to the winner);
     *         every bidder gets its own deposit back, and the auction ends.
     */
    function timeoutSettle() external notEnded {
        require(winner != address(0), "Winner not declared");
        require(!settled, "Already settled");
        require(block.timestamp > settleDeadline, "Deadline not reached");

        auctionEnded = true;
        uint256 total = joinedList.length;
        uint256 share = deposit / total;
        for (uint256 k = 0; k < total; k++) owed[joinedList[k]] += deposit + share;
        owed[winner] += deposit - share * total;
        emit Slashed(purchaser, Timeout.Settle);
        emit TimedOut(Timeout.Settle);
    }

    // ============ Phase 6: Finalize ============

    /**
     * @notice The purchaser confirms delivery: the winner receives the winning price and its
     *         deposit, the purchaser its deposit (both via withdraw). No deadline: delivery is
     *         off-chain and the purchaser confirms it.
     */
    function finalize() external onlyPurchaser notEnded {
        require(settled, "Not settled");

        auctionEnded = true;
        owed[winner] += deposit + winningPrice;
        owed[purchaser] += deposit;
    }

    // ============ Payouts ============

    /// @notice Collect the ETH credited to the caller.
    function withdraw() external {
        uint256 amount = owed[msg.sender];
        require(amount > 0, "Nothing to withdraw");
        owed[msg.sender] = 0;
        (bool ok,) = msg.sender.call{value: amount}("");
        require(ok, "Withdraw failed");
    }

    // ============ Views ============

    /// @notice The generator G (standard BLS12-381 G1 generator).
    function G_POINT() external pure returns (BLS12381.G1Point memory) { return BLS12381.generator(); }

    /// @notice True if bidder i has submitted b_ij for round j.
    function submitted(uint256 _j, uint256 _i) external view returns (bool) {
        return _j >= 1 && lastRound[_i] >= _j;
    }

    /// @notice X_kj of every registered bidder k for a fixed j (what a bidder needs for Y_ij).
    function getXColumn(uint256 _j) external view returns (BLS12381.G1Point[] memory col) {
        uint256 total = joinedList.length;
        col = new BLS12381.G1Point[](total);
        for (uint256 k = 0; k < total; k++) col[k] = X[k][_j];
    }

    function getX(uint256 _i) external view returns (BLS12381.G1Point[] memory) { return X[_i]; }

    function getR(uint256 _i) external view returns (BLS12381.G1Point[] memory) { return R[_i]; }

    function getCryptogram(uint256 _i, uint256 _j) external view returns (BLS12381.G1Point memory) {
        return b[_i][_j];
    }

    /// @notice Y_ij as the contract computes it (Q_ij − S_j); final once registration closes.
    function getY(uint256 _i, uint256 _j) public view returns (BLS12381.G1Point memory) {
        return BLS12381.sub(Q[_i][_j], S[_j]);
    }

    /// @notice T_0 … T_j so far (T_0 = 0).
    function getT() external view returns (uint8[] memory) { return T; }

    function bidderCount() external view returns (uint256) { return joinedList.length; }

    // ============ Statements (must match utils/nizk.ts) ============

    function _eq(BLS12381.G1Point memory base, BLS12381.G1Point memory pub, uint256 w)
        private pure returns (NIZK.Eq memory)
    {
        return NIZK.Eq(base, pub, w);
    }

    /// @dev π_key(j): X_j = x·G ∧ R_j = r·G; for j = 0 also b_0 = x·R_0 (π_0). Witnesses (x, r).
    function _keyBranches(
        uint256 j,
        BLS12381.G1Point memory Xj,
        BLS12381.G1Point memory Rj,
        BLS12381.G1Point memory b0
    ) private pure returns (NIZK.Eq[][] memory br) {
        BLS12381.G1Point memory g = BLS12381.generator();
        br = new NIZK.Eq[][](1);
        br[0] = new NIZK.Eq[](j == 0 ? 3 : 2);
        br[0][0] = _eq(g, Xj, 0);
        br[0][1] = _eq(g, Rj, 1);
        if (j == 0) br[0][2] = _eq(Rj, b0, 0);
    }

    /// @dev π_bit: [A = α·G ∧ E = α·B] ∨ [A = α·G ∧ E − G = α·B]. Witness α.
    function _bitBranches(Epsilon memory eps) private view returns (NIZK.Eq[][] memory br) {
        BLS12381.G1Point memory g = BLS12381.generator();
        br = new NIZK.Eq[][](2);
        br[0] = new NIZK.Eq[](2);
        br[0][0] = _eq(g, eps.A, 0);
        br[0][1] = _eq(eps.B, eps.E, 0);
        br[1] = new NIZK.Eq[](2);
        br[1][0] = _eq(g, eps.A, 0);
        br[1][1] = _eq(eps.B, BLS12381.sub(eps.E, g), 0);
    }

    /// @dev π_ij for d_ij = p_ij ∨ d_i(←j), witnesses (x_j, x_p, α_j), p = ←j:
    ///      1: X_j=x_j·G ∧ b_j=x_j·R_j ∧ X_p=x_p·G ∧ b_p=x_p·R_p ∧ A=α·G ∧ E=α·B     (in race, p_ij = 0 → d = 0)
    ///      2: X_j=x_j·G ∧ b_j=x_j·Y_j ∧ X_p=x_p·G ∧ b_p=x_p·R_p ∧ A=α·G ∧ E−G=α·B   (in race, p_ij = 1 → d = 1)
    ///      3: X_j=x_j·G ∧ b_j=x_j·Y_j ∧ X_p=x_p·G ∧ b_p=x_p·Y_p                     (already lost → d = 1)
    function _roundBranches(
        uint256 i,
        uint256 j,
        uint256 p,
        BLS12381.G1Point memory bj,
        Epsilon memory eps
    ) private view returns (NIZK.Eq[][] memory br) {
        BLS12381.G1Point memory g  = BLS12381.generator();
        BLS12381.G1Point memory Xj = X[i][j];
        BLS12381.G1Point memory Yj = getY(i, j);
        BLS12381.G1Point memory Xp = X[i][p];
        BLS12381.G1Point memory Rp = R[i][p];
        BLS12381.G1Point memory bp = b[i][p];

        br = new NIZK.Eq[][](3);
        br[0] = new NIZK.Eq[](6);
        br[0][0] = _eq(g, Xj, 0);
        br[0][1] = _eq(R[i][j], bj, 0);
        br[0][2] = _eq(g, Xp, 1);
        br[0][3] = _eq(Rp, bp, 1);
        br[0][4] = _eq(g, eps.A, 2);
        br[0][5] = _eq(eps.B, eps.E, 2);

        br[1] = new NIZK.Eq[](6);
        br[1][0] = _eq(g, Xj, 0);
        br[1][1] = _eq(Yj, bj, 0);
        br[1][2] = _eq(g, Xp, 1);
        br[1][3] = _eq(Rp, bp, 1);
        br[1][4] = _eq(g, eps.A, 2);
        br[1][5] = _eq(eps.B, BLS12381.sub(eps.E, g), 2);

        br[2] = new NIZK.Eq[](4);
        br[2][0] = _eq(g, Xj, 0);
        br[2][1] = _eq(Yj, bj, 0);
        br[2][2] = _eq(g, Xp, 1);
        br[2][3] = _eq(getY(i, p), bp, 1);
    }

    /// @dev π_lose: X_j* = x·G ∧ b_j* = x·Y_j*. Witness x.
    function _loseBranches(uint256 i, uint256 jStar) private view returns (NIZK.Eq[][] memory br) {
        br = new NIZK.Eq[][](1);
        br[0] = new NIZK.Eq[](2);
        br[0][0] = _eq(BLS12381.generator(), X[i][jStar], 0);
        br[0][1] = _eq(getY(i, jStar), b[i][jStar], 0);
    }

    // ============ Internal ============

    /**
     * @dev End the auction after a timeout. Blamed bidders lose their deposit; it is split equally
     *      among the other registered bidders, and the remainder (all of it if every bidder is
     *      blamed) goes to the purchaser. Everyone else gets their own deposit back. Giving slashed
     *      deposits to the bidders, not the purchaser, means a purchaser colluding with a staller
     *      gains nothing from aborting the auction (as in SBRAC: split among the other participants).
     */
    function _endAfterTimeout(Timeout phase) private {
        auctionEnded = true;
        uint256 total = joinedList.length;
        uint256 nBlamed;
        for (uint256 k = 0; k < total; k++) {
            if (_isBlamed(phase, k)) nBlamed++;
        }
        uint256 slashed = nBlamed * deposit;
        uint256 share = nBlamed < total ? slashed / (total - nBlamed) : 0;

        for (uint256 k = 0; k < total; k++) {
            address bidder = joinedList[k];
            if (_isBlamed(phase, k)) emit Slashed(bidder, phase);
            else owed[bidder] += deposit + share;
        }
        owed[purchaser] += deposit + slashed - share * (total - nBlamed);
        emit TimedOut(phase);
    }

    /// @dev Who is blamed by each timeout (the contract's version of the Tamarin restrictions
    ///      RoundBlame and RevealBlame).
    function _isBlamed(Timeout phase, uint256 k) private view returns (bool) {
        if (phase == Timeout.Round)  return lastRound[k] < currentRound; // no submission for this round
        if (phase == Timeout.Reveal) return !lost[k];                    // neither revealed nor proved a loss
        return false;                                                    // registration: nobody
    }

    /// @dev Winning (lowest) price from T_1 … T_c (MSB-first).
    function _bitsToPrice() private view returns (uint256 price) {
        for (uint256 j = 1; j <= BIT_LENGTH; j++) {
            price = (price << 1) | T[j];
        }
    }
}
