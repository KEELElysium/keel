// Build a single self-contained index.html from dev.html + css/ + js/ modules (runs from any static host).
// Usage: node tools/build.mjs
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const order = ['config', 'fmt', 'hl', 'depth', 'oracle', 'risk', 'amm', 'store', 'charts', 'chain', 'evm', 'keeper', 'credit', 'rpcfast', 'docs', 'stats', 'cine', 'liquidity', 'app'];
const imp = /import\s*\{([^}]*)\}\s*from\s*'\.\/(\w+)\.js';/gs;
const expDecl = /^export\s+(?:async\s+)?(function|const|let|class)\s+([A-Za-z_$][\w$]*)/gm;
const expList = /^export\s*\{([^}]*)\};?\s*$/gm;
const parts = [];
for (const name of order) {
  let src = fs.readFileSync(path.join(root, 'js', name + '.js'), 'utf8').replace(/\r\n/g, '\n');
  src = src.replace(imp, (_, list, mod) => {
    const binds = list.split(',').map(x => x.trim()).filter(Boolean).map(x => { const [a, b] = x.split(/\s+as\s+/); return b ? `${a.trim()}: ${b.trim()}` : a.trim(); });
    return `const { ${binds.join(', ')} } = __m.${mod};`;
  });
  const names = [...src.matchAll(expDecl)].map(m => m[2]);
  for (const m of src.matchAll(expList)) names.push(...m[1].split(',').map(x => x.trim()).filter(Boolean));
  src = src.replace(expList, '').replace(expDecl, m => m.replace('export ', ''));
  const left = src.split('\n').filter(l => l.startsWith('export ') || /^\s*import\s/.test(l));
  if (left.length) throw new Error(name + ': ' + left.join(' | '));
  parts.push(`__m.${name} = (() => {\n${src}\nreturn { ${names.join(', ')} };\n})();`);
}
const js = "'use strict';\nconst __m = {};\n" + parts.join('\n');
let html = fs.readFileSync(path.join(root, 'dev.html'), 'utf8');
html = html.replace('<link rel="stylesheet" href="css/app.css">', () => '<style>\n' + fs.readFileSync(path.join(root, 'css', 'app.css'), 'utf8') + '</style>');
html = html.replace('<script type="module" src="js/app.js"></script>', () => '<script>\n' + js + '\n</script>');
if (!html.includes('__m.app') || !html.includes('<style>')) throw new Error('build markers missing');
fs.writeFileSync(path.join(root, 'index.html'), html);
console.log('index.html', html.length, 'bytes');
