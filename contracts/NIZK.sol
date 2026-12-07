// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.28;

import "./BLS12381.sol";

/**
 * @title NIZK
 * @notice Generic verifier for OR-compositions (CDS) of AND-compositions of discrete-log
 *         equalities, made non-interactive with Fiat-Shamir.
 *
 * A statement is a list of branches; a branch is a list of equations `pub = z_w · base`
 * over the branch's witnesses w = 0, 1, …. The proof holds, per branch b, a challenge e[b]
 * and one response z[b][w] per witness. The verifier recomputes every first message
 *     t = z[b][w]·base − e[b]·pub
 * and accepts iff  Σ_b e[b] ≡ H(tag, chainid, this, bidder, j, aux, bases/pubs, t's)  (mod r).
 *
 * The TypeScript prover/verifier in utils/nizk.ts must build the same branches in the same order.
 */
library NIZK {
    /// @notice BLS12-381 group order r
    uint256 internal constant R_ORDER = 0x73eda753299d7d483339d80809a1d80553bda402fffe5bfeffffffff00000001;

    bytes32 internal constant TAG_KEY   = keccak256("KEY");
    bytes32 internal constant TAG_BIT   = keccak256("BIT");
    bytes32 internal constant TAG_ROUND = keccak256("ROUND");
    bytes32 internal constant TAG_LOSE  = keccak256("LOSE");

    struct Eq {
        BLS12381.G1Point base;
        BLS12381.G1Point pub;
        uint256 w; // witness index within the branch
    }

    struct Proof {
        uint256[] e;   // one challenge per branch
        uint256[][] z; // z[b][w]: one response per witness of branch b
    }

    /// @notice Number of witnesses of a branch = max witness index + 1.
    function _witnessCount(Eq[] memory branch) private pure returns (uint256 m) {
        for (uint256 k = 0; k < branch.length; k++) {
            if (branch[k].w + 1 > m) m = branch[k].w + 1;
        }
    }

    function verify(
        bytes32 tag,
        address bidder,
        uint256 j,
        uint256 aux,
        Eq[][] memory branches,
        Proof calldata proof
    ) internal view returns (bool) {
        if (proof.e.length != branches.length || proof.z.length != branches.length) return false;

        uint256 m;
        for (uint256 b = 0; b < branches.length; b++) {
            if (proof.z[b].length != _witnessCount(branches[b])) return false;
            m += branches[b].length;
        }

        BLS12381.G1Point[] memory pts = new BLS12381.G1Point[](2 * m);
        BLS12381.G1Point[] memory ts  = new BLS12381.G1Point[](m);
        uint256 sumE;
        uint256 idx;

        for (uint256 b = 0; b < branches.length; b++) {
            uint256 e = proof.e[b];
            if (e >= R_ORDER) return false;
            sumE = addmod(sumE, e, R_ORDER);
            for (uint256 k = 0; k < branches[b].length; k++) {
                Eq memory eq = branches[b][k];
                uint256 z = proof.z[b][eq.w];
                if (z >= R_ORDER) return false;
                pts[2 * idx]     = eq.base;
                pts[2 * idx + 1] = eq.pub;
                // t = z·base − e·pub = z·base + (r − e)·pub
                ts[idx] = BLS12381.msm2(eq.base, z, eq.pub, R_ORDER - e);
                idx++;
            }
        }

        uint256 h = uint256(keccak256(abi.encode(tag, block.chainid, address(this), bidder, j, aux, pts, ts))) % R_ORDER;
        return sumE == h;
    }
}
