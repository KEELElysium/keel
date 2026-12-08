# Security

## Report a vulnerability

Use GitHub's private reporting: **Security → Report a vulnerability** on this repository. Only the Keel team sees the
report. You can stay anonymous. A working proof of concept as a Foundry test is required for a paid rating.

| Severity | Example | Reward |
|---|---|---|
| Critical | Theft or permanent freezing of funds; liquidating a healthy position | paid in USDC |
| Medium | Temporary freezing of funds; value shifted between users; a bypassable check | paid in USDC |
| Low | Incorrect behaviour with no funds at risk | credit |

In scope: `KeelMarket`, `KeelRiskEngine` and `KeeperDepthSource` at the addresses listed on the site. Out of scope:
issues already listed in the upstream review, attacks that need the governance key, and the website.

## What has been reviewed

- 89 Foundry tests, including an invariant suite (`contracts/test`). Run them with `cd contracts && forge test`.
- The contract code is the Isobath code with contracts renamed. Its line-by-line review, the bug-bounty findings and
  every fix are in [`docs/upstream/SECURITY-REVIEW.md`](docs/upstream/SECURITY-REVIEW.md), with the Slither report next
  to it. See [`docs/upstream/NOTE.md`](docs/upstream/NOTE.md).
- No outside audit firm has reviewed the contracts. Caps start low for that reason.
