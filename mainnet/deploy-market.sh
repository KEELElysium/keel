#!/bin/bash
# Keel on Elysium: deploys the risk engine and the HYPE market on top of the oracle from deploy-oracle.sh. Steps:
#   1. checks (Elysium, wallet, oracle has a fresh HYPE report, all tests pass)
#   2. deploys KeelRiskEngine and sets the HYPE parameters
#   3. deploys KeelMarket (WHYPE collateral, USDC debt) and opens it with the caps below
#   4. verifies both sources on the explorer
#   5. prints the three values to set on the host: ORACLE, ENGINE, MARKET
# Uses the Foundry keystore "keel-gov". Gas costs a few cents of HYPE.
# Run from the keel folder:  bash mainnet/deploy-market.sh        (caps: SUPPLY_CAP_USDC=10000 COLLATERAL_CAP_USD=15000)
set -euo pipefail
export PATH="$PATH:$HOME/.foundry/bin"
cd "$(dirname "$0")/.."
ROOT="$(pwd)"
RPC=https://rpc.elysium.kinetiq.xyz
[ -f "$ROOT/oracle.mainnet.js" ] || { echo "Run mainnet/deploy-oracle.sh first (oracle.mainnet.js is missing)."; exit 1; }
ORACLE=$(grep -oE "source: '0x[0-9a-fA-F]{40}'" "$ROOT/oracle.mainnet.js" | grep -oE "0x[0-9a-fA-F]{40}")
PARAMS="(500,30,233,2500,4,4,8000,5000,64)"   # bonus 5%, horizon 30m, z 2.33, kappa 25%, 4 refills/h, 4 unwind hours, max LTV 80%, rho 0.5
WHYPE=0xba876237b0f021a6c6d852d6c26e107997cc5e81
USDC=0xb47c4c8f73f009cc0c0d3f92b388d13e293f0b65
SUPPLY_CAP=$(( ${SUPPLY_CAP_USDC:-10000} * 1000000 ))
COLLATERAL_CAP=$(( ${COLLATERAL_CAP_USD:-15000} * 1000000 ))
MID=$(cast keccak HYPE)

say() { printf '\n\033[1m%s\033[0m\n' "$1"; }
if [ -f "$ROOT/market.mainnet.txt" ]; then echo "A market is already deployed (see market.mainnet.txt)."; exit 1; fi

say "1/5  Checks…"
[ "$(cast chain-id --rpc-url $RPC)" = "99901" ] || { echo "Not Elysium"; exit 1; }
printf "Password of the 'keel-gov' wallet: "; read -rs PW; echo
GOV=$(cast wallet address --account keel-gov --password "$PW")
echo "Wallet $GOV · $(cast balance --rpc-url $RPC --ether $GOV) HYPE · oracle $ORACLE"
cast call --rpc-url $RPC $ORACLE "latest(bytes32)" $MID >/dev/null || { echo "The oracle has no fresh HYPE report. Start the keeper first (KEEPER_KEY + ORACLE on the host), wait for its first post, then run this again."; exit 1; }
echo "Oracle fresh ✓"
(cd "$ROOT/contracts" && forge test) > "$ROOT/contracts/cache/tests.log" 2>&1 || { tail -40 "$ROOT/contracts/cache/tests.log"; echo; echo "Tests failed: nothing was deployed."; exit 1; }
echo "All tests ✓"
printf "Type YES to deploy the risk engine and the HYPE market (caps %s USDC supplied / \$%s collateral): " "${SUPPLY_CAP_USDC:-10000}" "${COLLATERAL_CAP_USD:-15000}"; read -r OK
[ "$OK" = "YES" ] || { echo "Stopped. Nothing was changed."; exit 1; }

say "2/5  Deploying the risk engine…"
ENGINE=$(forge create --root "$ROOT/contracts" --rpc-url $RPC --account keel-gov --password "$PW" --broadcast \
  src/KeelRiskEngine.sol:KeelRiskEngine --constructor-args $GOV $ORACLE | awk '/Deployed to:/{print $3}')
[ -n "$ENGINE" ] || { echo "Engine deployment failed. Nothing else was changed."; exit 1; }
cast send --rpc-url $RPC --account keel-gov --password "$PW" $ENGINE \
  "setParams(bytes32,(uint16,uint16,uint16,uint16,uint16,uint16,uint16,uint16,uint32))" $MID "$PARAMS" >/dev/null
cast call --rpc-url $RPC $ENGINE "quote(bytes32,uint256)" $MID $COLLATERAL_CAP >/dev/null || { echo "The engine cannot quote HYPE. Stopped before the market."; exit 1; }
echo "Engine: $ENGINE · quotes HYPE ✓"

say "3/5  Deploying the HYPE market…"
MARKET=$(forge create --root "$ROOT/contracts" --rpc-url $RPC --account keel-gov --password "$PW" --broadcast \
  src/KeelMarket.sol:KeelMarket --constructor-args $WHYPE $USDC $ENGINE $MID $GOV $SUPPLY_CAP $COLLATERAL_CAP | awk '/Deployed to:/{print $3}')
[ -n "$MARKET" ] || { echo "Market deployment failed."; exit 1; }
printf "oracle=%s\nengine=%s\nmarket=%s\nowner=%s\n" "$ORACLE" "$ENGINE" "$MARKET" "$GOV" > "$ROOT/market.mainnet.txt"
cast send --rpc-url $RPC --account keel-gov --password "$PW" $MARKET "setGuard(bool,uint256,uint256)" true $SUPPLY_CAP $COLLATERAL_CAP >/dev/null
echo "Market: $MARKET · open $(cast call --rpc-url $RPC $MARKET 'open()(bool)')"

say "4/5  Verifying the sources on the explorer…"
forge verify-contract --root "$ROOT/contracts" $ENGINE src/KeelRiskEngine.sol:KeelRiskEngine --chain 99901 --verifier blockscout \
  --verifier-url https://elysium.kinetiq.xyz/api/ --constructor-args $(cast abi-encode "constructor(address,address)" $GOV $ORACLE) --watch || true
forge verify-contract --root "$ROOT/contracts" $MARKET src/KeelMarket.sol:KeelMarket --chain 99901 --verifier blockscout \
  --verifier-url https://elysium.kinetiq.xyz/api/ --constructor-args $(cast abi-encode "constructor(address,address,address,bytes32,address,uint256,uint256)" $WHYPE $USDC $ENGINE $MID $GOV $SUPPLY_CAP $COLLATERAL_CAP) --watch || true

say "5/5  Set these three on the host, then redeploy the site:"
echo "ORACLE=$ORACLE"
echo "ENGINE=$ENGINE"
echo "MARKET=$MARKET"
echo
echo "Emergency close:  cast send --rpc-url $RPC --account keel-gov $MARKET 'setGuard(bool,uint256,uint256)' false 0 0"
