# Keel — depth-aware credit for Elysium

> **Collateral is worth what the book can absorb.**

Keel is an isolated lending market and a risk primitive for Elysium (Kinetiq's layer 2 for Hyperliquid, chain 99901).
Borrow USDC against HYPE. Loan-to-value, liquidation threshold, borrow caps and liquidation size are all computed from
**live order-book depth**: Hyperliquid's book plus Elysium AMM liquidity, instead of a fixed number per asset. The same
depth report is stored on-chain so any Elysium contract can price collateral the same way.

Keel is a fork of [Isobath](https://github.com/isobath09-stack/isobath) (MIT). The contracts, keeper, risk engine and
data adapters are the upstream code; the site is new, and so are the four safeguards below. See [`docs/upstream/NOTE.md`](docs/upstream/NOTE.md).

## How a limit is computed (`js/risk.js`, `contracts/src/KeelRiskEngine.sol`)

For a position whose collateral is worth **S**:

```
chunk C       = κ · BidDepth(bonus / 2)                         largest single liquidation the book absorbs
n(S)          = ceil(S / C)                                     chunk-sized liquidations needed
unwind(S)     = horizon + 60 · (n − 1) / refillsPerHour  [min]  time exposed while the position is sold down
impact(S)     = s(min(S, C)) + (n − 1) · ρ · s(C)               temporary impact plus the permanent share ρ
LT(S)         = 1 − bonus − impact(S)
buffer(S)     = max( z · σ1m · √unwind ,  worst 7-day fall over any unwind-long window )
LTV(S)        = min(maxLtv, LT(S) − buffer(S))
collateralCap = C · refillsPerHour · unwindHours
```

- A thinner book means a smaller chunk, more chunks, a longer unwind and a **lower LTV**, with no governance vote.
- Bigger positions get lower LTVs than small ones on the same asset.
- A liquidation call repays at most **one chunk**, so each sale fits what the book can take.
- The liquidation threshold never drops below 50%.

Defaults: bonus 5%, horizon 30 min, z = 2.33, κ = 25%, 4 refills/h, 4 unwind hours, ρ = 0.5, max LTV 80%.

## What Keel adds to the upstream contracts

| Safeguard | What it does |
|---|---|
| **48-hour timelock** (`KeelTimelock`) | Governs the engine, the oracle and each market. Every parameter, cap, keeper and owner change is queued on-chain and can run only after the delay. |
| **Tighten-only guardian** | A fast key that can pause new supply, deposits and borrows, remove a keeper or cancel a queued change. It cannot move funds or loosen anything. Repay, withdraw and liquidate are never paused. |
| **Keeper quorum** (`postQuorum`) | The oracle can require several distinct keepers to sign the same depth report, so one key cannot move the price. |
| **Lender reserve** | A share of interest (10% at launch, at most 25%) is held as pool shares nobody can withdraw. Written-off debt burns the reserve before it touches lenders. |

Tests for these are in `contracts/test/KeelK1.t.sol` (25 tests).

## What is in the repository

```
contracts/src     IDepthSource, KeeperDepthSource (EIP-712, keeper quorum), PrecompileDepthSource, KeelRiskEngine,
                  KeelMarket (pause, lender reserve), KeelTimelock
contracts/test    89 Foundry tests, invariant suite included
keeper/           server keeper: signs and posts HYPE depth reports (run.mjs), kHYPE adapter (run-khype.mjs)
depthclock/       read-only depth history for the 40 most traded perps (Liquidity page)
js/               the app as ES modules: data adapters, depth maths, risk engine mirror, on-chain desk, views
js/cine.js        the home chart: the live HYPE book drawn as a nautical chart (WebGL2)
css/app.css       the stylesheet
server.mjs        one service: site + depth clock + keeper
mainnet/          deploy-oracle.sh, deploy-market.sh, deploy-timelock.sh
rehearsal/        full deployment on a local fork of Elysium with test funds
test/e2e.mjs      build, server and live-book checks
```

No runtime dependencies. Node 20+.

## Run it

```
npm run dev      # http://localhost:8374, ES modules, no build step
npm run build    # writes the single-file index.html
npm start        # serves the built page
npm test         # 25 checks
cd contracts && forge test   # 89 tests
```

Every figure on the site is read live in the browser from Hyperliquid's public API and Elysium's RPC.

## Go live on Elysium

1. Create the governance keystore once: `cast wallet import keel-gov --interactive`. Fund it with a little HYPE on Elysium.
2. `bash mainnet/deploy-oracle.sh` deploys `KeeperDepthSource`, creates a gas-only keeper wallet (key in
   `keeper.local.js`, never publish it) and authorises it.
3. On the host, set `ORACLE` and `KEEPER_KEY`. The keeper starts inside the service and posts when HYPE moves 0.5% or
   every 5 minutes.
4. `bash mainnet/deploy-market.sh` deploys `KeelRiskEngine` and the HYPE `KeelMarket`, opens it with the launch caps
   (`SUPPLY_CAP_USDC`, `COLLATERAL_CAP_USD`) and verifies both sources. It prints `ORACLE`, `ENGINE` and `MARKET`.
5. Set those on the host and redeploy. The lending desk opens as soon as `MARKET` is set.
6. `GUARDIAN=0x… bash mainnet/deploy-timelock.sh` turns on the lender reserve, deploys the 48-hour timelock and hands the
   engine, the oracle and the market to it. From then on every change waits 48 hours on-chain.

Host environment:

| Variable | Meaning |
|---|---|
| `PORT` | site port (Dockerfile sets 8080) |
| `ORACLE` | `KeeperDepthSource` address |
| `ENGINE` | `KeelRiskEngine` address |
| `MARKET` | HYPE `KeelMarket` address |
| `KEEPER_KEY` | keeper private key, gas only |
| `TOKEN`, `TOKEN_TRADE`, `TOKEN_CHART` | $KEEL contract address and links |
| `DATA_DIR` | depth-clock samples (Dockerfile sets `/data`; mount a volume there) |

## Rehearsal on a local fork

```
anvil --fork-url https://rpc.elysium.kinetiq.xyz      # tab 1
bash rehearsal/deploy.sh                               # tab 2: oracle, engine, market, test funds
npm run dev                                            # connect uses the local test account
bash rehearsal/stop.sh
```

## Security

See [SECURITY.md](SECURITY.md). The contract review history is in [`docs/upstream`](docs/upstream).

## License

MIT. Copyright Isobath contributors and Keel contributors.
