// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.28;

import "./BLS12381.sol";
import "./NIZK.sol";

/**
 * @title Auction - decentralized sealed-bid auction (forward: highest bid wins)
 * @notice Per-bit commitments + modified AV-net, Stage-2-only with a virtual deciding
 *         position j = 0. BLS12-381 G1 via EIP-2537 (Prague) precompiles.
 *         Notation follows the paper, written additively:
 *           X_ij = x_ij·G, R_ij = r_ij·G, b_ij = x_ij·R_ij (d_ij = 1) or x_ij·Y_ij (d_ij = 0).
 *         Every message is checked with a NIZK proof (see NIZK.sol and the statement builders
 *         below; utils/nizk.ts builds the same statements off-chain).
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

    /// @notice Bid bit-length c
    uint16 public constant BIT_LENGTH = 16;

    // ============ Participants ============

    address public seller;
    uint256 public deposit;

    /// @notice Number of bidders n (= whitelist length)
    uint256 public immutable n;
    mapping(address => bool) public whitelisted;

    /// @notice Registration order: joinedList[i] is bidder V_{i+1} (array index i)
    address[] public joinedList;
    mapping(address => bool) public joined;
    mapping(address => uint256) public bidderIndex;

    // ============ Bulletin Board ============

    /// @dev epsilonHash[i][j] = keccak256(abi.encode(ε_ij)), j ∈ [1, c]. The full ε_ij is in the
    ///      addBidder calldata and is passed again with each round's proof.
    mapping(uint256 => mapping(uint256 => bytes32)) public epsilonHash;
    /// @dev X[i][j] = X_ij, j ∈ [0, c]
    mapping(uint256 => BLS12381.G1Point[]) internal X;
    /// @dev R[i][j] = R_ij, j ∈ [0, c]
    mapping(uint256 => BLS12381.G1Point[]) internal R;
    /// @dev b[i][j] = b_ij, j ∈ [0, c] (b[i][0] = virtual 1-cryptogram)
    mapping(uint256 => mapping(uint256 => BLS12381.G1Point)) internal b;
    /// @dev Q[i][j] = 2·P_ij + X_ij, where P_ij = Σ_{k<i} X_kj. Then Y_ij = Q_ij − S_j in O(1).
    mapping(uint256 => BLS12381.G1Point[]) internal Q;
    /// @dev S[j] = Σ_k X_kj (column sum, final once registration closes)
    mapping(uint256 => BLS12381.G1Point) internal S;

    // ============ Rounds ============

    /// @notice Winning bits T_0 … T_j, MSB-first; T[0] = 1 (virtual deciding position)
    uint8[] public T;
    /// @notice Round in progress: 0 = registration, j ∈ [1, c] = round j, c + 1 = rounds finished
    uint256 public currentRound;
    /// @notice ← : last deciding position so far (largest k < currentRound with T_k = 1).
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

    // ============ Events ============

    event BidderAdded(address indexed bidder, uint256 index);
    event RoundStarted(uint256 indexed j);
    event CryptogramSubmitted(uint256 indexed j, uint256 indexed index);
    event RoundCompleted(uint256 indexed j, uint8 T_j);
    event WinnerDeclared(address indexed winner, uint256 winningPrice);

    // ============ Modifiers ============

    modifier onlySeller() {
        require(msg.sender == seller, "Only seller can call");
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
     *         The generator G is the fixed standard generator (BLS12381.generator()).
     */
    constructor(address[] memory _whitelist) payable {
        require(msg.value > 0, "Seller must deposit");
        require(_whitelist.length >= 2, "Need at least 2 bidders");

        seller  = msg.sender;
        deposit = msg.value;
        n       = _whitelist.length;

        // A zero or duplicate entry would make n larger than the number of addresses that can
        // register, so registration would never complete and the deposits would stay locked.
        // The seller may not bid in its own auction.
        for (uint256 k = 0; k < _whitelist.length; k++) {
            address a = _whitelist[k];
            require(a != address(0), "Zero address in whitelist");
            require(a != msg.sender, "Seller cannot bid");
            require(!whitelisted[a], "Duplicate in whitelist");
            whitelisted[a] = true;
        }
        T.push(1); // T_0 = 1
    }

    // ============ Phase 2: Register Bidders ============

    /**
     * @notice Register: commit the bid bit by bit and publish all AV-net keys up front.
     * @param _epsilon    ε_ij for j ∈ [1, c]  (length c)
     * @param _X          X_ij for j ∈ [0, c]  (length c + 1)
     * @param _R          R_ij for j ∈ [0, c]  (length c + 1)
     * @param _b0         b_i0 = x_i0·R_i0, the virtual 1-cryptogram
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
    ) external payable {
        require(whitelisted[msg.sender], "Not whitelisted");
        require(!joined[msg.sender], "Already registered");
        require(currentRound == 0, "Registration closed");
        require(msg.value == deposit, "Must match seller deposit");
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
            currentRound = 1;
            emit RoundStarted(1);
        }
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
     *           Σ_i b_ij == O  → T_j = 0
     *           Σ_i b_ij != O  → T_j = 1, and j becomes the new deciding position ←
     * @param _j        Bit position, must equal currentRound (1 = MSB).
     * @param _b        The cryptogram b_ij.
     * @param _epsilon  ε_ij (checked against the hash stored at registration).
     * @param _proof    π_ij: b_ij encodes d_ij = p_ij ∧ d_i(←j).
     */
    function submitCryptogram(
        uint256 _j,
        BLS12381.G1Point calldata _b,
        Epsilon calldata _epsilon,
        NIZK.Proof calldata _proof
    ) external onlyBidder notEnded {
        require(currentRound >= 1 && currentRound <= BIT_LENGTH, "Not in a round");
        require(_j == currentRound, "Wrong round");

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
            uint8 T_j = BLS12381.isInfinity(roundSum) ? 0 : 1;
            T.push(T_j);
            if (T_j == 1) lastDeciding = _j;
            emit RoundCompleted(_j, T_j);

            delete roundSum;
            roundCount = 0;
            currentRound = _j + 1;

            if (currentRound > BIT_LENGTH) {
                winningPrice = _bitsToPrice();
            } else {
                emit RoundStarted(currentRound);
            }
        }
    }

    // ============ Phase 4: Declare Winner ============

    /**
     * @notice A bidder with d_ij* = 1 reveals r_ij* to prove b_ij* is a 1-cryptogram:
     *           R_ij* == r·G  and  b_ij* == r·X_ij*
     *         Ties: the first valid claim wins.
     * @param _r  r_ij* of the caller.
     */
    function declareWinner(uint256 _r) external onlyBidder notEnded {
        require(currentRound == BIT_LENGTH + 1, "Rounds not finished");
        require(winner == address(0), "Winner already declared");
        uint256 jStar = lastDeciding;
        require(jStar > 0, "No deciding position");

        uint256 i = bidderIndex[msg.sender];
        require(BLS12381.eq(BLS12381.scalarMul(BLS12381.generator(), _r), R[i][jStar]), "Invalid reveal");
        require(BLS12381.eq(BLS12381.scalarMul(X[i][jStar], _r), b[i][jStar]), "Invalid reveal");

        winner = msg.sender;
        emit WinnerDeclared(msg.sender, winningPrice);
    }

    // ============ Phase 5: Settlement ============

    /**
     * @notice The winner pays the winning price; losing bidders get their deposits back.
     */
    function settle() external payable notEnded {
        require(winner != address(0), "Winner not declared");
        require(msg.sender == winner, "Only winner can settle");
        require(!settled, "Already settled");
        require(msg.value == winningPrice, "Must pay winning price");

        settled = true;
        for (uint256 k = 0; k < joinedList.length; k++) {
            address bidder = joinedList[k];
            if (bidder != winner) {
                (bool ok,) = bidder.call{value: deposit}("");
                require(ok, "Refund failed");
            }
        }
    }

    // ============ Phase 6: Finalize ============

    /**
     * @notice After delivering the item, the seller receives the winning price and their deposit;
     *         the winner gets their deposit back.
     */
    function finalize() external onlySeller notEnded {
        require(settled, "Not settled");

        auctionEnded = true;

        (bool ok1,) = seller.call{value: deposit + winningPrice}("");
        require(ok1, "Seller payment failed");

        (bool ok2,) = winner.call{value: deposit}("");
        require(ok2, "Winner refund failed");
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

    /// @notice T_0 … T_j so far (T_0 = 1).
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
    ) private view returns (NIZK.Eq[][] memory br) {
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

    /// @dev π_ij, witnesses (x_j, x_p, α_j), p = ←j:
    ///      1: X_j=x_j·G ∧ b_j=x_j·R_j ∧ X_p=x_p·G ∧ b_p=x_p·R_p ∧ A=α·G ∧ E−G=α·B   (d = 1)
    ///      2: X_j=x_j·G ∧ b_j=x_j·Y_j ∧ X_p=x_p·G ∧ b_p=x_p·R_p ∧ A=α·G ∧ E=α·B     (in race, p = 0)
    ///      3: X_j=x_j·G ∧ b_j=x_j·Y_j ∧ X_p=x_p·G ∧ b_p=x_p·Y_p                     (already lost)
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
        br[0][5] = _eq(eps.B, BLS12381.sub(eps.E, g), 2);

        br[1] = new NIZK.Eq[](6);
        br[1][0] = _eq(g, Xj, 0);
        br[1][1] = _eq(Yj, bj, 0);
        br[1][2] = _eq(g, Xp, 1);
        br[1][3] = _eq(Rp, bp, 1);
        br[1][4] = _eq(g, eps.A, 2);
        br[1][5] = _eq(eps.B, eps.E, 2);

        br[2] = new NIZK.Eq[](4);
        br[2][0] = _eq(g, Xj, 0);
        br[2][1] = _eq(Yj, bj, 0);
        br[2][2] = _eq(g, Xp, 1);
        br[2][3] = _eq(getY(i, p), bp, 1);
    }

    // ============ Internal ============

    /// @dev Winning price from T_1 … T_c (MSB-first).
    function _bitsToPrice() private view returns (uint256 price) {
        for (uint256 j = 1; j <= BIT_LENGTH; j++) {
            price = (price << 1) | T[j];
        }
    }
}
