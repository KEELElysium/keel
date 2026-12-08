// Docs page, roadmap, contract registry, on-chain oracle history and site footer.
// History is read from ReportPosted events of the live KeeperDepthSource over Elysium's public RPC — nothing is stored elsewhere.
import { firstBlock } from './rpcfast.js';
import { ELYSIUM, LIVE_ORACLE, RISK, DEPLOYMENTS, DEPLOY } from './config.js';
import { esc, px, short, ago } from './fmt.js';

// Public links. GITHUB stays null until the repository exists; nothing links to it before then.
export const LINKS = { x: 'https://x.com/KEELOnElysium', github: 'https://github.com/KEELElysium/keel', site: 'https://keelelysium.xyz' };
// The $KEEL token. `address` is filled in when the contract is live; until then the site shows the ticker and where the address will appear.
export const KEEL = { address: DEPLOY.token || null, chart: DEPLOY.chart || null, trade: DEPLOY.trade || null };

const TOPIC_REPORT = '0x300f120d3b2360c9ee6a6ee00cf69fe29034bc15821cce848740ef73b0892f64'; // keccak("ReportPosted(bytes32,address,uint64,uint128)")
const addrLink = a => `<a class="n" href="${ELYSIUM.explorer}/address/${a}" target="_blank" rel="noopener" title="${a}">${short(a)}</a>`;

/* ---------- contract registry ---------- */
export function contractsTable() {
  const rows = [];
  if (LIVE_ORACLE) rows.push(['Depth oracle (KeeperDepthSource)', LIVE_ORACLE.source, '<span class="tag live">live</span> <span class="tag live">verified</span>', 'Stores keeper-signed HYPE price + bid depth reports; any contract reads them with latest(bytes32).']);
  const E = DEPLOYMENTS.riskEngine, M = DEPLOYMENTS.markets?.HYPE?.market;
  rows.push(['Risk engine (KeelRiskEngine)', E, E ? '<span class="tag live">live</span> <span class="tag live">verified</span>' : '<span class="tag next">address at launch</span>', 'Computes size-aware LTV, liquidation threshold (never below 50%) and caps from the oracle report.']);
  rows.push(['HYPE market (KeelMarket)', M, M ? '<span class="tag live">live</span> <span class="tag live">verified</span>' : '<span class="tag next">address at launch</span>', M ? "Isolated WHYPE/USDC lending, open to everyone. Collateral is limited only by live order-book depth." : 'Isolated WHYPE/USDC lending. Opens only after the internal security review is published.']);
  rows.push(['Precompile adapter (PrecompileDepthSource)', null, '<span class="tag next">waiting on Elysium</span>', "Reads HyperCore depth directly once Elysium's read precompile is public."]);
  return `<div class="scroll"><table><thead><tr><th>Contract</th><th>Address on Elysium (${ELYSIUM.chainId})</th><th>Status</th><th>Role</th></tr></thead><tbody>
    ${rows.map(([n, a, s, d]) => `<tr><td><b>${n}</b></td><td style="font-size:12.5px;white-space:nowrap">${a ? addrLink(a) : '<span class="faint">—</span>'}</td><td><span style="display:inline-flex;flex-wrap:wrap;gap:4px">${s}</span></td><td class="sub" style="font-size:13.5px;min-width:22ch">${d}</td></tr>`).join('')}
    </tbody></table></div>
    <p class="note">Source code: ${LINKS.github ? `<a href="${LINKS.github}" target="_blank" rel="noopener">${LINKS.github.replace('https://', '')}</a>` : 'publishing to GitHub'} · Solidity 0.8.24 · 64 Foundry tests passing, invariant suite included · security review in the repository.</p>`;
}

/* ---------- oracle history from events ---------- */
const H = { rows: null, err: '', busy: false, at: 0 };
async function rpc(method, params) {
  const r = await fetch(ELYSIUM.rpc, { method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(20000), body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  const j = await r.json(); if (j.error) throw new Error(j.error.message); return j.result;
}
const deployBlock = firstBlock;   // batched search, cached per browser (rpcfast.js)
async function logs(addr, from, to) {
  try { return await rpc('eth_getLogs', [{ address: addr, topics: [TOPIC_REPORT], fromBlock: '0x' + from.toString(16), toBlock: '0x' + to.toString(16) }]); }
  catch (e) { if (to - from < 1000) throw e; const m = Math.floor((from + to) / 2); return [...await logs(addr, from, m), ...await logs(addr, m + 1, to)]; }
}
export async function loadHistory() {
  if (!LIVE_ORACLE || H.busy || Date.now() - H.at < 60000) return H;
  H.busy = true;
  try {
    const latest = parseInt(await rpc('eth_blockNumber', []), 16);
    const from = await deployBlock(LIVE_ORACLE.source, latest);
    const L = await logs(LIVE_ORACLE.source, from, latest);
    H.rows = L.map(l => ({ ts: Number(BigInt('0x' + l.data.slice(2, 66))), price: Number(BigInt('0x' + l.data.slice(66, 130))) / 1e8, tx: l.transactionHash, keeper: '0x' + l.topics[2].slice(26) }))
      .sort((a, b) => a.ts - b.ts);
    H.err = ''; H.at = Date.now();
  } catch (e) { H.err = e.message || 'Could not read the oracle history'; }
  H.busy = false; return H;
}
function spark(rows) {
  const w = 1000, h = 220, p = 28;
  if (rows.length < 2) return '';
  const t0 = rows[0].ts, t1 = rows.at(-1).ts || t0 + 1, ps = rows.map(r => r.price), lo = Math.min(...ps), hi = Math.max(...ps), pad = (hi - lo || hi * 0.01) * 0.15;
  const X = t => p + (w - 2 * p) * (t - t0) / Math.max(1, t1 - t0), Y = v => h - p - (h - 2 * p) * (v - lo + pad) / (hi - lo + 2 * pad);
  const d = rows.map((r, i) => `${i ? 'L' : 'M'}${X(r.ts).toFixed(1)},${Y(r.price).toFixed(1)}`).join('');
  return `<svg viewBox="0 0 ${w} ${h}" style="width:100%;height:auto;display:block" role="img" aria-label="HYPE price reports written on-chain">
    <line x1="${p}" x2="${w - p}" y1="${Y(hi)}" y2="${Y(hi)}" stroke="var(--rule)" stroke-dasharray="3 4"/><line x1="${p}" x2="${w - p}" y1="${Y(lo)}" y2="${Y(lo)}" stroke="var(--rule)" stroke-dasharray="3 4"/>
    <text x="${w - p}" y="${Y(hi) - 6}" text-anchor="end" font-size="12" fill="var(--sub)" font-family="var(--mono)">${px(hi)}</text><text x="${w - p}" y="${Y(lo) + 16}" text-anchor="end" font-size="12" fill="var(--sub)" font-family="var(--mono)">${px(lo)}</text>
    <path d="${d}" fill="none" stroke="var(--bid)" stroke-width="2"/>${rows.map(r => `<circle cx="${X(r.ts).toFixed(1)}" cy="${Y(r.price).toFixed(1)}" r="3" fill="var(--bid)"/>`).join('')}</svg>`;
}
export function historyBlock() {
  if (!LIVE_ORACLE) return '';
  const rows = H.rows;
  const body = H.err && !rows ? `<p class="faint">${esc(H.err)}</p>` : !rows ? '<p class="faint">Reading reports from Elysium…</p>' : !rows.length ? '<p class="faint">No reports yet.</p>'
    : `${spark(rows)}<div class="scroll" style="margin-top:14px"><table><thead><tr><th>Written on-chain</th><th class="num">HYPE price</th><th>Transaction</th></tr></thead><tbody>
      ${rows.slice(-12).reverse().map(r => `<tr><td>${new Date(r.ts * 1000).toLocaleString()} <span class="faint">(${ago(r.ts * 1000)} ago)</span></td><td class="num">${px(r.price)}</td><td><a class="n" href="${ELYSIUM.explorer}/tx/${r.tx}" target="_blank" rel="noopener">${short(r.tx)}</a></td></tr>`).join('')}
      </tbody></table></div><p class="note">${rows.length} reports since deployment, read from the oracle's <span class="n">ReportPosted</span> events. The keeper posts when HYPE moves more than 0.5% or after 5 minutes; gaps mean the keeper was offline.</p>`;
  return `<div class="panel" style="margin-top:22px"><header><h3>On-chain history · HYPE</h3><a class="n faint" style="font-size:12px" href="${ELYSIUM.explorer}/address/${LIVE_ORACLE.source}" target="_blank" rel="noopener">${short(LIVE_ORACLE.source)}</a></header><div class="body" id="hist">${body}</div></div>`;
}

/* ---------- docs page ---------- */
const sec = (id, title, html) => `<section id="d-${id}" class="doc-sec"><h2>${title}</h2>${html}</section>`;
export function docsView() {
  const r = RISK;
  const toc = [['what', 'What Keel is'], ['start', 'Get started'], ['faq', 'Help and FAQ'], ['ltv', 'How the LTV is computed'], ['liq', 'Liquidations'], ['oracle', 'The depth oracle'], ['arch', 'Architecture'], ['guards', 'Safeguards'], ['risks', 'Risks'], ['contracts', 'Contracts'], ['token', '$KEEL token'], ['bounty', 'Bug bounty'], ['roadmap', 'Roadmap'], ['terms', 'Terms']];
  return `<div class="wrap docs"><div class="doc-grid">
    <nav class="doc-toc" aria-label="Contents">${toc.map(([k, t]) => `<a href="#docs-${k}">${t}</a>`).join('')}</nav>
    <article>
      <div class="kicker">Documentation · v0.1</div><h1 style="font-size:clamp(34px,4vw,54px);max-width:20ch">How Keel prices risk.</h1>
      <p class="lede" style="max-width:62ch">A lending market is only as safe as its liquidations. Keel sizes every loan limit from how much of the collateral the order book can actually absorb, and publishes that measurement on-chain.</p>
      ${sec('what', 'What Keel is', `<p>Keel is a depth-aware credit protocol for Elysium, Kinetiq's Layer 2 for Hyperliquid. It has three parts:</p>
        <ul><li><b>A depth oracle</b>, live on Elysium, that stores HYPE's price together with the bid depth of Hyperliquid's order book at six distances from mid.</li>
        <li><b>A risk engine</b> that turns those numbers into a loan-to-value (LTV), a liquidation threshold, deposit and borrow caps, and a maximum liquidation size.</li>
        <li><b>Isolated lending markets</b> (one collateral against USDC each) that enforce those limits. One HYPE market is <b>open to everyone</b>. How much collateral it accepts is set live by order-book depth.</li></ul>`)}
      ${sec('start', 'Get started', `<figure class="howvid" style="margin:0 0 22px"><video controls playsinline preload="none" poster="media/how-to-borrow.jpg" src="media/how-to-borrow.mp4" aria-label="How to borrow on Keel: three moves, twelve seconds, no sound"></video><figcaption>The three moves, in twelve seconds.</figcaption></figure><p>Keel runs on Elysium (chain 99901). You need a wallet such as Rabby with the Elysium network, and a little HYPE on Elysium for gas.</p>
        <ol class="steps">
          <li><b>Bring funds to Elysium.</b> Use the <a href="https://elysium.kinetiq.xyz/bridge" target="_blank" rel="noopener">official Elysium bridge</a> to move HYPE or USDC from HyperEVM. Keep about 0.01 HYPE unwrapped for gas.</li>
          <li><b>To borrow: wrap HYPE into WHYPE.</b> Open <a href="#m-HYPE">Markets → HYPE</a>, tab Borrow, and use <i>Wrap</i>. WHYPE is HYPE in token form, 1:1, and can be unwrapped any time from the Position tab.</li>
          <li><b>Deposit WHYPE, then borrow USDC.</b> The desk shows how much you can borrow, your health and your liquidation price. Repay and withdraw whenever you want.</li>
          <li><b>To lend: supply USDC.</b> Tab Lend USDC, then Supply. Borrowers pay interest on it; withdraw any time it isn't lent out.</li>
        </ol>
        <p class="note">Start with a small amount. Every action is a transaction you sign in your own wallet. USDC on Elysium is <span class="n">0xb47c…0b65</span>; WHYPE is <span class="n">0xba87…5e81</span>.</p>`)}
      ${sec('faq', 'Help and FAQ', `<p>Answers to the questions people ask most. Still stuck? Ask on X: <a href="${LINKS.x}" target="_blank" rel="noopener">@KEELOnElysium</a>.</p><details class="faq"><summary>Which wallet and network do I need?</summary><p>A wallet such as Rabby with the <b>Elysium</b> network (chain 99901). Connect it with <i>Connect wallet</i> at the top of the site. If the network is missing, the site asks your wallet to add it.</p></details><details class="faq"><summary>How do I get HYPE onto Elysium?</summary><p>Use the official bridge at <a href="https://elysium.kinetiq.xyz/bridge" target="_blank" rel="noopener">elysium.kinetiq.xyz/bridge</a> to move HYPE from HyperEVM. Type the address yourself and never use a bridge link someone sends you in a message. HYPE sent from an exchange or another app to the wrong network does not arrive on Elysium.</p></details><details class="faq"><summary>What is WHYPE and why do I need it?</summary><p>WHYPE is HYPE in token form, always 1:1. The lending market takes tokens as collateral, so you wrap HYPE first: <a href="#m-HYPE">Markets → HYPE</a>, tab Borrow, <i>Wrap</i>. You can unwrap it back to HYPE any time from the Position tab. The site keeps 0.01 HYPE unwrapped so you can still pay gas.</p></details><details class="faq"><summary>How much can I borrow?</summary><p>Up to 80% of your collateral's value at most, and less if your position is large compared with the order-book depth. The Borrow tab shows your exact limit before you sign. Start well below the limit: borrowing the maximum leaves no room for the price to move.</p></details><details class="faq"><summary>What is health, and when am I liquidated?</summary><p>Health compares your collateral (valued at the liquidation threshold) with your debt. Above <b>1.00</b> your position is safe. If HYPE falls or interest builds up and health drops below 1.00, anyone can liquidate it: they repay part of your debt and take that value of WHYPE plus a 5% bonus. Each liquidation takes only one chunk the market can absorb, so a position is unwound step by step, not all at once. The Position tab shows your health and liquidation price.</p></details><details class="faq"><summary>How do I stay safe?</summary><p>Borrow less than the maximum, watch the liquidation price on the Position tab, and repay part of the loan or add WHYPE if HYPE falls towards it. A health of 1.3 or more gives you a buffer.</p></details><details class="faq"><summary>How do I repay and get my HYPE back?</summary><p>Position tab: <i>Repay</i> the USDC you owe (keep a little extra for interest), then <i>Withdraw</i> your WHYPE, then <i>Unwrap</i> it to HYPE. Repaying always works, at any time.</p></details><details class="faq"><summary>What does borrowing cost?</summary><p>Interest depends on how much of the market is lent out: 2% a year when almost nothing is borrowed, about 10% when 80% is borrowed, and much higher above that so lenders can always withdraw. The current rate is on the Lend USDC tab and on <a href="#stats">Stats</a>. Gas on Elysium costs a few cents per transaction.</p></details><details class="faq"><summary>How do I lend USDC?</summary><p>Markets → HYPE, tab Lend USDC, then <i>Supply</i>. Borrowers pay you interest. You can withdraw whatever is not lent out at that moment.</p></details><details class="faq"><summary>Why did my transaction fail?</summary><p>The site shows the reason in plain words. The usual ones: the amount is above your borrow limit, the market is full, there is not enough USDC left to borrow, you have no HYPE left for gas, or the oracle has no fresh report. In that last case new loans and deposits wait until the keeper posts again; repaying and withdrawing USDC still work.</p></details><details class="faq"><summary>What protects my funds?</summary><p>The contracts are open source and every rule is enforced on-chain: caps at deposit and borrow, one-chunk liquidations, a liquidation threshold that never drops below 50%, a 15-minute freshness limit and a 20% jump breaker on the oracle. 64 Foundry tests and an invariant suite run against them, and the security review is published in the repository. The <a href="#docs-risks">Risks</a> section lists what can still go wrong.</p></details><details class="faq"><summary>Which is the official $KEEL token?</summary><p>${KEEL.address ? `Only this contract on Elysium: <code>${KEEL.address}</code>. Always check the contract before buying.` : 'The contract address is published in the <a href="#docs-token">$KEEL section</a> and on X the moment it is live. Until it appears there, no token is official.'}</p></details><details class="faq"><summary>Someone messaged me offering help. Is that Keel?</summary><p>No. Keel never messages you first and never asks for your seed phrase, private key or to sign something to "fix" your wallet. Ignore and block such messages.</p></details>`)}
      ${sec('ltv', 'How the LTV is computed', `<p>Most lending markets give every position on an asset the same LTV. Keel's LTV depends on the <b>size</b> of the position, because a large position takes longer to sell without crashing the price.</p>
        <pre>chunk C       = κ · bid depth within (bonus / 2) of mid
n             = ceil(position / C)
unwind        = horizon + 60 · (n − 1) / refills  minutes
impact        = s(min(position, C)) + (n − 1) · ρ · s(C)
LT            = 1 − bonus − impact
buffer        = max(z · σ1m · √unwind, worst 7-day fall over an unwind-long window)
LTV           = min(max LTV, LT − buffer)
collateralCap = C · refills per hour · unwind hours</pre>
        <p>Current parameters: bonus ${r.bonusBps / 100}%, horizon ${r.horizonMin} min, z = ${r.z} (one-sided 99%), κ = ${r.kappa * 100}%, ${r.refillsPerHour} refills/hour, ${r.unwindHours} unwind hours, ρ = ${r.permanent}, max LTV ${r.maxLtv * 100}%.</p>
        <p><b>What this means in practice:</b> when the book thins, chunks shrink, unwinds lengthen and the LTV falls by itself, without a governance vote. Bigger positions receive lower LTVs than small ones. Deposit caps shrink with depth too. You can move every input in the stress lab on each market page.</p>`)}
      ${sec('liq', 'Liquidations', `<p>A position becomes liquidatable when its debt exceeds its collateral value × LT. A single liquidation call may repay at most <b>one chunk</b> (C), so each sale fits what the book can absorb. The liquidator receives the repaid amount plus the bonus (${r.bonusBps / 100}%) in collateral. Larger positions are unwound over several calls, which is exactly the unwind time the buffer above pays for.</p>`)}
      ${sec('oracle', 'The depth oracle', `<p>Each report contains: the HYPE reference price (8 decimals), σ of 1-minute returns, the worst observed fall per hour over the last 7 days, and resting bid notional within 10, 25, 50, 100, 200 and 500 bps of mid. For HYPE, bid depth also includes the deepest WHYPE/USDC pool on Elysium (in-range estimate).</p>
        <ul><li>Reports are signed (EIP-712) by an allow-listed keeper and checked on-chain: unknown signers, stale timestamps and price jumps above 20% in one step are rejected.</li>
        <li>A report is valid for 15 minutes; reads revert after that, so consumers can never use stale data silently.</li>
        <li>The keeper posts when the price moves more than 0.5% from the last report, and at least every 5 minutes while it is running.</li>
        <li>Reading costs one <span class="n">view</span> call: <span class="n">latest(keccak256("HYPE"))</span>.</li></ul>
        <p>When Elysium's HyperCore read precompile is public, a second adapter reads depth directly from HyperCore and the keeper is no longer needed. The risk engine does not change.</p>`)}
      ${sec('arch', 'Architecture', `<div class="diagram">
        <div><b>1 · Data</b>Hyperliquid order book (public API) and Elysium Uniswap v3 pools; later the HyperCore read precompile.</div>
        <div><b>2 · Oracle</b><span class="n">IDepthSource</span>: KeeperDepthSource (live) → PrecompileDepthSource (later), same report format.</div>
        <div><b>3 · Risk engine</b><span class="n">KeelRiskEngine</span>: LTV, LT, caps and chunk size from the report and governance parameters.</div>
        <div><b>4 · Markets</b><span class="n">KeelMarket</span>: isolated collateral/USDC, caps at deposit and borrow, one-chunk liquidations.</div></div>
        <p class="note">The website is static and reads everything live in your browser: Hyperliquid's public API and Elysium's public RPC. It has no backend and collects no data.</p>`)}
      ${sec('guards', 'Safeguards', `<p>Four protections Keel adds on top of the upstream contracts. Each one is in <code>contracts/src</code> and covered by tests in <code>contracts/test/KeelK1.t.sol</code>.</p><div class="scroll"><table><tbody>
        <tr><td><b>48-hour timelock</b></td><td class="sub">The risk engine, the oracle and each market are governed by <span class="n">KeelTimelock</span>. A change to a parameter, a cap, a keeper or an owner is queued on-chain and can run only 48 hours later, so anyone can see it coming and leave first.</td></tr>
        <tr><td><b>Guardian that can only tighten</b></td><td class="sub">A separate fast key can stop new supply, deposits and borrows, remove a keeper or cancel a queued change. It cannot move funds, raise a cap, add a keeper or reopen a market. Repay, withdraw and liquidate are never paused.</td></tr>
        <tr><td><b>Keeper quorum</b></td><td class="sub">The oracle can require several distinct keepers to sign the same depth report (<span class="n">postQuorum</span>). With a quorum of two or more, one compromised keeper key cannot move the price or the depth.</td></tr>
        <tr><td><b>Lender reserve</b></td><td class="sub">A share of the interest borrowers pay (10% at launch, 25% at most) is held by the market as a reserve nobody can withdraw. When a debt is written off, the reserve takes the loss before any lender does.</td></tr></tbody></table></div>`)}
      ${sec('risks', 'Risks', `<div class="risk-box"><ul>
        <li><b>Review scope.</b> The contracts are covered by tests, an invariant suite, static analysis and a line-by-line review published in the repository. An outside audit firm has not reviewed them, so caps start low and bug reports are rewarded.</li>
        <li><b>Keeper trust and liveness.</b> At launch one keeper, running on a server, signs reports; the oracle supports a quorum of several keepers (see Safeguards). If it is offline, the oracle goes stale after 15 minutes and dependent contracts stop. If its key were compromised it could post wrong (but rate-limited) prices.</li>
        <li><b>Depth can vanish.</b> Order books can thin out faster than reports update. The buffer and the 7-day tail measure reduce, but do not remove, this risk.</li>
        <li><b>Model risk.</b> Refill rate, κ and ρ are assumptions calibrated from observed data, not guarantees.</li>
        <li><b>No atomicity with HyperCore.</b> Elysium and HyperCore are separate systems; nothing here executes on both in one transaction.</li>
        <li><b>Early-stage chain.</b> Elysium launched in November 2026; its infrastructure and tooling are young.</li></ul>
        <p>Size your position to these risks and keep your health well above 1.00.</p></div>`)}
      ${sec('contracts', 'Contracts', contractsTable())}
      ${sec('token', '$KEEL token', tokenHtml())}
      ${sec('bounty', 'Bug bounty', `<p>Found a bug? Report it privately through <a href="${LINKS.github}/security/advisories/new" target="_blank" rel="noopener">GitHub's vulnerability reporting</a>. You can stay anonymous. A working proof of concept as a Foundry test is required for a paid rating.</p>
        <div class="scroll"><table><thead><tr><th>Severity</th><th>Example</th><th class="num">Reward</th></tr></thead><tbody>
          <tr><td><b>Critical</b></td><td class="sub">Theft or permanent freezing of funds; liquidating a healthy position</td><td class="num">paid in USDC</td></tr>
          <tr><td><b>Medium</b></td><td class="sub">Temporary freezing of funds; value shifted between users; a bypassable check</td><td class="num">paid in USDC</td></tr>
          <tr><td><b>Low</b></td><td class="sub">Incorrect behaviour with no funds at risk</td><td class="num">credit</td></tr></tbody></table></div>
        <p class="note">In scope: the market, the risk engine and the oracle. Known issues from the security review, admin-key attacks and the website are out of scope. Full rules: <a href="${LINKS.github}/blob/main/SECURITY.md" target="_blank" rel="noopener">SECURITY.md</a>.</p>`)}
      ${sec('roadmap', 'Roadmap', `<ol class="roadmap">
        <li class="done"><b>Live risk analytics</b> — depth, LTV, caps and stress lab from the Hyperliquid book, on every market page.</li>
        <li class="done"><b>Contracts written and tested</b> — oracle, risk engine and market; 89 Foundry tests and an invariant suite.</li>
        <li class="done"><b>Open source</b> — contracts, keeper and this site on GitHub.</li>
        <li class="done"><b>Safeguards</b> — 48-hour timelock, tighten-only guardian, keeper quorum and a lender reserve that takes losses first.</li>
        <li class="now"><b>Mainnet on Elysium</b> — depth oracle, risk engine and the HYPE market, source-verified, with the keeper running around the clock.</li>
        <li><b>Raise caps step by step</b> — higher limits as the market runs clean.</li>
        <li><b>More collateral</b> — BTC, ETH and SOL markets as their bridged tokens land on Elysium.</li>
        <li><b>HyperCore precompile</b> — switch the oracle to direct reads and retire the keeper.</li></ol>`)}
      ${sec('terms', 'Terms', `<p class="sub">This website is an interface to open-source smart contracts and public market data, provided as is. Every action is a transaction you sign in your own wallet, and you are responsible for following the law where you live.</p>`)}
    </article></div></div>`;
}

/* ---------- $KEEL ---------- */
function tokenHtml() {
  const tok = KEEL.address ? `${ELYSIUM.explorer}/token/${KEEL.address}` : null;
  return `<p>$KEEL is the token of Keel, on Elysium (chain ${ELYSIUM.chainId}). There is one official contract:</p>
  <div class="keel-ca"><code>${KEEL.address || 'Contract address appears here at launch'}</code>${KEEL.address ? '<button class="btn" data-copy="keel">Copy</button>' : ''}</div>
  <div class="scroll"><table><tbody>
   <tr><td>Ticker</td><td>$KEEL</td></tr>
   <tr><td>Chain</td><td>Elysium · ${ELYSIUM.chainId}</td></tr>
   <tr><td>Bonded keepers</td><td>Report signers stake $KEEL; a report a later precompile reading proves wrong is slashed.</td></tr>
   <tr><td>Risk governance</td><td>Holders set κ, bonus, refill rate and max LTV inside hard-coded ranges. The formulas are not votable.</td></tr>
   <tr><td>Backstop</td><td>Staking into a first-loss module that covers bad debt, paid from reserve-factor revenue.</td></tr>
   ${tok ? `<tr><td>Contract</td><td><a href="${tok}" target="_blank" rel="noopener">explorer</a></td></tr>` : ''}
  </tbody></table></div>
  ${KEEL.trade || KEEL.chart ? `<p>${KEEL.trade ? `<a class="btn solid" href="${KEEL.trade}" target="_blank" rel="noopener">Trade $KEEL</a> ` : ''}${KEEL.chart ? `<a class="btn" href="${KEEL.chart}" target="_blank" rel="noopener">Chart on DEX Screener</a>` : ''}</p>` : ''}
  <p class="note">The lending market works with or without the token: borrowing and lending never require holding $KEEL.</p>`;
}

/* ---------- footer ---------- */
export function footerHtml() {
  const a = (href, t) => `<a href="${href}"${href.startsWith('http') ? ' target="_blank" rel="noopener"' : ''}>${t}</a>`;
  return `<div class="foot-links">${a('#docs-start', 'How it works')}${a('#docs-faq', 'Help')}${a('#docs-risks', 'Risks')}${a('#oracle', 'Oracle')}${a('#protocol', 'Protocol')}${a('#docs', 'Docs')}${a('#docs-roadmap', 'Roadmap')}${a('#docs-contracts', 'Contracts')}${a('#docs-token', '$KEEL')}${LIVE_ORACLE ? a(`${ELYSIUM.explorer}/address/${LIVE_ORACLE.source}`, 'Oracle on explorer') : ''}${LINKS.github ? a(LINKS.github, 'GitHub') : ''}${a(LINKS.x, 'X')}${a('#docs-terms', 'Terms')}</div>
    <span>Every figure on this site is read live from Hyperliquid's public API and Elysium (chain ${ELYSIUM.chainId}).</span>
    <span class="foot-mark">Keel · collateral is worth what the book can absorb.</span>`;
}
