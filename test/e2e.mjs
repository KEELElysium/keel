// End-to-end checks: build, server routes, runtime deployment wiring, and the risk engine on the live Hyperliquid book.
// Usage: node test/e2e.mjs
import { spawn, execFileSync } from 'node:child_process'; import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(`${cond ? '  ok ' : 'FAIL '} ${name}${extra ? ' · ' + extra : ''}`); };
const sleep = ms => new Promise(r => setTimeout(r, ms));

// 1. build
execFileSync(process.execPath, [path.join(root, 'tools/build.mjs')]);
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
ok('build produces a single page', html.length > 200000 && html.includes('__m.app'));
ok('build has no module imports left', !/^\s*import\s/m.test(html.slice(html.indexOf('<script>\n\'use strict\''))));
ok('no upstream name in the build', !/isobath/i.test(html));
ok('no hedging copy in the build', !/simulat|not financial advice|\bdemo\b/i.test(html));

// 2. server
const PORT = 18374, A = n => '0x' + String(n).repeat(40);
const srv = spawn(process.execPath, [path.join(root, 'server.mjs')], { env: { ...process.env, PORT: String(PORT), CLOCK: '0', ORACLE: A(1), ENGINE: A(2), MARKET: A(3), TOKEN: A(4), TOKEN_CHART: 'https://dexscreener.com/elysium/x', KEEPER_KEY: '' }, stdio: 'ignore' });
const get = async p => { const r = await fetch(`http://127.0.0.1:${PORT}${p}`); return { s: r.status, t: await r.text(), h: r.headers }; };
try {
  for (let i = 0; i < 40; i++) { try { await get('/health'); break; } catch { await sleep(150); } }
  ok('GET / serves the built page', (await get('/')).t.includes('<title>Keel'));
  const d = (await get('/deploy.js')).t;
  ok('deploy.js carries the engine, market and token', d.includes(A(2)) && d.includes(A(3)) && d.includes(A(4)) && d.includes('dexscreener'));
  ok('oracle.mainnet.js carries the oracle', (await get('/oracle.mainnet.js')).t.includes(A(1)));
  ok('keeper.local.js is never served', (await get('/keeper.local.js')).t === '');
  for (const p of ['/keeper/run.mjs', '/server.mjs', '/mainnet/deploy-oracle.sh', '/contracts/src/KeelMarket.sol', '/.gitignore', '/js/../server.mjs', '/package.json'])
    ok(`blocked: ${p}`, (await get(p)).s === 404);
  ok('css and js are public', (await get('/css/app.css')).s === 200 && (await get('/js/risk.js')).s === 200);
  const v = await fetch(`http://127.0.0.1:${PORT}/media/how-to-borrow.mp4`, { headers: { range: 'bytes=0-99' } });
  ok('video supports range requests', v.status === 206 && (await v.arrayBuffer()).byteLength === 100);
} finally { srv.kill(); }

// 3. runtime config → deployments
globalThis.window = { KEEL_DEPLOY: { engine: A(2), oracle: A(1), market: A(3), token: A(4) } };
const cfg = await import('../js/config.js');
ok('config reads the runtime deployment', cfg.DEPLOYMENTS.riskEngine === A(2) && cfg.DEPLOYMENTS.markets.HYPE.market === A(3) && cfg.DEPLOYMENTS.markets.HYPE.collateral === cfg.ELYSIUM.WHYPE);

// 4. risk engine on the live book
const { book, candles } = await import('../js/hl.js'); const { mergeBooks } = await import('../js/depth.js'); const { computeRisk } = await import('../js/risk.js');
const [fine, coarse, c1, c5] = await Promise.all([book('HYPE'), book('HYPE', 3), candles('HYPE', '1m', 1440), candles('HYPE', '5m', 10080)]);
const b = mergeBooks(fine, coarse), r = computeRisk(b, c1, cfg.RISK, undefined, undefined, c5);
ok('live HYPE book loads', b.bids.length > 10 && b.asks.length > 10, `mid ${r.mid.toFixed(3)}`);
ok('bands are cumulative', r.bands.every((x, i) => !i || x.usd >= r.bands[i - 1].usd), r.bands.map(x => Math.round(x.usd / 1e3) + 'K').join(' '));
ok('chunk is kappa x half-bonus depth', Math.abs(r.chunk - cfg.RISK.kappa * r.halfDepth.usd) < 1, `$${Math.round(r.chunk)}`);
ok('LTV never exceeds the maximum', [1e3, 1e5, 1e6, 1e7, 1e8].every(s => r.at(s).ltv <= cfg.RISK.maxLtv + 1e-9));
ok('LTV falls with size', r.at(1e8).ltv <= r.at(1e6).ltv && r.at(1e6).ltv <= r.at(1e3).ltv, [1e3, 1e6, 1e8].map(s => (r.at(s).ltv * 100).toFixed(1) + '%').join(' → '));
const thin = computeRisk(b, c1, cfg.RISK, { depth: 0.1, vol: 1 }, undefined, c5);
ok('a thinner book lowers the limit', thin.at(1e7).ltv <= r.at(1e7).ltv && thin.chunk < r.chunk, `${(r.at(1e7).ltv * 100).toFixed(1)}% → ${(thin.at(1e7).ltv * 100).toFixed(1)}%`);
ok('collateral cap = chunk x refills x hours', Math.abs(r.collateralCap - r.chunk * cfg.RISK.refillsPerHour * cfg.RISK.unwindHours) < 1);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
