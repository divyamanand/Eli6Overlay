'use strict';

const http = require('node:http');
const https = require('node:https');
const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash, randomBytes, timingSafeEqual } = require('node:crypto');
const { PairingService } = require('./pairing');
const { AudioExports } = require('./audio-exports');
const { LiveAudio } = require('./live-audio');
const { TranscriptShares } = require('./transcript-shares');
const { ScreenCapture,ScreenFiles } = require('./screen-capture');

const { LOOPBACK, privateAddress, validPort, controllerTransport, endpoint } = require('./transport');
const { RequestLimiter } = require('./rate-limit');
const WEB = path.join(__dirname, 'web');
const BODY_LIMIT = 4096;
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; media-src blob:; img-src blob:; base-uri 'none'; frame-ancestors 'none'; form-action 'none'";
const digest = value => createHash('sha256').update(value).digest();

function authToken(req) {
  const header = req.headers.authorization;
  if (typeof header !== 'string' || !/^Bearer [A-Za-z0-9_-]{43}$/.test(header)) return null;
  return header.slice(7);
}

function securityHeaders(){
  return {
    'Cache-Control': 'no-store', 'Content-Security-Policy': CSP,
    'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer', 'Permissions-Policy': 'microphone=(), camera=(), display-capture=()',
    'Cross-Origin-Resource-Policy': 'same-origin',
  };
}

function send(res, code, data, type = 'application/json; charset=utf-8') {
  res.writeHead(code, {'Content-Type':type,...securityHeaders()});
  res.end(type.startsWith('application/json') ? JSON.stringify(data) : data);
}

async function readBody(req) {
  const declared = req.headers['content-length'];
  if (declared !== undefined && Number(declared) > BODY_LIMIT) throw new Error('Request body too large');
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
  '/api/controller/status': (svc, b, token, peer) => svc.controllerStatus(token,peer),
  '/api/controller/request': (svc, b, token, peer) => svc.requestScope(token, b.source, b.mode,peer),
  '/api/controller/cancel': (svc, b, token, peer) => svc.cancelScope(token, b.id,peer),
  '/api/controller/notes': (svc,b,token,peer) => svc.updateNotes(token,b,peer),
  '/api/controller/leave': (svc, b, token, peer) => svc.leave(token,peer),
});

async function startCompanion({ hostPort = 0, controllerPort = 0, controllerTls = null, hostHttp = true, service = new PairingService(), audioExports = null, liveAudio = null, transcriptShares = null, screenCapture = null, screenFiles = null } = {}) {
  if(typeof hostHttp!=='boolean')throw new Error('Invalid host HTTP mode');
  if(audioExports!==null&&(!(audioExports instanceof AudioExports)||hostHttp))throw new Error('Audio export requires native local host approval');
  if(liveAudio!==null&&(!(liveAudio instanceof LiveAudio)||hostHttp))throw new Error('Live audio requires native local host approval');
  if(transcriptShares!==null&&(!(transcriptShares instanceof TranscriptShares)||hostHttp))throw new Error('Transcript sharing requires native local host approval');
  if((screenCapture!==null&&(!(screenCapture instanceof ScreenCapture)||hostHttp))||(screenFiles!==null&&(!(screenFiles instanceof ScreenFiles)||hostHttp)))throw new Error('Screen sharing requires native local host approval');
  if(hostHttp&&service.hostStatus().notesAvailable)throw new Error('Shared notes require native host control, not a web host listener');
  if (!validPort(hostPort) || !validPort(controllerPort)) throw new Error('Invalid HTTP or HTTPS port');
  const transport = controllerTransport(controllerTls);
  const controllerRequests = new RequestLimiter({perPeer:180,total:600});
  const claimAttempts = new RequestLimiter({perPeer:6,total:30});
  const hostKey = hostHttp ? randomBytes(32).toString('base64url') : null;
  const hostDigest = hostKey ? digest(hostKey) : null;
  const assets = {};
  for (const [name, type] of [['host.html','text/html'],['controller.html','text/html'],
    ['app.js','application/javascript'],['screen-controller.js','application/javascript'],['live-player.js','application/javascript'],['app.css','text/css']]) {
    assets[name] = { body: await fs.readFile(path.join(WEB,name)), type: type + '; charset=utf-8' };
  }

  function makeServer(role) {
    const {address,scheme,tlsOptions} = role === 'controller' ? transport :
      {address:LOOPBACK,scheme:'http',tlsOptions:null};
    const options = {requestTimeout:10_000,headersTimeout:5_000,maxHeaderSize:8192,keepAliveTimeout:5000};
    const handler = async (req, res) => {
      const origin = endpoint(scheme,address,server.address().port);
      const authority = new URL(origin).host;
      const peer = req.socket.remoteAddress;
      // Never trust forwarded headers. Both address and browser origin must be exact.
      if (!privateAddress(peer) || (role === 'host' && peer !== LOOPBACK)) return send(res,403,{error:'Peer not allowed'});
      if (req.headers.host !== authority) return send(res, 400, { error: 'Invalid host' });
      if (role === 'controller' && !controllerRequests.allow(peer)) return send(res,429,{error:'Too many requests; wait before retrying'});
      const url = req.url;
      if (req.method === 'GET' && ['/', '/app.js', '/live-player.js', '/screen-controller.js', '/app.css'].includes(url)) {
        const asset = assets[url === '/' ? role + '.html' : url.slice(1)];
        return send(res, 200, asset.body, asset.type);
      }
      if (req.method !== 'POST') return send(res, 405, { error: 'Method not allowed' });
      if (req.headers.origin !== origin) return send(res, 403, { error: 'Invalid origin' });

      const routes = role === 'host' ? HOST_ROUTES : CONTROLLER_ROUTES;
      const claim = role === 'controller' && url === '/api/controller/claim';
      const transfer = role==='controller'&&audioExports!==null&&url==='/api/controller/audio-download';
      const live = role==='controller'&&liveAudio!==null&&url==='/api/controller/audio-live';
      const transcript = role==='controller'&&transcriptShares!==null&&url==='/api/controller/transcript-receive';
      const screenFrame=role==='controller'&&screenCapture!==null&&url==='/api/controller/screen-frame';
      const screenFinish=role==='controller'&&screenCapture!==null&&url==='/api/controller/screen-finish';
      const screenDownload=role==='controller'&&screenFiles!==null&&url==='/api/controller/screen-download';
      if (!claim && !transfer && !live && !transcript && !screenFrame && !screenFinish && !screenDownload && !Object.hasOwn(routes, url)) return send(res, 404, { error: 'Unknown route' });
      if (claim && !claimAttempts.allow(peer)) return send(res,429,{error:'Too many invitation attempts; wait before retrying'});

      const token = authToken(req);
      if (role === 'host' && (!token || !timingSafeEqual(digest(token),hostDigest))) {
        return send(res, 401, { error: 'Host authorization required' });
      }
      if (role === 'controller' && !claim && !token) return send(res, 401, { error: 'Controller authorization required' });

      try {
        const body = await readBody(req);
        if(screenFrame||screenDownload||screenFinish){
          if(Object.keys(body).length!==1||typeof body.id!=='string')throw new Error('Expected a screen share ID');
          const recipient=service.controllerId(token,peer);
          if(screenFrame){
            await screenCapture.transferFrame(body.id,recipient,res,securityHeaders());
          }else if(screenFinish)send(res,200,{ok:true,data:screenCapture.requestFinish(body.id,recipient)});
          else await screenFiles.transfer(body.id,recipient,res,securityHeaders());
          return;
        }
        if(transcript){
          if(Object.keys(body).length!==1||typeof body.id!=='string')throw new Error('Expected a transcript share ID');
          const data=transcriptShares.receive(body.id,service.controllerId(token,peer));
          send(res,200,{ok:true,data});return;
        }
        if(live){
          if(Object.keys(body).length!==1||typeof body.id!=='string')throw new Error('Expected a locally enabled listen scope ID');
          await liveAudio.subscribe(body.id,service.controllerId(token,peer),res,securityHeaders());
          return;
        }
        if(transfer){
          if(Object.keys(body).length!==1||typeof body.id!=='string')throw new Error('Expected an audio share ID');
          await audioExports.transfer(body.id,service.controllerId(token,peer),res,securityHeaders());
          return;
        }
        const data = claim ? service.claimInvite(body.code,body.deviceName,peer) : routes[url](service,body,token,peer);
        if(role==='controller'&&url==='/api/controller/status'){
          data.audioShare=data.state==='paired'&&audioExports?audioExports.controllerStatus(service.controllerId(token,peer)):null;
          data.liveAudioAvailable=data.state==='paired'&&liveAudio!==null;
          data.liveAudio=data.liveAudioAvailable?liveAudio.controllerStatus(service.controllerId(token,peer)):[];
          data.transcriptAvailable=data.state==='paired'&&transcriptShares!==null;
          data.transcriptShare=data.transcriptAvailable?transcriptShares.controllerStatus(service.controllerId(token,peer)):null;
          data.screenAvailable=data.state==='paired'&&screenCapture!==null;
          data.screenCapture=data.screenAvailable?screenCapture.controllerStatus(service.controllerId(token,peer)):null;
          data.screenShare=data.state==='paired'&&screenFiles?screenFiles.controllerStatus(service.controllerId(token,peer)):null;
        }
        audioExports?.reconcile();liveAudio?.reconcile();transcriptShares?.reconcile();screenCapture?.reconcile();screenFiles?.reconcile();
        send(res, 200, { ok:true, data });
      } catch (error) {
        // Do not echo request bodies, access tokens, or stack traces.
        const message = error instanceof SyntaxError ? 'Invalid JSON' : error.message;
        if(res.headersSent)res.destroy();else if(!res.destroyed)send(res,400,{error:message});
      }
    };
    const server = tlsOptions ? https.createServer({...options,...tlsOptions},handler) : http.createServer(options,handler);
    server.maxConnections = 32;
    return server;
  }

  const host = hostHttp ? makeServer('host') : null, controller = makeServer('controller');
  const listen = (server, port, address) => new Promise((resolve,reject) => {
    server.once('error',reject);
    server.listen(port,address,() => { server.removeListener('error',reject); resolve(); });
  });
  const closeServer = server => new Promise(resolve => {
    if (!server?.listening) return resolve();
    server.close(resolve);
    server.closeAllConnections?.();
  });

  try { if(host)await listen(host,hostPort,LOOPBACK); await listen(controller,controllerPort,transport.address); }
  catch (err) { await Promise.all([closeServer(host),closeServer(controller)]); throw err; }
  const timer = setInterval(() => {service.expire();audioExports?.reconcile();liveAudio?.reconcile();transcriptShares?.reconcile();screenCapture?.reconcile();screenFiles?.reconcile();},audioExports||liveAudio||transcriptShares||screenCapture||screenFiles?250:1000);
  timer.unref();
  let closed = false;
  return { hostUrl: host ? endpoint('http',LOOPBACK,host.address().port) : null,
    controllerUrl: endpoint(transport.scheme,transport.address,controller.address().port), hostKey,
    async close() {
      if (closed) return;
      closed = true;
      clearInterval(timer); service.hostPresence(false);audioExports?.revoke();transcriptShares?.revoke();screenCapture?.stop();screenFiles?.revoke();
      await Promise.all([liveAudio?.stopAll(),closeServer(host),closeServer(controller)]);
    } };
}

module.exports = { startCompanion };
