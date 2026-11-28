// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.28;

import "./BLS12381.sol";

/**
 * @title Auction - decentralized sealed-bid auction (forward: highest bid wins)
 * @notice Per-bit commitments + modified AV-net, Stage-2-only with a virtual deciding
 *         position j = 0. BLS12-381 G1 via EIP-2537 (Prague) precompiles.
 *         Notation follows the paper, written additively:
 *           X_ij = x_ij·G, R_ij = r_ij·G, b_ij = x_ij·R_ij (d_ij = 1) or x_ij·Y_ij (d_ij = 0).
 *         NIZK proofs are deferred: nothing is proven yet, so a bidder can still submit
 *         cryptograms inconsistent with their commitments.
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

    // ============ Public Parameters ============

    /// @notice Standard BLS12-381 G1 generator
    BLS12381.G1Point public G_POINT;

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

    /// @dev keccak256(abi.encode(ε_i1 … ε_ic)). Full ε is in the addBidder calldata;
    ///      it will be passed back and checked against this hash when NIZK is added.
    mapping(uint256 => bytes32) public epsilonHash;
    /// @dev X[i][j] = X_ij, j ∈ [0, c]
    mapping(uint256 => BLS12381.G1Point[]) internal X;
    /// @dev R[i][j] = R_ij, j ∈ [0, c]
    mapping(uint256 => BLS12381.G1Point[]) internal R;
    /// @dev b[i][j] = b_ij, j ∈ [0, c] (b[i][0] = virtual 1-cryptogram)
    mapping(uint256 => mapping(uint256 => BLS12381.G1Point)) internal b;

    // ============ Rounds ============

    /// @notice Winning bits T_0 … T_j, MSB-first; T[0] = 1 (virtual deciding position)
    uint8[] public T;
    /// @notice Round in progress: 0 = registration, j ∈ [1, c] = round j, c + 1 = rounds finished
    uint256 public currentRound;
    /// @notice ← : last deciding position so far (largest k < currentRound with T_k = 1).
    ///         After all rounds this is j*.
    uint256 public lastDeciding;
    /// @notice submitted[j][i]: bidder i has submitted b_ij
    mapping(uint256 => mapping(uint256 => bool)) public submitted;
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
     * @param _gPoint     BLS12-381 G1 generator G.
     */
    constructor(address[] memory _whitelist, BLS12381.G1Point memory _gPoint) payable {
        require(msg.value > 0, "Seller must deposit");
        require(_whitelist.length >= 2, "Need at least 2 bidders");

        seller  = msg.sender;
        deposit = msg.value;
        n       = _whitelist.length;
        G_POINT = _gPoint;

        for (uint256 k = 0; k < _whitelist.length; k++) {
            whitelisted[_whitelist[k]] = true;
        }
        T.push(1); // T_0 = 1
    }

    // ============ Phase 2: Register Bidders ============

    /**
     * @notice Register: commit the bid bit by bit and publish all AV-net keys up front.
     * @param _epsilon  ε_ij for j ∈ [1, c]  (length c)
     * @param _X        X_ij for j ∈ [0, c]  (length c + 1)
     * @param _R        R_ij for j ∈ [0, c]  (length c + 1)
     * @param _b0       b_i0 = x_i0·R_i0, the virtual 1-cryptogram
     */
    function addBidder(
        Epsilon[] calldata _epsilon,
        BLS12381.G1Point[] calldata _X,
        BLS12381.G1Point[] calldata _R,
        BLS12381.G1Point calldata _b0
    ) external payable {
        require(whitelisted[msg.sender], "Not whitelisted");
        require(!joined[msg.sender], "Already registered");
        require(currentRound == 0, "Registration closed");
        require(msg.value == deposit, "Must match seller deposit");
        require(_epsilon.length == BIT_LENGTH, "Wrong number of commitments");
        require(_X.length == BIT_LENGTH + 1 && _R.length == BIT_LENGTH + 1, "Wrong number of public keys");
        require(!BLS12381.isInfinity(_b0), "b0 is infinity");

        uint256 i = joinedList.length;
        bidderIndex[msg.sender] = i;
        joined[msg.sender]      = true;
        joinedList.push(msg.sender);

        epsilonHash[i] = keccak256(abi.encode(_epsilon));
        for (uint256 j = 0; j <= BIT_LENGTH; j++) {
            require(!BLS12381.isInfinity(_X[j]) && !BLS12381.isInfinity(_R[j]), "Key is infinity");
            X[i].push(_X[j]);
            R[i].push(_R[j]);
        }
        b[i][0] = _b0;

        emit BidderAdded(msg.sender, i);

        if (joinedList.length == n) {
            currentRound = 1;
            emit RoundStarted(1);
        }
    }

    // ============ Phase 3: Compute Winning Price ============

    /**
     * @notice Submit b_ij for the current round j. When all n bidders have submitted:
     *           Σ_i b_ij == O  → T_j = 0
     *           Σ_i b_ij != O  → T_j = 1, and j becomes the new deciding position ←
     * @param _j  Bit position, must equal currentRound (1 = MSB).
     * @param _b  The cryptogram b_ij.
     */
    function submitCryptogram(uint256 _j, BLS12381.G1Point calldata _b) external onlyBidder notEnded {
        require(currentRound >= 1 && currentRound <= BIT_LENGTH, "Not in a round");
        require(_j == currentRound, "Wrong round");

        uint256 i = bidderIndex[msg.sender];
        require(!submitted[_j][i], "Already submitted");

        submitted[_j][i] = true;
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
        BLS12381.G1Point memory g = G_POINT;
        require(BLS12381.eq(BLS12381.scalarMul(g, _r), R[i][jStar]), "Invalid reveal");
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

    /// @notice T_0 … T_j so far (T_0 = 1).
    function getT() external view returns (uint8[] memory) { return T; }

    function bidderCount() external view returns (uint256) { return joinedList.length; }

    // ============ Internal ============

    /// @dev Winning price from T_1 … T_c (MSB-first).
    function _bitsToPrice() private view returns (uint256 price) {
        for (uint256 j = 1; j <= BIT_LENGTH; j++) {
            price = (price << 1) | T[j];
        }
    }
}
