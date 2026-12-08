// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

interface IPausableMarket { function pauseNew() external; }
interface IKeeperSet { function setKeeper(address k, bool ok) external; }

/// @title KeelTimelock — every governance change waits in public before it can run
/// @notice Holds the governance role of the risk engine and the depth source, and the owner role of each market.
///         The admin queues a call; it can run only after `delay` and within GRACE after that. Anyone can read the
///         queue from the Queued events and leave before a change lands.
///         The guardian is a fast key that can only make things safer: stop NEW supply, deposits and borrows on a
///         market, remove a keeper, or cancel a queued call. It cannot move funds, raise a cap, change a parameter,
///         add a keeper or reopen a market. Repay, withdraw and liquidate are never paused by anyone.
///         Admin, guardian and nothing else can be changed, and only through the queue itself.
contract KeelTimelock {
    uint256 public constant MIN_DELAY = 1 days;
    uint256 public constant GRACE = 14 days;
    uint256 public immutable delay;
    address public admin;
    address public guardian;
    uint256 public nonce;
    mapping(bytes32 => uint256) public eta;          // 0: not queued

    event Queued(bytes32 indexed id, address indexed target, bytes data, uint256 eta);
    event Executed(bytes32 indexed id, address indexed target, bytes data);
    event Cancelled(bytes32 indexed id);
    event AdminSet(address indexed admin); event GuardianSet(address indexed guardian);
    event MarketPaused(address indexed market); event KeeperRemoved(address indexed source, address indexed keeper);
    error NotAdmin(); error NotGuardian(); error NotSelf(); error DelayTooShort(); error NotQueued(); error TooEarly(); error Expired(); error CallFailed(); error Zero();

    constructor(address admin_, address guardian_, uint256 delay_) {
        if (delay_ < MIN_DELAY) revert DelayTooShort();
        if (admin_ == address(0)) revert Zero();
        admin = admin_; guardian = guardian_; delay = delay_;
        emit AdminSet(admin_); emit GuardianSet(guardian_);
    }
    modifier onlyAdmin() { if (msg.sender != admin) revert NotAdmin(); _; }
    modifier onlyGuardian() { if (msg.sender != guardian && msg.sender != admin) revert NotGuardian(); _; }
    modifier onlySelf() { if (msg.sender != address(this)) revert NotSelf(); _; }

    /// Queue `target.call(data)`. Returns the id to execute or cancel it with.
    function queue(address target, bytes calldata data) external onlyAdmin returns (bytes32 id) {
        id = keccak256(abi.encode(target, data, nonce++));
        uint256 t = block.timestamp + delay; eta[id] = t;
        emit Queued(id, target, data, t);
    }
    /// Run a queued call. `n` is the nonce it was queued with (in the id; read it from the Queued event order).
    function execute(address target, bytes calldata data, uint256 n) external onlyAdmin returns (bytes memory out) {
        bytes32 id = keccak256(abi.encode(target, data, n));
        uint256 t = eta[id];
        if (t == 0) revert NotQueued();
        if (block.timestamp < t) revert TooEarly();
        if (block.timestamp > t + GRACE) revert Expired();
        delete eta[id];
        bool ok; (ok, out) = target.call(data);
        if (!ok) revert CallFailed();
        emit Executed(id, target, data);
    }
    function cancel(bytes32 id) external onlyGuardian { if (eta[id] == 0) revert NotQueued(); delete eta[id]; emit Cancelled(id); }

    /* ---------- guardian: immediate, and only ever tighter ---------- */
    function pauseMarket(IPausableMarket market) external onlyGuardian { market.pauseNew(); emit MarketPaused(address(market)); }
    function removeKeeper(IKeeperSet source, address keeper) external onlyGuardian { source.setKeeper(keeper, false); emit KeeperRemoved(address(source), keeper); }

    /* ---------- roles: only through the queue ---------- */
    function setAdmin(address a) external onlySelf { if (a == address(0)) revert Zero(); admin = a; emit AdminSet(a); }
    function setGuardian(address g) external onlySelf { guardian = g; emit GuardianSet(g); }
}
