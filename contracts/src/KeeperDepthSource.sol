// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IDepthSource, DepthReport} from "./IDepthSource.sol";

/// @title KeeperDepthSource — EIP-712 signed depth reports (works today)
/// @notice Allowlisted keepers read Hyperliquid's public order book off-chain, reduce it to a DepthReport and sign it.
///         Anyone may relay a signed report; reads are plain view calls (no per-read cost beyond the SLOADs).
///         Trust: the keeper set. Replace with PrecompileDepthSource once Elysium's HyperCore read precompile is live.
contract KeeperDepthSource is IDepthSource {
    bytes32 private constant REPORT_TYPEHASH = keccak256(
        "DepthReport(bytes32 market,uint64 timestamp,uint64 hcTime,uint128 priceE8,uint32 sigma1mBpsE2,uint32 tailBpsPerHour,uint128[6] bidDepthUsdE6)"
    );
    bytes32 public immutable DOMAIN_SEPARATOR;

    address public governance;
    uint64 public maxAge;                    // seconds a report stays usable
    uint32 public maxPriceJumpBps;           // circuit breaker between consecutive reports
    uint8 public quorum = 1;                 // Keel: distinct keeper signatures a report needs
    mapping(address => bool) public isKeeper;
    mapping(bytes32 => DepthReport) internal reports;

    event ReportPosted(bytes32 indexed market, address indexed keeper, uint64 timestamp, uint128 priceE8);
    event KeeperSet(address keeper, bool allowed);
    event QuorumSet(uint8 quorum);

    error NotGovernance(); error UnknownKeeper(); error Stale(); error NotNewer(); error BadSignature(); error PriceJump(); error NoReport(); error QuorumNotMet(); error BadQuorum();

    constructor(address governance_, uint64 maxAge_, uint32 maxPriceJumpBps_) {
        governance = governance_; maxAge = maxAge_; maxPriceJumpBps = maxPriceJumpBps_;
        DOMAIN_SEPARATOR = keccak256(abi.encode(
            keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
            keccak256("Keel KeeperDepthSource"), keccak256("1"), block.chainid, address(this)));
    }

    modifier onlyGov() { if (msg.sender != governance) revert NotGovernance(); _; }
    function setKeeper(address k, bool ok) external onlyGov { isKeeper[k] = ok; emit KeeperSet(k, ok); }
    function setParams(uint64 maxAge_, uint32 maxJump_) external onlyGov { maxAge = maxAge_; maxPriceJumpBps = maxJump_; }
    function setGovernance(address g) external onlyGov { governance = g; }
    /// Keel: require `q` distinct keepers to sign the same report. With q > 1 no single keeper key can move the price or the depth.
    function setQuorum(uint8 q) external onlyGov { if (q == 0) revert BadQuorum(); quorum = q; emit QuorumSet(q); }

    function digest(bytes32 market, DepthReport calldata r) public view returns (bytes32) {
        bytes32 structHash = keccak256(abi.encode(REPORT_TYPEHASH, market, r.timestamp, r.hcTime, r.priceE8, r.sigma1mBpsE2,
            r.tailBpsPerHour, keccak256(abi.encodePacked(r.bidDepthUsdE6))));
        return keccak256(abi.encodePacked("\x19\x01", DOMAIN_SEPARATOR, structHash));
    }

    function post(bytes32 market, DepthReport calldata r, uint8 v, bytes32 rs, bytes32 ss) external {
        if (quorum != 1) revert QuorumNotMet();
        address signer = ecrecover(digest(market, r), v, rs, ss);
        if (signer == address(0)) revert BadSignature();
        if (!isKeeper[signer]) revert UnknownKeeper();
        _store(market, r, signer);
    }

    /// Keel: post a report signed by at least `quorum` distinct keepers. `sigs` is the 65-byte signatures (r, s, v)
    /// concatenated, ordered by ascending signer address, which is what makes a repeated signer impossible.
    function postQuorum(bytes32 market, DepthReport calldata r, bytes calldata sigs) external {
        uint256 k = sigs.length / 65;
        if (sigs.length % 65 != 0 || k < quorum) revert QuorumNotMet();
        bytes32 d = digest(market, r);
        address last;
        for (uint256 i; i < k; i++) {
            bytes32 rs; bytes32 ss; uint8 v; uint256 o = i * 65;
            assembly { rs := calldataload(add(sigs.offset, o)) ss := calldataload(add(sigs.offset, add(o, 32))) v := byte(0, calldataload(add(sigs.offset, add(o, 64)))) }
            address signer = ecrecover(d, v, rs, ss);
            if (signer == address(0) || signer <= last) revert BadSignature();
            if (!isKeeper[signer]) revert UnknownKeeper();
            last = signer;
        }
        _store(market, r, last);
    }

    function _store(bytes32 market, DepthReport calldata r, address signer) internal {
        if (r.timestamp + maxAge < block.timestamp || r.timestamp > block.timestamp + 5) revert Stale();
        DepthReport storage prev = reports[market];
        if (r.timestamp <= prev.timestamp) revert NotNewer();
        if (prev.priceE8 != 0) {
            uint256 a = r.priceE8 > prev.priceE8 ? r.priceE8 - prev.priceE8 : prev.priceE8 - r.priceE8;
            if (a * 10_000 > uint256(prev.priceE8) * maxPriceJumpBps) revert PriceJump();
        }
        DepthReport storage s = reports[market];
        s.timestamp = r.timestamp; s.hcTime = r.hcTime; s.priceE8 = r.priceE8;
        s.sigma1mBpsE2 = r.sigma1mBpsE2; s.tailBpsPerHour = r.tailBpsPerHour;
        for (uint256 i; i < 6; i++) s.bidDepthUsdE6[i] = r.bidDepthUsdE6[i];
        emit ReportPosted(market, signer, r.timestamp, r.priceE8);
    }

    function latest(bytes32 market) external view returns (DepthReport memory r) {
        r = reports[market];
        if (r.timestamp == 0) revert NoReport();
        if (r.timestamp + maxAge < block.timestamp) revert Stale();
    }
}
