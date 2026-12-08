// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {DepthReport, IDepthSource} from "../src/IDepthSource.sol";
import {KeeperDepthSource} from "../src/KeeperDepthSource.sol";
import {KeelRiskEngine} from "../src/KeelRiskEngine.sol";
import {KeelMarket, IERC20} from "../src/KeelMarket.sol";
import {KeelTimelock, IPausableMarket, IKeeperSet} from "../src/KeelTimelock.sol";
import {TestToken} from "./Keel.t.sol";

interface VmK {
    function warp(uint256) external;
    function startPrank(address) external;
    function stopPrank() external;
    function prank(address) external;
    function addr(uint256) external returns (address);
    function sign(uint256, bytes32) external returns (uint8, bytes32, bytes32);
    function expectRevert(bytes4) external;
}

/// Keel K1: governance timelock with a tighten-only guardian, keeper quorum, pause for new positions, lender reserve.
contract KeelK1Test {
    bool public IS_TEST = true;
    VmK constant vm = VmK(address(uint160(uint256(keccak256("hevm cheat code")))));

    bytes32 constant M = keccak256("HYPE");
    uint256 constant K1 = 0xA11CE; uint256 constant K2 = 0xB0B; uint256 constant K3 = 0xCAFE;
    address constant LENDER = address(0x1001);
    address constant BORROWER = address(0x1002);
    address constant LIQUIDATOR = address(0x1003);
    address constant SMALL = address(0x1004);
    address constant GUARDIAN = address(0x6A4D);
    address constant STRANGER = address(0xBEEF);
    uint256 constant DELAY = 2 days;

    TestToken usdc; TestToken whype;
    KeeperDepthSource src; KeelRiskEngine engine; KeelMarket market; KeelTimelock tl;

    function setUp() public {
        vm.warp(1_000_000);
        usdc = new TestToken(6); whype = new TestToken(18);
        src = new KeeperDepthSource(address(this), 300, 2000);
        src.setKeeper(vm.addr(K1), true);
        engine = new KeelRiskEngine(address(this), IDepthSource(address(src)));
        engine.setParams(M, _params(8000));
        market = new KeelMarket(IERC20(address(whype)), IERC20(address(usdc)), engine, M, address(this), 2_000_000e6, 1_000_000e6);
        market.setGuard(true, 2_000_000e6, 1_000_000e6);
        tl = new KeelTimelock(address(this), GUARDIAN, DELAY);
        _post(38e8);
        usdc.mint(LENDER, 1_000_000e6); usdc.mint(LIQUIDATOR, 1_000_000e6); usdc.mint(BORROWER, 100_000e6); whype.mint(BORROWER, 10_000e18); whype.mint(SMALL, 100e18);
        vm.startPrank(LENDER); usdc.approve(address(market), type(uint256).max); market.supply(1_000_000e6); vm.stopPrank();
        vm.startPrank(BORROWER); whype.approve(address(market), type(uint256).max); usdc.approve(address(market), type(uint256).max); vm.stopPrank();
        vm.startPrank(SMALL); whype.approve(address(market), type(uint256).max); usdc.approve(address(market), type(uint256).max); vm.stopPrank();
        vm.startPrank(LIQUIDATOR); usdc.approve(address(market), type(uint256).max); vm.stopPrank();
    }
    function _params(uint16 maxLtv) internal pure returns (KeelRiskEngine.Params memory) {
        return KeelRiskEngine.Params({ bonusBps: 500, horizonMin: 30, zE2: 233, kappaBps: 10, refillsPerHour: 4, unwindHours: 4, maxLtvBps: maxLtv, permanentBps: 5000, maxSizeChunks: 64 });
    }
    function _report(uint256 priceE8) internal view returns (DepthReport memory r) {
        r.timestamp = uint64(block.timestamp); r.hcTime = uint64(block.timestamp * 1000); r.priceE8 = uint128(priceE8);
        r.sigma1mBpsE2 = 1000; r.tailBpsPerHour = 150;
        r.bidDepthUsdE6 = [uint128(200_000e6), 500_000e6, 1_000_000e6, 2_000_000e6, 4_000_000e6, 8_000_000e6];
    }
    function _post(uint256 priceE8) internal {
        DepthReport memory r = _report(priceE8);
        (uint8 v, bytes32 rs, bytes32 ss) = vm.sign(K1, src.digest(M, r));
        src.post(M, r, v, rs, ss);
    }
    function _repost(uint256 priceE8) internal { vm.warp(block.timestamp + 60); _post(priceE8); }
    function _handOver() internal { engine.setGovernance(address(tl)); src.setGovernance(address(tl)); market.setOwner(address(tl)); }
    function _lenderValue() internal view returns (uint256) { return market.shares(LENDER) * (market.totalAssets() + 1) / (market.totalShares() + 1e6); }

    /* ---------- timelock ---------- */
    function test_K1_constructorRefusesShortDelay() public {
        vm.expectRevert(KeelTimelock.DelayTooShort.selector);
        new KeelTimelock(address(this), GUARDIAN, 1 days - 1);
    }
    function test_K1_afterHandoverDirectChangesAreRefused() public {
        _handOver();
        vm.expectRevert(KeelRiskEngine.NotGovernance.selector); engine.setParams(M, _params(9000));
        vm.expectRevert(KeeperDepthSource.NotGovernance.selector); src.setKeeper(STRANGER, true);
        vm.expectRevert(KeelMarket.NotOwner.selector); market.setGuard(true, type(uint256).max, type(uint256).max);
    }
    function test_K1_changeWaitsOutTheDelay() public {
        _handOver();
        bytes memory data = abi.encodeCall(KeelRiskEngine.setParams, (M, _params(7000)));
        bytes32 id = tl.queue(address(engine), data);
        require(tl.eta(id) == block.timestamp + DELAY, "eta");
        vm.expectRevert(KeelTimelock.TooEarly.selector); tl.execute(address(engine), data, 0);
        vm.warp(block.timestamp + DELAY - 1);
        vm.expectRevert(KeelTimelock.TooEarly.selector); tl.execute(address(engine), data, 0);
        (,,,,,, uint16 before,,) = engine.params(M); require(before == 8000, "changed early");
        vm.warp(block.timestamp + 1);
        tl.execute(address(engine), data, 0);
        (,,,,,, uint16 afterLtv,,) = engine.params(M); require(afterLtv == 7000, "not applied");
        vm.expectRevert(KeelTimelock.NotQueued.selector); tl.execute(address(engine), data, 0);   // one use only
    }
    function test_K1_queuedChangeExpires() public {
        _handOver();
        bytes memory data = abi.encodeCall(KeelRiskEngine.setParams, (M, _params(7000)));
        tl.queue(address(engine), data);
        vm.warp(block.timestamp + DELAY + 14 days + 1);
        vm.expectRevert(KeelTimelock.Expired.selector); tl.execute(address(engine), data, 0);
    }
    function test_K1_onlyAdminQueuesAndExecutes() public {
        bytes memory data = abi.encodeCall(KeelRiskEngine.setParams, (M, _params(7000)));
        vm.prank(STRANGER); vm.expectRevert(KeelTimelock.NotAdmin.selector); tl.queue(address(engine), data);
        vm.prank(GUARDIAN); vm.expectRevert(KeelTimelock.NotAdmin.selector); tl.queue(address(engine), data);
        tl.queue(address(engine), data);
        vm.warp(block.timestamp + DELAY);
        vm.prank(GUARDIAN); vm.expectRevert(KeelTimelock.NotAdmin.selector); tl.execute(address(engine), data, 0);
    }
    function test_K1_guardianCancelsAQueuedChange() public {
        _handOver();
        bytes memory data = abi.encodeCall(KeelRiskEngine.setParams, (M, _params(9500)));
        bytes32 id = tl.queue(address(engine), data);
        vm.prank(STRANGER); vm.expectRevert(KeelTimelock.NotGuardian.selector); tl.cancel(id);
        vm.prank(GUARDIAN); tl.cancel(id);
        vm.warp(block.timestamp + DELAY);
        vm.expectRevert(KeelTimelock.NotQueued.selector); tl.execute(address(engine), data, 0);
    }
    function test_K1_failedCallReverts() public {
        _handOver();
        KeelRiskEngine.Params memory p = _params(9600);                 // above the engine's 95% bound
        bytes memory data = abi.encodeCall(KeelRiskEngine.setParams, (M, p));
        tl.queue(address(engine), data);
        vm.warp(block.timestamp + DELAY);
        vm.expectRevert(KeelTimelock.CallFailed.selector); tl.execute(address(engine), data, 0);
    }
    function test_K1_rolesChangeOnlyThroughTheQueue() public {
        vm.expectRevert(KeelTimelock.NotSelf.selector); tl.setAdmin(STRANGER);
        vm.expectRevert(KeelTimelock.NotSelf.selector); tl.setGuardian(STRANGER);
        bytes memory data = abi.encodeCall(KeelTimelock.setGuardian, (STRANGER));
        tl.queue(address(tl), data);
        vm.warp(block.timestamp + DELAY);
        tl.execute(address(tl), data, 0);
        require(tl.guardian() == STRANGER, "guardian not changed");
    }

    /* ---------- guardian: tighter only ---------- */
    function test_K1_guardianPausesNewPositionsOnly() public {
        vm.startPrank(BORROWER); market.deposit(1000e18); market.borrow(10_000e6); vm.stopPrank();
        _handOver();
        vm.prank(STRANGER); vm.expectRevert(KeelTimelock.NotGuardian.selector); tl.pauseMarket(IPausableMarket(address(market)));
        vm.prank(GUARDIAN); tl.pauseMarket(IPausableMarket(address(market)));
        require(market.paused(), "not paused");
        vm.prank(LENDER); vm.expectRevert(KeelMarket.Paused.selector); market.supply(1e6);
        vm.prank(BORROWER); vm.expectRevert(KeelMarket.Paused.selector); market.deposit(1e18);
        vm.prank(BORROWER); vm.expectRevert(KeelMarket.Paused.selector); market.borrow(1e6);
        // every way out stays open
        vm.prank(BORROWER); market.repay(5_000e6);
        vm.prank(BORROWER); market.withdrawCollateral(100e18);
        uint256 sh = market.shares(LENDER);
        vm.prank(LENDER); market.withdraw(sh / 2);
        require(usdc.balanceOf(LENDER) > 0, "lender could not leave");
    }
    function test_K1_liquidationsRunWhilePaused() public {
        vm.startPrank(BORROWER); market.deposit(1000e18); market.borrow(30_000e6); vm.stopPrank();
        _handOver();
        vm.prank(GUARDIAN); tl.pauseMarket(IPausableMarket(address(market)));
        _repost(31e8); _repost(30e8);
        require(market.healthBps(BORROWER) < 10_000, "setup: liquidatable");
        uint256 d = market.debtOf(BORROWER);
        vm.prank(LIQUIDATOR); market.liquidate(BORROWER, type(uint256).max);
        require(market.debtOf(BORROWER) < d, "liquidation blocked by pause");
    }
    function test_K1_guardianCannotReopen() public {
        _handOver();
        vm.prank(GUARDIAN); tl.pauseMarket(IPausableMarket(address(market)));
        vm.prank(GUARDIAN); vm.expectRevert(KeelMarket.NotOwner.selector); market.unpause();
        bytes memory data = abi.encodeCall(KeelMarket.unpause, ());
        vm.prank(GUARDIAN); vm.expectRevert(KeelTimelock.NotAdmin.selector); tl.queue(address(market), data);
        tl.queue(address(market), data);                                // the admin can, after the delay
        vm.warp(block.timestamp + DELAY);
        tl.execute(address(market), data, 0);
        require(!market.paused(), "still paused");
    }
    function test_K1_pauseIsOwnerOnly() public {
        vm.prank(STRANGER); vm.expectRevert(KeelMarket.NotOwner.selector); market.pauseNew();
        vm.prank(STRANGER); vm.expectRevert(KeelMarket.NotOwner.selector); market.unpause();
    }
    function test_K1_guardianRemovesAKeeperAtOnce() public {
        _handOver();
        vm.prank(GUARDIAN); tl.removeKeeper(IKeeperSet(address(src)), vm.addr(K1));
        vm.warp(block.timestamp + 10);
        DepthReport memory r = _report(38e8);
        (uint8 v, bytes32 rs, bytes32 ss) = vm.sign(K1, src.digest(M, r));
        vm.expectRevert(KeeperDepthSource.UnknownKeeper.selector); src.post(M, r, v, rs, ss);
    }

    /* ---------- keeper quorum ---------- */
    function _sig(uint256 pk, bytes32 d) internal returns (bytes memory) { (uint8 v, bytes32 rs, bytes32 ss) = vm.sign(pk, d); return abi.encodePacked(rs, ss, v); }
    function _sorted2(uint256 a, uint256 b, bytes32 d) internal returns (bytes memory) {
        return vm.addr(a) < vm.addr(b) ? bytes.concat(_sig(a, d), _sig(b, d)) : bytes.concat(_sig(b, d), _sig(a, d));
    }
    function _quorumOn() internal { src.setKeeper(vm.addr(K2), true); src.setKeeper(vm.addr(K3), true); src.setQuorum(2); vm.warp(block.timestamp + 10); }
    function test_K1_quorumRefusesASingleSignature() public {
        _quorumOn();
        DepthReport memory r = _report(39e8); bytes32 d = src.digest(M, r);
        (uint8 v, bytes32 rs, bytes32 ss) = vm.sign(K1, d);
        vm.expectRevert(KeeperDepthSource.QuorumNotMet.selector); src.post(M, r, v, rs, ss);
        bytes memory one = _sig(K1, d);
        vm.expectRevert(KeeperDepthSource.QuorumNotMet.selector); src.postQuorum(M, r, one);
        require(engine.report(M).priceE8 == 38e8, "price moved on one signature");
    }
    function test_K1_quorumAcceptsTwoOfThree() public {
        _quorumOn();
        DepthReport memory r = _report(39e8);
        bytes memory sigs = _sorted2(K1, K3, src.digest(M, r));
        src.postQuorum(M, r, sigs);
        require(engine.report(M).priceE8 == 39e8, "report not stored");
    }
    function test_K1_quorumRefusesARepeatedSigner() public {
        _quorumOn();
        DepthReport memory r = _report(39e8); bytes32 d = src.digest(M, r);
        bytes memory twice = bytes.concat(_sig(K1, d), _sig(K1, d));
        vm.expectRevert(KeeperDepthSource.BadSignature.selector); src.postQuorum(M, r, twice);
    }
    function test_K1_quorumRefusesAnOutsider() public {
        _quorumOn();
        DepthReport memory r = _report(39e8);
        bytes memory sigs = _sorted2(K1, 0xBAD, src.digest(M, r));
        vm.expectRevert(KeeperDepthSource.UnknownKeeper.selector); src.postQuorum(M, r, sigs);
    }
    function test_K1_quorumKeepsTheCircuitBreaker() public {
        _quorumOn();
        DepthReport memory r = _report(20e8);
        bytes memory sigs = _sorted2(K1, K2, src.digest(M, r));
        vm.expectRevert(KeeperDepthSource.PriceJump.selector); src.postQuorum(M, r, sigs);
    }
    function test_K1_quorumOfZeroIsRefused() public {
        vm.expectRevert(KeeperDepthSource.BadQuorum.selector); src.setQuorum(0);
        vm.prank(STRANGER); vm.expectRevert(KeeperDepthSource.NotGovernance.selector); src.setQuorum(2);
    }

    /* ---------- lender reserve ---------- */
    function test_K1_reserveIsBoundedAndOwnerOnly() public {
        vm.expectRevert(KeelMarket.ReserveTooHigh.selector); market.setReserveBps(2501);
        vm.prank(STRANGER); vm.expectRevert(KeelMarket.NotOwner.selector); market.setReserveBps(1000);
        market.setReserveBps(2500); require(market.reserveBps() == 2500, "not set");
    }
    function test_K1_reserveTakesItsShareOfInterest() public {
        market.setReserveBps(1000);
        vm.startPrank(BORROWER); market.deposit(1000e18); market.borrow(30_000e6); vm.stopPrank();
        uint256 lender0 = _lenderValue();
        vm.warp(block.timestamp + 365 days); _post(38e8);
        vm.prank(BORROWER); market.repay(1e6);                           // accrues
        uint256 interest = market.totalAssets() - 1_000_000e6;
        uint256 rsv = market.reserveAssets();
        require(interest > 600e6, "setup: a year of interest");
        require(rsv * 1000 >= interest * 99 && rsv * 1000 <= interest * 101, "reserve is not 10% of the interest");
        uint256 gain = _lenderValue() - lender0;
        require(gain + rsv <= interest + 2 && gain + rsv + 1e4 >= interest, "interest not split between lenders and reserve");
        require(market.shares(address(market)) > 0, "reserve holds no shares");
    }
    function test_K1_reserveOffByDefault() public {
        vm.startPrank(BORROWER); market.deposit(1000e18); market.borrow(30_000e6); vm.stopPrank();
        vm.warp(block.timestamp + 365 days); _post(38e8);
        vm.prank(BORROWER); market.repay(1e6);
        require(market.reserveAssets() == 0 && market.shares(address(market)) == 0, "reserve grew while off");
    }
    /// The reserve is larger than the loss: lenders lose nothing when the debt is written off.
    function test_K1_reserveAbsorbsBadDebtBeforeLenders() public {
        market.setReserveBps(1000);
        vm.startPrank(BORROWER); market.deposit(1800e18); market.borrow(30_000e6); vm.stopPrank();
        vm.startPrank(SMALL); market.deposit(10e18); market.borrow(290e6); vm.stopPrank();
        vm.warp(block.timestamp + 4 * 365 days); _post(38e8);
        vm.prank(BORROWER); market.repay(type(uint256).max);            // the large loan leaves in full
        uint256 rsv0 = market.reserveAssets();
        _repost(31e8); _repost(25e8); _repost(20e8); _repost(16e8);
        uint256 debt = market.currentDebt(SMALL);
        require(market.valueUsd(10e18) < debt, "setup: underwater");
        require(rsv0 > debt - market.valueUsd(10e18) + 20e6, "setup: reserve covers the loss");
        vm.prank(LIQUIDATOR); market.repayFor(SMALL, 1e6);               // accrue, so before/after use one index
        uint256 lender0 = _lenderValue();
        vm.prank(LIQUIDATOR); market.liquidate(SMALL, type(uint256).max);
        require(market.debtOf(SMALL) == 0 && market.collateralOf(SMALL) == 0, "position not closed");
        require(_lenderValue() + 1e4 >= lender0, "lender lost money although the reserve covered it");
        require(market.reserveAssets() < rsv0, "reserve untouched");
        require(market.reserveAssets() > 0, "reserve over-burned");
    }
    /// The loss is larger than the reserve: the whole reserve goes first, lenders take only the rest.
    function test_K1_reserveGoesFirstWhenTheLossIsLarger() public {
        market.setReserveBps(1000);
        vm.startPrank(BORROWER); market.deposit(1000e18); market.borrow(30_000e6); vm.stopPrank();
        vm.warp(block.timestamp + 365 days); _post(38e8);
        _repost(31e8); _repost(25e8); _repost(20e8); _repost(16e8);
        vm.prank(LIQUIDATOR); market.repayFor(BORROWER, 1e6);
        uint256 rsv0 = market.reserveAssets(); require(rsv0 > 50e6, "setup: reserve built");
        uint256 lender0 = _lenderValue();
        uint256 debt = market.debtOf(BORROWER);
        uint256 paid = usdc.balanceOf(LIQUIDATOR);
        vm.prank(LIQUIDATOR); market.liquidate(BORROWER, type(uint256).max);
        paid -= usdc.balanceOf(LIQUIDATOR);
        uint256 bad = debt - paid;
        require(market.shares(address(market)) == 0, "reserve not used up");
        uint256 lost = lender0 - _lenderValue();
        require(lost + rsv0 <= bad + 1e4 && lost + rsv0 + 1e4 >= bad, "lenders did not lose exactly the loss minus the reserve");
    }
    function test_K1_nobodyCanWithdrawTheReserve() public {
        market.setReserveBps(1000);
        vm.startPrank(BORROWER); market.deposit(1000e18); market.borrow(30_000e6); vm.stopPrank();
        vm.warp(block.timestamp + 365 days); _post(38e8);
        vm.prank(BORROWER); market.repay(1e6);
        uint256 rs = market.shares(address(market)); require(rs > 0, "setup");
        // the owner holds no claim on the reserve shares: its own balance is zero, so a withdrawal underflows
        (bool ok,) = address(market).call(abi.encodeCall(KeelMarket.withdraw, (rs)));
        require(!ok, "owner withdrew the reserve");
        require(market.shares(address(market)) == rs, "reserve moved");
    }
}
