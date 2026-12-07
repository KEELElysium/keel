// Keel, one service: the static site, the depth clock (liquidity history) and, when KEEPER_KEY and ORACLE are set,
// the oracle keeper. Node 20+, no dependencies.
//
//   PORT          site port (default 8374)
//   ORACLE        KeeperDepthSource address on Elysium        (from mainnet/deploy-oracle.sh)
//   ENGINE        KeelRiskEngine address                      (from mainnet/deploy-market.sh)
//   MARKET        KeelMarket address for HYPE                 (from mainnet/deploy-market.sh)
//   TOKEN         $KEEL contract address, TOKEN_TRADE / TOKEN_CHART optional links
//   KEEPER_KEY    keeper private key (gas only). With ORACLE set, the keeper runs inside this service.
//   DATA_DIR      where the depth clock keeps its samples (default ./data; mount a volume here)
//   DEV=1         serve dev.html (ES modules) instead of the built index.html
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path';
import { spawn } from 'node:child_process'; import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url)), env = process.env;
const PORT = +env.PORT || 8374, CLOCK_PORT = +env.CLOCK_PORT || PORT + 1;
const addr = v => (/^0x[0-9a-fA-F]{40}$/.test((v || '').trim()) ? v.trim() : null);
const link = v => (/^https:\/\/[^\s'"<>]+$/.test((v || '').trim()) ? v.trim() : null);
const ORACLE = addr(env.ORACLE), ENGINE = addr(env.ENGINE), MARKET = addr(env.MARKET), TOKEN = addr(env.TOKEN);
const RPC = env.RPC || 'https://rpc.elysium.kinetiq.xyz';
const MARKET_ID = '0xa8631acbe37917ccaaf28385e6997f2db9e3876151964f689ee4762ac40f71b8';   // keccak256("HYPE")
const log = (...a) => console.log(new Date().toISOString(), ...a);

const T = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.mp4': 'video/mp4', '.ico': 'image/x-icon', '.webp': 'image/webp' };
const PUBLIC = /^\/(css|js|media|brand)\/[\w./-]+$/;
const js = (res, body) => { res.writeHead(200, { 'content-type': 'text/javascript', 'cache-control': 'no-store' }); res.end(body); };

// generated scripts: public addresses only
const deployJs = () => `window.KEEL_DEPLOY = ${JSON.stringify({ engine: ENGINE, oracle: ORACLE, market: MARKET, token: TOKEN, trade: link(env.TOKEN_TRADE), chart: link(env.TOKEN_CHART), clock: '/' })};`;
const oracleJs = () => {
  const f = path.join(root, 'oracle.mainnet.js');
  if (fs.existsSync(f)) return fs.readFileSync(f, 'utf8');
  return ORACLE ? `window.KEEL_ORACLE = ${JSON.stringify({ chainId: 99901, rpc: RPC, source: ORACLE, marketId: MARKET_ID })};` : '';
};

function proxyClock(req, res) {
  const p = http.request({ host: '127.0.0.1', port: CLOCK_PORT, path: req.url, method: 'GET' }, r => { res.writeHead(r.statusCode, r.headers); r.pipe(res); });
  p.on('error', () => { res.writeHead(503, { 'content-type': 'application/json' }); res.end('{"error":"depth clock starting"}'); });
  p.end();
}

http.createServer((req, res) => {
  let p; try { p = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { res.writeHead(400); return res.end(); }
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
  if (p === '/health') { res.writeHead(200, { 'content-type': 'text/plain' }); return res.end('ok'); }
  if (p === '/deploy.js') return js(res, deployJs());
  if (p === '/oracle.mainnet.js') return js(res, oracleJs());
  if (p === '/keeper.local.js') return js(res, '');                      // never served
  if (p === '/rehearsal.js') return js(res, env.DEV && fs.existsSync(path.join(root, 'rehearsal.js')) ? fs.readFileSync(path.join(root, 'rehearsal.js'), 'utf8') : '');
  if (/^\/(clock|latest|radar)\.json/.test(p)) return proxyClock(req, res);
  if (p === '/' || p === '/index.html') p = env.DEV ? '/dev.html' : '/index.html';
  else if (!PUBLIC.test(p) || p.includes('..')) { res.writeHead(404); return res.end('Not found'); }
  const f = path.join(root, p);
  fs.stat(f, (e, st) => {
    if (e || !st.isFile()) { res.writeHead(404); return res.end('Not found'); }
    const head = { 'content-type': T[path.extname(f)] || 'application/octet-stream', 'cache-control': env.DEV || p.endsWith('.html') ? 'no-store' : 'public, max-age=3600', 'accept-ranges': 'bytes' };
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
    if (range && st.size) {
      const a = range[1] ? +range[1] : 0, b = range[2] ? Math.min(+range[2], st.size - 1) : st.size - 1;
      if (a > b) { res.writeHead(416, { 'content-range': `bytes */${st.size}` }); return res.end(); }
      res.writeHead(206, { ...head, 'content-range': `bytes ${a}-${b}/${st.size}`, 'content-length': b - a + 1 });
      return req.method === 'HEAD' ? res.end() : fs.createReadStream(f, { start: a, end: b }).pipe(res);
    }
    res.writeHead(200, { ...head, 'content-length': st.size });
    req.method === 'HEAD' ? res.end() : fs.createReadStream(f).pipe(res);
  });
}).listen(PORT, () => log(`keel site on :${PORT}${env.DEV ? ' (dev)' : ''} · oracle ${ORACLE || 'unset'} · engine ${ENGINE || 'unset'} · market ${MARKET || 'unset'}`));

// child services, restarted with a backoff if they stop
function run(name, file, extra) {
  let wait = 2000;
  const start = () => {
    const t0 = Date.now();
    const c = spawn(process.execPath, [path.join(root, file)], { env: { ...env, ...extra }, stdio: 'inherit' });
    c.on('exit', code => { wait = Date.now() - t0 > 60000 ? 2000 : Math.min(wait * 2, 120000); log(`${name} stopped (${code}), restarting in ${wait / 1000}s`); setTimeout(start, wait); });
  };
  start();
}
if (env.CLOCK !== '0') run('depth clock', 'depthclock/server.mjs', { PORT: String(CLOCK_PORT), DATA_DIR: env.DATA_DIR || path.join(root, 'data') });
if (ORACLE && /^0x[0-9a-fA-F]{64}$/.test((env.KEEPER_KEY || '').trim())) run('keeper', 'keeper/run.mjs', { ORACLE, RPC });
else log('keeper idle: set ORACLE and KEEPER_KEY to run it here');
