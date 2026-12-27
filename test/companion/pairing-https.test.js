'use strict';
// Generates short-lived, TEST-ONLY TLS material. No production certificate or key is used or checked in.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const http=require('node:http');
const https=require('node:https');
const { execFileSync, spawnSync, fork }=require('node:child_process');
const { once }=require('node:events');
const { controllerTransport }=require('../../companion/transport');
const { configFromArgs }=require('../../companion/serve');
const {exportFixture}=require('./audio-export-test-utils');
const {liveFixture,until}=require('./live-test-utils');

function openssl(args) { execFileSync('openssl',args,{stdio:'ignore',timeout:10000}); }

async function certificates(t) {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'companion-test-tls-'));
  t.after(()=>fs.rm(root,{force:true,recursive:true}));
  const file=name=>path.join(root,name);
  const ca=file('ca.pem'), caKey=file('ca.key'), cert=file('controller.pem'), key=file('controller.key');
  const csr=file('controller.csr'), extensions=file('extensions.cnf'), caConfig=file('ca.cnf');
  await fs.writeFile(caConfig,'[req]\ndistinguished_name=dn\nprompt=no\nx509_extensions=ca\n[dn]\nCN=Companion test CA\n[ca]\nbasicConstraints=critical,CA:TRUE\nkeyUsage=critical,keyCertSign,cRLSign\n');
  openssl(['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-config',caConfig,'-keyout',caKey,'-out',ca]);
  openssl(['req','-new','-newkey','rsa:2048','-nodes','-subj','/CN=Companion test controller','-keyout',key,'-out',csr]);
  await fs.writeFile(extensions,'subjectAltName=IP:127.0.0.1\nbasicConstraints=critical,CA:FALSE\nextendedKeyUsage=serverAuth\nkeyUsage=critical,digitalSignature,keyEncipherment\n');
  openssl(['x509','-req','-in',csr,'-CA',ca,'-CAkey',caKey,'-set_serial','1','-days','1','-out',cert,'-extfile',extensions]);
  return {ca,caKey,cert,key};
}

function request(base,route,{body=null,token=null,ca,headers={},tlsOptions={}}={}) {
  return new Promise((resolve,reject)=>{
    const payload=body===null?null:Buffer.from(JSON.stringify(body));
    const url=new URL(route,base);
    const transport=url.protocol==='https:'?https:http;
    const req=transport.request(url,{
      method:payload?'POST':'GET',
      headers:{...(payload?{'Content-Type':'application/json','Content-Length':payload.length,Origin:base}:{}),
        ...(token?{Authorization:'Bearer '+token}:{}),...headers},
      ...(ca?{ca}:{}), ...tlsOptions,
      timeout:5000
    },res=>{
      const chunks=[];res.on('data',chunk=>chunks.push(chunk));
      res.on('error',reject);
      res.on('end',()=>{
        const bytes=Buffer.concat(chunks),text=bytes.toString('utf8');
        let json;try{json=JSON.parse(text);}catch{}
        resolve({status:res.statusCode,text,json,bytes,headers:res.headers});
      });
    });
    req.on('error',reject);req.on('timeout',()=>req.destroy(new Error('Request timed out')));
    req.end(payload);
  });
}

test('strict TLS identity validation and separate-process HTTPS session', {timeout:30000}, async t=>{
  if(spawnSync('openssl',['version'],{stdio:'ignore'}).status!==0) return t.skip('OpenSSL CLI is required for ephemeral test certificates');
  const f=await certificates(t);
  const ca=await fs.readFile(f.ca), cert=await fs.readFile(f.cert), key=await fs.readFile(f.key);
  assert.equal(controllerTransport({address:'127.0.0.1',cert,key}).scheme,'https');
  assert.throws(()=>controllerTransport({address:'192.168.1.20',cert,key}),/subject alternative names/);
  assert.throws(()=>controllerTransport({address:'127.0.0.1',cert,key:require('node:fs').readFileSync(f.caKey)}),/do not match/);
  const config=await configFromArgs(['--lan-ip','127.0.0.1','--tls-cert',f.cert,'--tls-key',f.key,'--controller-port','0']);
  assert.deepEqual(config.controllerTls.cert,cert);
  assert.equal(config.controllerPort,0);

  const child=fork(path.join(__dirname,'pairing-server-fixture.js'),[],{
    stdio:['ignore','ignore','ignore','ipc'],env:{...process.env,TEST_TLS_CERT:f.cert,TEST_TLS_KEY:f.key}
  });
  t.after(async()=>{if(child.exitCode===null&&child.signalCode===null){child.kill();await once(child,'exit');}});
  const [runtime]=await once(child,'message');assert.ifError(runtime.error);
  const {hostUrl:host,controllerUrl:controller,hostKey}=runtime;
  assert.match(host,/^http:\/\/127\.0\.0\.1:/);
  assert.match(controller,/^https:\/\/127\.0\.0\.1:/);
  // The generated test CA is only trusted by this test client. Default trust must reject it.
  await assert.rejects(request(controller,'/'),/certificate|unable to verify/i);
  await assert.rejects(request(controller,'/',{ca,tlsOptions:{minVersion:'TLSv1.1',maxVersion:'TLSv1.1'}}),/protocol|SSL|TLS|alert/i);
  const insecure=new URL(controller);insecure.protocol='http:';
  await assert.rejects(request(insecure.origin,'/'),/socket|reset|hang up/i);
  const ui=await request(controller,'/',{ca});
  assert.equal(ui.status,200);assert.match(ui.text,/Control center/);
  assert.equal((await request(host,'/api/host/presence',{body:{visible:true},token:hostKey})).status,200);
  const invite=(await request(host,'/api/host/invite',{body:{},token:hostKey})).json.data;
  const claim=(await request(controller,'/api/controller/claim',{body:{code:invite.code,deviceName:'TLS test laptop'},ca,headers:{'X-Forwarded-For':'192.168.1.44'}})).json.data;
  assert.equal(claim.state,'pending');
  const state=(await request(host,'/api/host/status',{body:{},token:hostKey})).json.data;
  assert.equal(state.pairing.peerAddress,'127.0.0.1');
  assert.ok(!JSON.stringify(state).includes(claim.token));
  assert.equal((await request(controller,'/api/host/approve-pair',{body:{id:state.pairing.id},token:hostKey,ca})).status,404);
  assert.equal((await request(controller,'/api/controller/status',{body:{},token:claim.token,ca,headers:{Origin:host}})).status,403);
  assert.equal((await request(host,'/api/host/approve-pair',{body:{id:state.pairing.id},token:hostKey})).status,200);
  const paired=(await request(controller,'/api/controller/status',{body:{},token:claim.token,ca})).json.data;
  assert.equal(paired.state,'paired');assert.equal(paired.hardwareEnabled,false);
  const req=(await request(controller,'/api/controller/request',{body:{source:'screen',mode:'preview'},token:claim.token,ca})).json.data;
  assert.equal((await request(host,'/api/host/approve-scope',{body:{id:req.id},token:hostKey})).status,200);
  assert.equal((await request(controller,'/api/controller/status',{body:{},token:claim.token,ca})).json.data.approved.length,1);
  assert.equal((await request(host,'/api/host/revoke',{body:{},token:hostKey})).status,200);
  assert.equal((await request(controller,'/api/controller/status',{body:{},token:claim.token,ca})).status,400);
  child.send('stop');await once(child,'exit');
});

test('HTTP invitation throttling is enforced over the wire', {timeout:15000},async t=>{
  const child=fork(path.join(__dirname,'pairing-server-fixture.js'),[],{stdio:['ignore','ignore','ignore','ipc']});
  t.after(async()=>{if(child.exitCode===null&&child.signalCode===null){child.kill();await once(child,'exit');}});
  const [runtime]=await once(child,'message');assert.ifError(runtime.error);
  const {hostUrl,controllerUrl,hostKey}=runtime;
  assert.equal((await request(hostUrl,'/api/host/presence',{body:{visible:true},token:hostKey})).status,200);
  const invite=(await request(hostUrl,'/api/host/invite',{body:{},token:hostKey})).json.data;
  for(let i=0;i<6;i++){
    const res=await request(controllerUrl,'/api/controller/claim',{body:{code:'wrong',deviceName:'Test'}});
    assert.equal(res.status,400);
  }
  const blocked=await request(controllerUrl,'/api/controller/claim',{body:{code:invite.code,deviceName:'Test'}});
  assert.equal(blocked.status,429);
  // The controller throttling does not disable the separate host stop/revoke endpoint.
  assert.equal((await request(hostUrl,'/api/host/revoke',{body:{},token:hostKey})).status,200);
  child.send('stop');await once(child,'exit');
});


test('explicit one-time WAV transfer through separate-process strict HTTPS', {timeout:30000},async t=>{
  if(spawnSync('openssl',['version'],{stdio:'ignore'}).status!==0)return t.skip('OpenSSL CLI required');
  const tls=await certificates(t);
  const ca=await fs.readFile(tls.ca);
  const f=await exportFixture(t,{env:{TEST_TLS_CERT:tls.cert,TEST_TLS_KEY:tls.key}});
  const {code}=await f.local('invite');
  const claimed=await request(f.url,'/api/controller/claim',{body:{code,deviceName:'TLS audio controller'},ca});
  assert.equal(claimed.status,200);
  const token=claimed.json.data.token;
  const pair=await f.local('approve-pair');
  const share=await f.local('offer',{controllerId:pair.id});
  await assert.rejects(request(f.url,'/api/controller/audio-download',{body:{id:share.id},token}),/certificate|unable to verify/i);
  const result=await request(f.url,'/api/controller/audio-download',{body:{id:share.id},token,ca});
  assert.equal(result.status,200);assert.equal(result.headers['content-type'],'audio/wav');
  assert.deepEqual(result.bytes,f.data);
  assert.equal((await request(f.url,'/api/controller/audio-download',{body:{id:share.id},token,ca})).status,400);
});


test('live PCM over strict private HTTPS requires local enable and closes after subscriber disconnect', {timeout:30000},async t=>{
  if(spawnSync('openssl',['version'],{stdio:'ignore'}).status!==0)return t.skip('OpenSSL CLI required');
  const tls=await certificates(t),ca=await fs.readFile(tls.ca);
  const f=await liveFixture(t,{env:{TEST_TLS_CERT:tls.cert,TEST_TLS_KEY:tls.key}});
  const {code}=await f.local('invite');
  const claimed=await request(f.url,'/api/controller/claim',{body:{code,deviceName:'TLS live controller'},ca});
  assert.equal(claimed.status,200);
  const token=claimed.json.data.token,controller=await f.local('approve-pair');
  const scope=(await request(f.url,'/api/controller/request',{body:{source:'microphone',mode:'listen'},token,ca})).json.data;
  await f.local('approve-scope',{scopeId:scope.id});
  assert.equal((await request(f.url,'/api/controller/audio-live',{body:{id:scope.id},token,ca})).status,400);
  await f.local('arm',{scopeId:scope.id,source:scope.source,controllerId:controller.id});
  await assert.rejects(request(f.url,'/api/controller/audio-live',{body:{id:scope.id},token}),/certificate|unable to verify/i);
  const payload=JSON.stringify({id:scope.id});
  const live=https.request(f.url+'/api/controller/audio-live',{method:'POST',ca,headers:{
    'Content-Type':'application/json','Content-Length':Buffer.byteLength(payload),Origin:f.url,Authorization:'Bearer '+token
  }});
  t.after(()=>live.destroy());live.end(payload);
  const [response]=await once(live,'response');
  assert.equal(response.statusCode,200);assert.equal(response.headers['x-audio-encoding'],'pcm-s16le');
  response.on('error',()=>{});
  const [chunk]=await once(response,'data');
  assert.ok(chunk.length>0&&chunk.every(value=>value===0));
  live.destroy();
  await until(async()=>!(await f.local('status')).live.length);
});

test('explicit local transcript share over strict private HTTPS',{timeout:30000},async t=>{
  if(spawnSync('openssl',['version'],{stdio:'ignore'}).status!==0)return t.skip('OpenSSL CLI required');
  const tls=await certificates(t),ca=await fs.readFile(tls.ca);
  const f=await exportFixture(t,{fixtureName:'transcript-host-fixture.js',env:{TEST_TLS_CERT:tls.cert,TEST_TLS_KEY:tls.key}});
  const {code}=await f.local('invite');
  const claim=await request(f.url,'/api/controller/claim',{body:{code,deviceName:'TLS transcript controller'},ca});
  assert.equal(claim.status,200);
  const token=claim.json.data.token,pair=await f.local('approve-pair');
  const asked=await request(f.url,'/api/controller/request',{body:{source:'microphone',mode:'transcribe'},token,ca});
  assert.equal(asked.status,200);
  const scopeId=asked.json.data.id;
  await f.local('approve-scope',{scopeId});
  await f.local('start',{scopeId,controllerId:pair.id});
  const result=await until(async()=>(await f.local('status')).result);
  const offer=await f.local('offer',{resultId:result.id,controllerId:pair.id});
  await assert.rejects(request(f.url,'/api/controller/transcript-receive',{body:{id:offer.id},token}),/certificate|unable to verify/i);
  const received=await request(f.url,'/api/controller/transcript-receive',{body:{id:offer.id},token,ca});
  assert.equal(received.status,200);assert.equal(received.headers['cache-control'],'no-store');
  assert.equal(received.json.data.text,result.text);
  assert.equal((await request(f.url,'/api/controller/transcript-receive',{body:{id:offer.id},token,ca})).status,400);
});

test('screen preview and explicit screenshot download through strict private HTTPS',{timeout:30000},async t=>{
  if(spawnSync('openssl',['version'],{stdio:'ignore'}).status!==0)return t.skip('OpenSSL CLI required');
  const {JPEG}=require('./screen-test-media');
  const tls=await certificates(t),ca=await fs.readFile(tls.ca);
  const f=await exportFixture(t,{fixtureName:'screen-host-fixture.js',env:{TEST_TLS_CERT:tls.cert,TEST_TLS_KEY:tls.key}});
  const {code}=await f.local('invite');
  const claimed=await request(f.url,'/api/controller/claim',{body:{code,deviceName:'TLS screen controller'},ca});
  const token=claimed.json.data.token,pair=await f.local('approve-pair');
  const action=async(mode)=>{
    const scope=(await request(f.url,'/api/controller/request',{body:{source:'screen',mode},token,ca})).json.data;
    await f.local('approve-scope',{scopeId:scope.id});
    const armed=await f.local('arm',{scopeId:scope.id,controllerId:pair.id,mode});
    await f.local('start',{captureId:armed.id});return armed;
  };
  const preview=await action('preview');
  await assert.rejects(request(f.url,'/api/controller/screen-frame',{body:{id:preview.id},token}),/certificate|unable to verify/i);
  const frame=await request(f.url,'/api/controller/screen-frame',{body:{id:preview.id},token,ca});
  assert.equal(frame.status,200);assert.deepEqual(frame.bytes,JPEG);
  await f.local('stop-scope',{scopeId:preview.scopeId});
  assert.equal((await request(f.url,'/api/controller/screen-frame',{body:{id:preview.id},token,ca})).status,400);
  const shot=await action('screenshot');
  const saved=await f.local('complete',{captureId:shot.id,format:'jpg'});
  const offered=await f.local('offer',{recordingId:saved.id,controllerId:pair.id});
  const fetched=await request(f.url,'/api/controller/screen-download',{body:{id:offered.id},token,ca});
  assert.equal(fetched.status,200);assert.deepEqual(fetched.bytes,JPEG);
  assert.equal((await request(f.url,'/api/controller/screen-download',{body:{id:offered.id},token,ca})).status,400);
});
