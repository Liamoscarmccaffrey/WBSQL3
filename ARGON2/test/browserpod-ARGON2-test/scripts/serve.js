// Static server with COOP/COEP headers so browserpod's SharedArrayBuffer
// usage works. Same shape as the WBSQL3 test's serve.js.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const PORT = Number(process.env.PORT || 8128);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js':   'text/javascript; charset=utf-8',
  '.mjs':  'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.css':  'text/css; charset=utf-8',
  '.map':  'application/json; charset=utf-8',
};

const server = http.createServer((req, res) => {
  const u = new URL(req.url, `http://${req.headers.host}`);
  let p = decodeURIComponent(u.pathname);
  if (p === '/') p = '/index.html';

  const candidates = [
    path.join(root, 'public', p),
    path.join(root, p.replace(/^\//, '')),  // for /node_modules/...
  ];
  const file = candidates.find((c) => {
    try { return fs.statSync(c).isFile(); } catch { return false; }
  });
  if (!file) { res.writeHead(404); res.end('not found'); return; }

  res.setHeader('Content-Type', MIME[path.extname(file).toLowerCase()] || 'application/octet-stream');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  fs.createReadStream(file).pipe(res);
});

server.listen(PORT, () => console.log(`Serving on http://localhost:${PORT}/`));
