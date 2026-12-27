'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const {exportFixture}=require('./audio-export-test-utils');
const {until}=require('./live-test-utils');
const {JPEG,WEBM}=require('./screen-test-media');
const fixture=(t,options={})=>exportFixture(t,{...options,fixtureName:'screen-host-fixture.js'});

async function approve(f,token,mode){
  const r=await f.api('request',{source:'screen',mode},token);assert.equal(r.status,200);
  const scope=(await r.json()).data;await f.local('approve-scope',{scopeId:scope.id});return scope;
}

test('explicit native preview grant, strict route, frame transfer and controller Stop revoke',async t=>{
  const f=await fixture(t),{token,controller}=await f.pair();
  const status=async()=>(await (await f.api('status',{},token)).json()).data;
  assert.equal((await status()).screenAvailable,true);
  const scope=await approve(f,token,'preview');
  assert.equal((await status()).screenCapture,null);
  assert.equal((await f.api('screen-start',{id:scope.id},token)).status,404);
  assert.equal((await f.api('screen-frame',{id:scope.id},token)).status,400);
  const armed=await f.local('arm',{scopeId:scope.id,controllerId:controller.id,mode:'preview'});
  assert.equal((await f.api('screen-frame',{id:armed.id},token)).status,400);
  await f.local('start',{captureId:armed.id});
  assert.equal((await status()).screenCapture.frameReady,true);
  assert.ok(!JSON.stringify(await status()).includes('fixture-display'));
  assert.equal((await f.api('screen-frame',{id:armed.id})).status,401);
  assert.equal((await f.api('screen-frame',{id:armed.id},'a'.repeat(43))).status,400);
  assert.equal((await f.api('screen-frame',{id:armed.id},token,{Origin:'https://example.invalid'})).status,403);
  assert.equal((await f.api('screen-frame',{id:armed.id,path:f.file},token)).status,400);
  const response=await f.api('screen-frame',{id:armed.id},token);
  assert.equal(response.status,200);assert.equal(response.headers.get('content-type'),'image/jpeg');
  assert.equal(response.headers.get('cache-control'),'no-store');
  assert.deepEqual(Buffer.from(await response.arrayBuffer()),JPEG);
  assert.equal((await f.api('cancel',{id:scope.id},token)).status,200);
  assert.equal((await f.api('screen-frame',{id:armed.id},token)).status,400);
  assert.equal((await status()).screenCapture,null);
  assert.equal((await f.local('status')).files.saved,null);
});

test('screenshot + locally started video save, explicit one-time share, finish request, no path or replay',async t=>{
  const f=await fixture(t),{token,controller}=await f.pair();
  const status=async()=>(await (await f.api('status',{},token)).json()).data;
  // Approved screen screenshot cannot also be started as video.
  const scope=await approve(f,token,'screenshot');
  await assert.rejects(f.local('arm',{scopeId:scope.id,controllerId:controller.id,mode:'record'}),/approval/);
  const shot=await f.local('arm',{scopeId:scope.id,controllerId:controller.id,mode:'screenshot'});
  await f.local('start',{captureId:shot.id});
  assert.equal((await f.api('screen-frame',{id:shot.id},token)).status,400);
  const saved=await f.local('complete',{captureId:shot.id,format:'jpg'});
  assert.deepEqual(await fs.readFile(saved.filename),JPEG);
  assert.equal((await status()).screenShare,null);
  const offer=await f.local('offer',{recordingId:saved.id,controllerId:controller.id});
  const publicOffer=(await status()).screenShare;
  assert.ok(!JSON.stringify(publicOffer).includes(saved.filename));
  assert.equal((await f.api('screen-download',{id:offer.id,filename:saved.filename},token)).status,400);
  const results=await Promise.all([f.api('screen-download',{id:offer.id},token),f.api('screen-download',{id:offer.id},token)]);
  const ok=results.find(r=>r.status===200),denied=results.find(r=>r.status===400);assert.ok(ok&&denied);
  assert.equal(ok.headers.get('content-type'),'image/jpeg');assert.deepEqual(Buffer.from(await ok.arrayBuffer()),JPEG);
  await f.local('revoke');
  const requested=await approve(f,token,'record');
  const recording=await f.local('arm',{scopeId:requested.id,controllerId:controller.id,mode:'record'});
  assert.equal((await f.api('screen-finish',{id:recording.id},token)).status,400);
  await f.local('start',{captureId:recording.id});
  assert.equal((await f.api('screen-finish',{id:recording.id},token)).status,200);
  const video=await until(async()=>{const s=(await f.local('status')).files;return !s.saving&&s.saved?.format==='webm'?s.saved:null;});
  assert.equal((await f.local('status')).finishRequests,1);
  assert.deepEqual(await fs.readFile(video.filename),WEBM);
  assert.equal((await status()).screenShare,null);
  const share=await f.local('offer',{recordingId:video.id,controllerId:controller.id});
  const response=await f.api('screen-download',{id:share.id},token);
  assert.equal(response.status,200);assert.equal(response.headers.get('content-type'),'video/webm');
  assert.deepEqual(Buffer.from(await response.arrayBuffer()),WEBM);
  await f.local('revoke');
  const again=await f.local('offer',{recordingId:video.id,controllerId:controller.id});
  await f.local('hide');
  assert.equal((await f.api('screen-download',{id:again.id},token)).status,400);
  await f.local('show');
  const next=await f.pair('Replacement');
  assert.equal((await (await f.api('status',{},next.token)).json()).data.screenShare,null);
  assert.equal((await f.api('screen-download',{id:again.id},next.token)).status,400);
});
