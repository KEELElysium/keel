#!/bin/bash
# Keel on Elysium: turns on the lender reserve and hands governance to a timelock. Run AFTER deploy-market.sh. Steps:
#   1. checks (Elysium, wallet, the market from market.mainnet.txt)
#   2. sets the lender reserve (10% of interest by default)
#   3. deploys KeelTimelock (48-hour delay) with keel-gov as admin and GUARDIAN as the fast, tighten-only key
#   4. hands over: risk engine governance, oracle governance and market ownership move to the timelock
# After this, no parameter, cap, keeper or owner can change without waiting 48 hours in public.
# The guardian can only pause new positions, remove a keeper or cancel a queued change.
# Run from the keel folder:  GUARDIAN=0x… bash mainnet/deploy-timelock.sh      (optional: DELAY_HOURS=48 RESERVE_BPS=1000)
set -euo pipefail
export PATH="$PATH:$HOME/.foundry/bin"
cd "$(dirname "$0")/.."
ROOT="$(pwd)"
RPC=https://rpc.elysium.kinetiq.xyz
[ -f "$ROOT/market.mainnet.txt" ] || { echo "Run mainnet/deploy-market.sh first (market.mainnet.txt is missing)."; exit 1; }
grep -q '^timelock=' "$ROOT/market.mainnet.txt" && { echo "A timelock is already recorded in market.mainnet.txt."; exit 1; }
ORACLE=$(grep '^oracle=' "$ROOT/market.mainnet.txt" | cut -d= -f2)
ENGINE=$(grep '^engine=' "$ROOT/market.mainnet.txt" | cut -d= -f2)
MARKET=$(grep '^market=' "$ROOT/market.mainnet.txt" | cut -d= -f2)
: "${GUARDIAN:?Set GUARDIAN=0x… (a separate wallet that can pause new positions; it cannot move funds or loosen anything)}"
DELAY=$(( ${DELAY_HOURS:-48} * 3600 ))
RESERVE_BPS=${RESERVE_BPS:-1000}

say() { printf '\n\033[1m%s\033[0m\n' "$1"; }

say "1/4  Checks…"
[ "$(cast chain-id --rpc-url $RPC)" = "99901" ] || { echo "Not Elysium"; exit 1; }
printf "Password of the 'keel-gov' wallet: "; read -rs PW; echo
GOV=$(cast wallet address --account keel-gov --password "$PW")
[ "$(cast call --rpc-url $RPC $MARKET 'owner()(address)')" = "$GOV" ] || { echo "keel-gov does not own the market."; exit 1; }
echo "Wallet $GOV · market $MARKET · guardian $GUARDIAN · delay ${DELAY_HOURS:-48}h · reserve $RESERVE_BPS bps"
printf "Type YES to hand governance to a timelock. After this every change takes %s hours: " "${DELAY_HOURS:-48}"; read -r OK
[ "$OK" = "YES" ] || { echo "Stopped. Nothing was changed."; exit 1; }

say "2/4  Turning on the lender reserve…"
cast send --rpc-url $RPC --account keel-gov --password "$PW" $MARKET "setReserveBps(uint16)" $RESERVE_BPS >/dev/null
echo "Reserve: $(cast call --rpc-url $RPC $MARKET 'reserveBps()(uint16)') bps of interest"

say "3/4  Deploying the timelock…"
TIMELOCK=$(forge create --root "$ROOT/contracts" --rpc-url $RPC --account keel-gov --password "$PW" --broadcast \
  src/KeelTimelock.sol:KeelTimelock --constructor-args $GOV $GUARDIAN $DELAY | awk '/Deployed to:/{print $3}')
[ -n "$TIMELOCK" ] || { echo "Timelock deployment failed. Governance was not moved."; exit 1; }
printf "timelock=%s\nguardian=%s\n" "$TIMELOCK" "$GUARDIAN" >> "$ROOT/market.mainnet.txt"
echo "Timelock: $TIMELOCK"

say "4/4  Handing over…"
cast send --rpc-url $RPC --account keel-gov --password "$PW" $ENGINE "setGovernance(address)" $TIMELOCK >/dev/null
cast send --rpc-url $RPC --account keel-gov --password "$PW" $ORACLE "setGovernance(address)" $TIMELOCK >/dev/null
cast send --rpc-url $RPC --account keel-gov --password "$PW" $MARKET "setOwner(address)" $TIMELOCK >/dev/null
echo "Engine governance: $(cast call --rpc-url $RPC $ENGINE 'governance()(address)')"
echo "Oracle governance: $(cast call --rpc-url $RPC $ORACLE 'governance()(address)')"
echo "Market owner:      $(cast call --rpc-url $RPC $MARKET 'owner()(address)')"
forge verify-contract --root "$ROOT/contracts" $TIMELOCK src/KeelTimelock.sol:KeelTimelock --chain 99901 --verifier blockscout \
  --verifier-url https://elysium.kinetiq.xyz/api/ --constructor-args $(cast abi-encode "constructor(address,address,uint256)" $GOV $GUARDIAN $DELAY) --watch || true
echo
echo "Set TIMELOCK=$TIMELOCK on the host."
echo "Pause new positions (guardian):  cast send --rpc-url $RPC $TIMELOCK 'pauseMarket(address)' $MARKET"
echo "Queue a change (admin):          cast send --rpc-url $RPC --account keel-gov $TIMELOCK 'queue(address,bytes)' <target> <calldata>"
