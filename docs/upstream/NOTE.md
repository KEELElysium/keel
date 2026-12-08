# Upstream documents

Keel is a fork of [Isobath](https://github.com/isobath09-stack/isobath) (MIT). The Solidity in `contracts/src` is the
upstream code with the contracts renamed (`IsobathMarket` → `KeelMarket`, `IsobathRiskEngine` → `KeelRiskEngine`).

Keel's own changes to that code are marked `KEEL` or `K1` in the sources: a transferable engine governance (so it can
be handed to `KeelTimelock`), a keeper quorum on the depth source, and a pause for new positions plus a lender reserve
in the market. `KeelTimelock.sol` is new. The upstream review documents below do not cover these changes.

The files in this folder are the upstream project's own documents, unchanged: its security review, bug-bounty rules,
static-analysis report and traceability table. Addresses, dates and version numbers in them refer to the upstream
deployments, not to Keel's. They are kept because every finding and fix they describe applies to the code Keel runs.
