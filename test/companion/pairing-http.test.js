'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { fork } = require('node:child_process');
const { once } = require('node:events');
const http = require('node:http');

async function post(base, route, body={}, token=null, headers={}) {
  const res=await fetch(base+route,{method:'POST',headers:{Origin:base,'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{}),...headers},body:JSON.stringify(body)});
  return {status:res.status,...await res.json()};
}
const fakeToken='a'.repeat(43);

test('separate-process HTTP pairing, host-only approval, media request and revocation', {timeout:15000}, async t=>{
  const child=fork(path.join(__dirname,'pairing-server-fixture.js'),[],{stdio:['ignore','ignore','ignore','ipc']});
  t.after(async()=>{if(child.exitCode===null){child.kill();await once(child,'exit');}});
  const [runtime]=await once(child,'message');
  assert.ifError(runtime.error);
  const {hostUrl:host,controllerUrl:controller,hostKey:key}=runtime;
  assert.notEqual(host,controller);
  assert.match(host,/^http:\/\/127\.0\.0\.1:/);
  const hostPage=await fetch(host);
  assert.equal(hostPage.status,200);
  assert.match(await hostPage.text(),/Device sharing/);
  assert.match(hostPage.headers.get('content-security-policy'),/frame-ancestors 'none'/);
  assert.match(hostPage.headers.get('permissions-policy'),/microphone=\(\)/);
  assert.equal(hostPage.headers.get('cache-control'),'no-store');
  assert.match(await (await fetch(controller)).text(),/Control center/);
  assert.equal((await fetch(host+'/app.js')).status,200);
  assert.equal((await fetch(controller+'/app.css')).status,200);
  assert.equal((await post(host,'/api/host/invite',{},fakeToken)).status,401);
  assert.equal((await post(host,'/api/host/presence',{visible:true},key,{Origin:'http://example.invalid'})).status,403);
  // Fetch may normalize a supplied Host header; use raw HTTP for this negative assertion.
  const badHost=await new Promise((resolve,reject)=>{
    const req=http.get(host,{headers:{Host:'example.invalid'}},res=>{res.resume();resolve(res.statusCode);});
    req.on('error',reject);
  });
  assert.equal(badHost,400);
  assert.equal((await post(host,'/api/host/presence',{visible:true},key)).status,200);
  const {data:invitation}=await post(host,'/api/host/invite',{},key);
  assert.ok(invitation.code);
  const {data:claim}=await post(controller,'/api/controller/claim',{code:invitation.code,deviceName:'Controller laptop'});
  assert.equal(claim.state,'pending');
  assert.equal((await post(controller,'/api/controller/claim',{code:invitation.code,deviceName:'Replay'})).status,400);
  assert.equal((await post(controller,'/api/controller/request',{source:'microphone',mode:'record'},claim.token)).status,400);
  const {data:hostState}=await post(host,'/api/host/status',{},key);
  assert.equal(hostState.pairing.deviceName,'Controller laptop');
  assert.equal((await post(controller,'/api/host/approve-pair',{id:hostState.pairing.id},claim.token)).status,404);
  assert.equal((await post(host,'/api/host/approve-pair',{id:hostState.pairing.id},claim.token)).status,401);
  assert.equal((await post(host,'/api/host/approve-pair',{id:hostState.pairing.id},key)).status,200);

  const {data:request}=await post(controller,'/api/controller/request',{source:'system-audio',mode:'record'},claim.token);
  let {data:state}=await post(controller,'/api/controller/status',{},claim.token);
  assert.equal(state.pending.length,1);
  assert.equal(state.approved.length,0);
  assert.equal(state.hardwareEnabled,false);
  assert.equal((await post(controller,'/api/controller/approve-scope',{id:request.id},claim.token)).status,404);
  assert.equal((await post(host,'/api/host/approve-scope',{id:request.id},key)).status,200);
  const approved=(await post(controller,'/api/controller/status',{},claim.token)).data;
  assert.equal(approved.approved[0].mode,'record');
  assert.equal(approved.hardwareEnabled,false);
  const {data:transcript}=await post(controller,'/api/controller/request',{source:'system-audio',mode:'transcribe'},claim.token);
  assert.equal((await post(controller,'/api/controller/cancel',{id:transcript.id},claim.token)).data,true);
  assert.equal((await post(host,'/api/host/revoke',{},key)).status,200);
  assert.equal((await post(controller,'/api/controller/status',{},claim.token)).status,400);
  assert.deepEqual((await post(host,'/api/host/status',{},key)).data.approved,[]);
  assert.equal((await post(host,'/api/host/status',{},key)).data.controller,null);
  child.send('stop');
  await once(child,'exit');
});

test('pairing server correctly refuses malformed requests and unknown cross-role routes', {timeout:15000}, async t=>{
  const child=fork(path.join(__dirname,'pairing-server-fixture.js'),[],{stdio:['ignore','ignore','ignore','ipc']});
  t.after(async()=>{if(child.exitCode===null){child.kill();await once(child,'exit');}});
  const [runtime]=await once(child,'message');
  assert.ifError(runtime.error);
  const {hostUrl:host,controllerUrl:controller,hostKey:key}=runtime;
  assert.equal((await post(controller,'/api/host/revoke',{},key)).status,404);
  assert.equal((await post(host,'/api/controller/claim',{},key)).status,404);
  const malformed=await fetch(host+'/api/host/presence',{method:'POST',headers:{Origin:host,'Content-Type':'application/json',Authorization:'Bearer '+key},body:'{"visible":'});
  assert.equal(malformed.status,400);
  assert.equal((await malformed.json()).error,'Invalid JSON');
  const noJson=await fetch(host+'/api/host/presence',{method:'POST',headers:{Origin:host,'Content-Type':'text/plain',Authorization:'Bearer '+key},body:'test'});
  assert.equal(noJson.status,400);
  assert.equal((await post(host,'/api/host/presence',{visible:true},key)).status,200);
  assert.equal((await post(host,'/api/host/presence',{visible:false},key)).data.hostPresent,false);
  assert.equal((await post(host,'/api/host/invite',{},key)).status,400);
  child.send('stop');await once(child,'exit');
});
