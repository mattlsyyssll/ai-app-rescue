'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const { createApp } = require('./app');
const { createStore } = require('./store');

const PUBLIC_DIR = path.join(__dirname, 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };
const MAX_BODY_BYTES = 64 * 1024;

// Demo invoices are dated relative to today, so the demo never looks stale:
// one overdue, one paid, one due in a week.
function demoInvoices(now = new Date()) {
  const base = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const inDays = (days) => new Date(base + days * 86400000).toISOString().slice(0, 10);
  return [
    { number: 'INV-1001', customer: 'Harbor Light Dental', email: 'accounts@harborlight.example.com', amount: 1200, dueDate: inDays(-30), paid: false },
    { number: 'INV-1002', customer: 'Northgate Supply', email: 'ap@northgate.example.com', amount: 480.5, dueDate: inDays(-10), paid: true },
    { number: 'INV-1003', customer: 'Bluebird Bakery', email: 'hello@bluebird.example.com', amount: 310, dueDate: inDays(7), paid: false },
  ];
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    request.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        if (size - chunk.length <= MAX_BODY_BYTES) {
          const error = new Error('body too large');
          error.code = 'TOO_LARGE';
          reject(error);
        }
        return; // keep reading and drop the rest, so the 413 answer can be sent
      }
      chunks.push(chunk);
    });
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    request.on('error', reject);
  });
}

function sendJson(response, status, body) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(body));
}

function serveStatic(urlPath, response) {
  const name = urlPath === '/' ? 'index.html' : urlPath.slice(1);
  const file = path.join(PUBLIC_DIR, name);
  if (!file.startsWith(PUBLIC_DIR + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    response.end('Not found');
    return;
  }
  response.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
  const stream = fs.createReadStream(file);
  stream.on('error', () => response.destroy());
  stream.pipe(response);
}

function createServer({ app }) {
  return http.createServer(async (request, response) => {
    try {
      let urlPath;
      try {
        urlPath = new URL(request.url, 'http://localhost').pathname;
      } catch (error) {
        return sendJson(response, 400, { error: 'Bad request address' });
      }
      if (!urlPath.startsWith('/api/')) return serveStatic(urlPath, response);
      let body;
      try {
        const raw = request.method === 'POST' ? await readBody(request) : '';
        if (request.method === 'POST' && !/^application\/json(\s*;|$)/i.test(request.headers['content-type'] || '')) {
          return sendJson(response, 415, { error: 'Send the request as application/json' });
        }
        body = raw ? JSON.parse(raw) : undefined;
      } catch (error) {
        if (error.code === 'TOO_LARGE') return sendJson(response, 413, { error: 'Request body is too large (limit 64 KB)' });
        return sendJson(response, 400, { error: 'Request body must be valid JSON' });
      }
      const result = await app.handle({ method: request.method, path: urlPath, body });
      sendJson(response, result.status, result.body);
    } catch (error) {
      console.error('request failed:', error.message);
      if (!response.headersSent) sendJson(response, 500, { error: 'Something went wrong on the server' });
      else response.destroy();
    }
  });
}

// Settings come from the command line (works on every system) or from the
// environment. The command line wins. Example: npm start -- --port 3001 --empty
function parseOptions(argv, env) {
  let port = env.PORT === undefined || env.PORT === '' ? '3000' : env.PORT;
  let portLabel = 'PORT';
  let empty = env.SEED_DEMO_DATA === '0';
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--empty') empty = true;
    else if (arg === '--port' || arg.startsWith('--port=')) {
      port = arg === '--port' ? argv[(i += 1)] : arg.slice('--port='.length);
      portLabel = '--port';
    } else throw new Error(`Unknown option "${arg}". Use --port <number> or --empty.`);
  }
  const number = typeof port === 'string' && /^\d+$/.test(port.trim()) ? Number(port) : NaN;
  if (!Number.isInteger(number) || number > 65535) {
    throw new Error(`${portLabel} must be a whole number from 0 to 65535, got "${port === undefined ? '' : port}".`);
  }
  return { port: number, empty };
}

function start(argv = process.argv.slice(2), env = process.env) {
  let options;
  try {
    options = parseOptions(argv, env);
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
  const { port } = options;
  const store = createStore(options.empty ? [] : demoInvoices());
  const app = createApp({ store, env, fetchImpl: fetch });
  const server = createServer({ app });
  server.on('error', (error) => {
    const script = path.basename(__dirname) === 'before' ? 'npm run start:before' : 'npm start';
    const next = port > 0 && port < 65535 ? port + 1 : 3001;
    if (error.code === 'EADDRINUSE') console.error(`Port ${port} is already in use. Stop the other program or pick another port, for example: ${script} -- --port ${next}`);
    else if (error.code === 'EACCES') console.error(`Not allowed to use port ${port}. Pick a port above 1024, for example: ${script} -- --port ${next > 1024 ? next : 3001}`);
    else console.error('Server error:', error.message);
    process.exit(1);
  });
  server.listen(port, '127.0.0.1', () => {
    const demo = app.demoMode ? ' (demo mode: no EMAIL_API_KEY is set, so "Send reminder" sends nothing)' : '';
    console.log(`Invoice tracker on http://localhost:${server.address().port}${demo}`);
  });
  return server;
}

if (require.main === module) start();

module.exports = { createServer, start, parseOptions, demoInvoices };
