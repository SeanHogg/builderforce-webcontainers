// Full-stack fixtures: a Vite + React front end, a Node API on the `pg` driver over PGlite, a Python (Pyodide)
// ASGI service, a Laravel-shaped PHP project (`php artisan serve`) and the prebuilt Rust fixture.
import type { Tree } from './projects';

const json = (value: unknown) => JSON.stringify(value, null, 2);

export const WEB: Tree = {
  'web/package.json': json({ name: 'web', private: true, type: 'module', scripts: { dev: 'vite' }, dependencies: { react: '18.3.1', 'react-dom': '18.3.1' }, devDependencies: { vite: '5.4.11' } }),
  'web/index.html': '<!doctype html><html><body><div id="root"></div><script type="module" src="/src/main.jsx"></script></body></html>',
  'web/src/main.jsx': `import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
function App() {
  const [items, setItems] = useState(null);
  useEffect(() => { fetch('/api/items').then((r) => r.json()).then(setItems).catch((e) => setItems('ERR ' + e.message)); }, []);
  return <ul id="items">{Array.isArray(items) ? items.map((i) => <li key={i.id}>{i.name}</li>) : <li>{String(items)}</li>}</ul>;
}
createRoot(document.getElementById('root')).render(<App />);
`,
};

export const API: Tree = {
  'api/package.json': json({ name: 'api', private: true, dependencies: { pg: '8.13.1' } }),
  'api/server.js': `
const http = require('http');
const { Pool } = require('pg');
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
async function ready() {
  await pool.query('CREATE TABLE IF NOT EXISTS items (id serial PRIMARY KEY, name text NOT NULL)');
  const { rows } = await pool.query('SELECT count(*)::int AS n FROM items');
  if (rows[0].n === 0) await pool.query("INSERT INTO items (name) VALUES ('from pglite'), ('second row')");
}
const started = ready();
http.createServer(async (req, res) => {
  try {
    await started;
    if (req.url === '/health') { res.end('ok'); return; }
    if (req.url === '/api/items') {
      const { rows } = await pool.query('SELECT id, name FROM items ORDER BY id');
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(rows));
      return;
    }
    res.statusCode = 404; res.end('nope');
  } catch (error) { res.statusCode = 500; res.end(String(error)); }
}).listen(8000, () => console.log('API READY'));
`,
};

/** The application: install (one-off), db, api, web (Vite handoff), with `/api` ingress. */
export function fullStackSpec(projectId: string) {
  return {
    projectId,
    name: 'fullstack',
    services: [
      { id: 'install', type: 'application', runtime: 'node', root: '/api', command: 'npm', args: ['install'], readiness: { kind: 'exit-zero', timeoutMs: 300_000 } },
      { id: 'db', type: 'database', runtime: 'pglite', port: 5432, readiness: { kind: 'query' }, database: { engine: 'postgres', provider: 'pglite', persistent: false } },
      { id: 'api', type: 'application', runtime: 'node', root: '/api', command: 'node', args: ['server.js'], port: 8000, dependsOn: ['install', 'db'], readiness: { kind: 'http', path: '/health' } },
      { id: 'web', type: 'application', runtime: 'node', role: 'frontend', root: '/web', command: 'npm', args: ['run', 'dev'], port: 5173, dependsOn: ['api'] },
    ],
    ingress: { routes: [{ path: '/api', serviceId: 'api' }, { path: '/', serviceId: 'web' }] },
  };
}

export const PYTHON: Tree = {
  'py/main.py': `
import json
async def app(scope, receive, send):
    if scope["type"] == "lifespan":
        while True:
            message = await receive()
            if message["type"] == "lifespan.startup":
                await send({"type": "lifespan.startup.complete"})
            elif message["type"] == "lifespan.shutdown":
                await send({"type": "lifespan.shutdown.complete"})
                return
    body = json.dumps({"service": "python", "sum": sum(range(10)), "path": scope["path"]}).encode()
    await send({"type": "http.response.start", "status": 200, "headers": [(b"content-type", b"application/json")]})
    await send({"type": "http.response.body", "body": body})
`,
};

/** A Laravel-shaped project: the router Laravel ships, a front controller, an `artisan` file. */
export const LARAVEL: Tree = {
  'laravel/artisan': `#!/usr/bin/env php\n<?php\necho "artisan\\n";\n`,
  'laravel/public/index.php': `<?php\nheader('Content-Type: application/json');\necho json_encode(['framework' => 'laravel-shaped', 'path' => parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH), 'php' => PHP_MAJOR_VERSION]);\n`,
  'laravel/public/robots.txt': 'User-agent: *\n',
  'laravel/vendor/laravel/framework/src/Illuminate/Foundation/resources/server.php': `<?php
$publicPath = getcwd();
$uri = urldecode(parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH) ?? '');
if ($uri !== '/' && file_exists($publicPath.$uri)) {
    return false;
}
require_once $publicPath.'/index.php';
`,
};
