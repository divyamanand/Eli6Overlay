'use strict';

const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash, randomBytes, timingSafeEqual } = require('node:crypto');
const { PairingService } = require('./pairing');

const LOOPBACK = '127.0.0.1';
const WEB = path.join(__dirname, 'web');
const BODY_LIMIT = 4096;
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'";
const digest = value => createHash('sha256').update(value).digest();

function authToken(req) {
  const header = req.headers.authorization;
  if (typeof header !== 'string' || !/^Bearer [A-Za-z0-9_-]{43}$/.test(header)) return null;
  return header.slice(7);
}

function send(res, code, data, type = 'application/json; charset=utf-8') {
  res.writeHead(code, {
    'Content-Type': type, 'Cache-Control': 'no-store', 'Content-Security-Policy': CSP,
    'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer', 'Permissions-Policy': 'microphone=(), camera=(), display-capture=()',
    'Cross-Origin-Resource-Policy': 'same-origin',
  });
  res.end(type.startsWith('application/json') ? JSON.stringify(data) : data);
}

async function readBody(req) {
  if (!/^application\/json(?:\s*;.*)?$/i.test(req.headers['content-type'] || '')) throw new Error('Expected a JSON body');
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > BODY_LIMIT) throw new Error('Request body too large');
    chunks.push(chunk);
  }
  const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Expected a JSON object');
  return data;
}

const HOST_ROUTES = Object.freeze({
  '/api/host/status': (svc) => svc.hostStatus(),
  '/api/host/presence': (svc, b) => svc.hostPresence(b.visible === true),
  '/api/host/invite': svc => svc.issueInvite(),
  '/api/host/approve-pair': (svc, b) => svc.approvePair(b.id),
  '/api/host/deny-pair': (svc, b) => svc.denyPair(b.id),
  '/api/host/revoke': svc => svc.revoke(),
  '/api/host/approve-scope': (svc, b) => svc.approveScope(b.id),
  '/api/host/deny-scope': (svc, b) => svc.denyScope(b.id),
  '/api/host/stop-scope': (svc, b) => svc.stopScope(b.id),
});
const CONTROLLER_ROUTES = Object.freeze({
  '/api/controller/status': (svc, b, token) => svc.controllerStatus(token),
  '/api/controller/request': (svc, b, token) => svc.requestScope(token, b.source, b.mode),
  '/api/controller/cancel': (svc, b, token) => svc.cancelScope(token, b.id),
  '/api/controller/leave': (svc, b, token) => svc.leave(token),
});

async function startCompanion({ hostPort = 0, controllerPort = 0, service = new PairingService() } = {}) {
  const hostKey = randomBytes(32).toString('base64url');
  const hostDigest = digest(hostKey);
  const assets = {};
  for (const [name, type] of [['host.html','text/html'],['controller.html','text/html'],
    ['app.js','application/javascript'],['app.css','text/css']]) {
    assets[name] = { body: await fs.readFile(path.join(WEB,name)), type: type + '; charset=utf-8' };
  }

  function makeServer(role) {
    const server = http.createServer({ requestTimeout: 10_000, headersTimeout: 5_000, maxHeaderSize: 8192 }, async (req, res) => {
      const authority = LOOPBACK + ':' + server.address().port;
      // Reject DNS rebinding and unexpected origins. No wildcard binding, no CORS.
      if (req.headers.host !== authority) return send(res, 400, { error: 'Invalid host' });
      const url = req.url;
      if (req.method === 'GET' && ['/', '/app.js', '/app.css'].includes(url)) {
        const asset = assets[url === '/' ? role + '.html' : url.slice(1)];
        return send(res, 200, asset.body, asset.type);
      }
      if (req.method !== 'POST') return send(res, 405, { error: 'Method not allowed' });
      if (req.headers.origin !== 'http://' + authority) return send(res, 403, { error: 'Invalid origin' });

      const routes = role === 'host' ? HOST_ROUTES : CONTROLLER_ROUTES;
      const claim = role === 'controller' && url === '/api/controller/claim';
      if (!claim && !Object.hasOwn(routes, url)) return send(res, 404, { error: 'Unknown route' });

      const token = authToken(req);
      if (role === 'host' && (!token || !timingSafeEqual(digest(token),hostDigest))) {
        return send(res, 401, { error: 'Host authorization required' });
      }
      if (role === 'controller' && !claim && !token) return send(res, 401, { error: 'Controller authorization required' });

      try {
        const body = await readBody(req);
        const data = claim ? service.claimInvite(body.code,body.deviceName) : routes[url](service,body,token);
        send(res, 200, { ok:true, data });
      } catch (error) {
        // Do not echo request bodies, access tokens, or stack traces.
        const message = error instanceof SyntaxError ? 'Invalid JSON' : error.message;
        if (!res.destroyed) send(res, 400, { error: message });
      }
    });
    server.maxConnections = 32;
    return server;
  }

  const host = makeServer('host'), controller = makeServer('controller');
  const listen = (server, port) => new Promise((resolve,reject) => {
    server.once('error',reject);
    server.listen(port,LOOPBACK,() => { server.removeListener('error',reject); resolve(); });
  });
  const closeServer = server => new Promise(resolve => {
    if (!server.listening) return resolve();
    server.close(resolve);
    server.closeAllConnections?.();
  });

  try { await listen(host,hostPort); await listen(controller,controllerPort); }
  catch (err) { await Promise.all([closeServer(host),closeServer(controller)]); throw err; }
  const timer = setInterval(() => service.expire(), 1000);
  timer.unref();
  let closed = false;
  return { hostUrl: 'http://' + LOOPBACK + ':' + host.address().port,
    controllerUrl: 'http://' + LOOPBACK + ':' + controller.address().port, hostKey,
    async close() {
      if (closed) return;
      closed = true;
      clearInterval(timer); service.hostPresence(false);
      await Promise.all([closeServer(host),closeServer(controller)]);
    } };
}

module.exports = { startCompanion };
