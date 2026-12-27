'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const http=require('node:http');
const {once}=require('node:events');
const {AudioExports}=require('../../companion/audio-exports');
const {openAudioFile}=require('../../companion/audio-file');
const {startCompanion}=require('../../companion/server');
const {exportFixture,makeSilence}=require('./audio-export-test-utils');

test('separate host process: explicit per-file offer, exact WAV, one authorized fetch, no path leakage',async t=>{
  const f=await exportFixture(t);
  const {token,controller}=await f.pair();
  const status=async()=> (await (await f.api('status',{},token)).json()).data;
  assert.equal((await status()).audioShare,null);
  assert.equal((await f.api('audio-download',{id:'fixture-recording'},token)).status,400);
  assert.equal((await f.api('offer-audio',{id:'fixture-recording'},token)).status,404);
  await assert.rejects(f.local('offer',{controllerId:'wrong'}),/current visible paired/);
  await assert.rejects(f.local('offer',{controllerId:controller.id,recordingId:'unknown'}),/finalized/);
  const share=await f.local('offer',{controllerId:controller.id});
  assert.equal(share.state,'ready');
  const publicView=(await status()).audioShare;
  assert.deepEqual(Object.keys(publicView).sort(),['id','source','name','size','state'].sort());
  assert.equal(publicView.size,f.data.length);
  assert.ok(!JSON.stringify(publicView).includes(f.file));
  assert.equal((await f.api('audio-download',{id:share.id})).status,401);
  assert.equal((await f.api('audio-download',{id:share.id},'a'.repeat(43))).status,400);
  assert.equal((await f.api('audio-download',{id:share.id},token,{Origin:'http://example.invalid'})).status,403);
  assert.equal((await f.api('audio-download',{id:share.id,path:f.file},token)).status,400);
  assert.equal((await fetch(f.url+'/api/controller/audio-download')).status,405);
  const [one,two]=await Promise.all([f.api('audio-download',{id:share.id},token),f.api('audio-download',{id:share.id},token)]);
  const ok=[one,two].find(r=>r.status===200),rejected=[one,two].find(r=>r.status===400);
  assert.ok(ok&&rejected);
  assert.equal(ok.headers.get('content-type'),'audio/wav');
  assert.equal(Number(ok.headers.get('content-length')),f.data.length);
  assert.equal(ok.headers.get('content-disposition'),'attachment; filename="'+publicView.name+'"');
  assert.equal(ok.headers.get('cache-control'),'no-store');
  assert.match(ok.headers.get('content-security-policy'),/media-src blob:/);
  assert.deepEqual(Buffer.from(await ok.arrayBuffer()),f.data);
  await rejected.json();
  assert.equal((await status()).audioShare.state,'sent');
  assert.equal((await f.api('audio-download',{id:share.id},token)).status,400);
  assert.equal(await f.local('revoke'),true);
  assert.equal((await status()).audioShare,null);
});

test('controller change and host hide revoke the offer; no replay or automatic re-offer',async t=>{
  const f=await exportFixture(t);
  const {token,controller}=await f.pair();
  const old=await f.local('offer',{controllerId:controller.id});
  assert.equal((await f.api('leave',{},token)).status,200);
  const next=await f.pair('Replacement laptop');
  assert.equal((await (await f.api('status',{},next.token)).json()).data.audioShare,null);
  assert.equal((await f.api('audio-download',{id:old.id},next.token)).status,400);
  assert.equal((await f.api('audio-download',{id:old.id},token)).status,400);
  await assert.rejects(f.local('offer',{controllerId:controller.id}),/current visible paired/);
  const fresh=await f.local('offer',{controllerId:next.controller.id});
  await f.local('hide');
  assert.equal((await f.api('audio-download',{id:fresh.id},next.token)).status,400);
  await f.local('show');
  assert.equal(await f.local('status'),null);
});

test('changed or replaced recordings cannot be served after local approval',async t=>{
  const f=await exportFixture(t);
  const {token,controller}=await f.pair();
  const share=await f.local('offer',{controllerId:controller.id});
  await fs.rename(f.file,f.file+'.old');
  await fs.writeFile(f.file,f.data,{flag:'wx'});
  // Same content and size but a different file identity.
  const response=await f.api('audio-download',{id:share.id},token);
  assert.equal(response.status,400);
  const result=await response.json();
  assert.match(result.error,/unavailable or has changed/);
  assert.ok(!JSON.stringify(result).includes(f.file));
  assert.equal(await f.local('status'),null);
});

test('stalled real HTTP transfer is interrupted by visible host revocation', {timeout:15000}, async t=>{
  // Larger than socket buffers; a paused client cannot receive all of it.
  const f=await exportFixture(t,{bytes:24*1024*1024});
  const {token,controller}=await f.pair();
  const share=await f.local('offer',{controllerId:controller.id});
  let response,received=0;
  const body=JSON.stringify({id:share.id});
  const request=http.request(f.url+'/api/controller/audio-download',{method:'POST',headers:{Origin:f.url,'Content-Type':'application/json','Content-Length':Buffer.byteLength(body),Authorization:'Bearer '+token}});
  t.after(()=>request.destroy());
  request.end(body);
  [response]=await once(request,'response');
  assert.equal(response.statusCode,200);
  response.on('error',()=>{});
  response.on('data',chunk=>{received+=chunk.length;response.pause();});
  await once(response,'data');
  assert.ok(received<f.data.length);
  const stopped=once(response,'close').catch(()=>{});
  await f.local('hide');
  response.on('data',()=>response.resume());
  response.resume();
  await stopped;
  assert.equal(response.complete,false);
  assert.ok(received<f.data.length);
  assert.equal(await f.local('status'),null);
});

test('local offer expiry and native-only transport boundary',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'companion-offer-expiry-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const {file}=await makeSilence(root);
  const wav=await openAudioFile(file);await wav.handle.close();
  let now=0,pair='current';
  const manager=new AudioExports({getRecording:()=>({id:'saved',source:'microphone',filename:file,size:wav.size,identity:wav.identity}),
    getControllerId:()=>pair,clock:()=>now,readyMs:100,transferMs:100});
  const share=manager.offer('saved',pair);
  assert.equal(manager.controllerStatus('different'),null);
  assert.equal(manager.controllerStatus(pair).id,share.id);
  now=101;assert.equal(manager.controllerStatus(pair),null);
  const another=manager.offer('saved',pair);assert.notEqual(another.id,share.id);
  pair=null;manager.reconcile();assert.equal(manager.hostStatus(),null);
  await assert.rejects(startCompanion({audioExports:manager}),/native local host approval/);
});
