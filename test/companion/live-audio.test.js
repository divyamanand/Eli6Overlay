'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const http=require('node:http');
const {once}=require('node:events');
const {LiveAudio}=require('../../companion/live-audio');
const {LivePcmPlayer}=require('../../companion/web/live-player');
const {startCompanion}=require('../../companion/server');
const {liveFixture,until}=require('./live-test-utils');

test('separate processes: no capture until local enable and authorized listener; sources independent', {timeout:20000},async t=>{
  const f=await liveFixture(t);
  const {token,controller}=await f.pair();
  const mic=await f.requestScope('microphone',token,controller);
  const system=await f.requestScope('system-audio',token,controller);
  assert.deepEqual((await f.local('status')).launches,[]);
  assert.equal((await f.api('audio-live',{id:mic.scope.id},token)).status,400);
  await assert.rejects(f.local('arm',{scopeId:mic.scope.id,source:'microphone',controllerId:'wrong'}),/local approval/);
  assert.equal((await f.api('enable-live',{id:mic.scope.id},token)).status,404);
  await mic.enable();await system.enable();
  assert.deepEqual((await f.local('status')).launches,[]);
  const status=(await (await f.api('status',{},token)).json()).data;
  assert.equal(status.liveAudioAvailable,true);
  assert.deepEqual(status.liveAudio.map(x=>x.state),['ready','ready']);
  assert.equal((await f.api('audio-live',{id:mic.scope.id})).status,401);
  assert.equal((await f.api('audio-live',{id:mic.scope.id},token,{Origin:'http://invalid.example'})).status,403);
  assert.equal((await f.api('audio-live',{id:mic.scope.id,path:'arbitrary'},token)).status,400);
  const micAbort=new AbortController(),sysAbort=new AbortController();
  t.after(()=>{micAbort.abort();sysAbort.abort();});
  const a=await f.api('audio-live',{id:mic.scope.id},token,{},micAbort.signal);
  const b=await f.api('audio-live',{id:system.scope.id},token,{},sysAbort.signal);
  for(const response of [a,b]){
    assert.equal(response.status,200);assert.equal(response.headers.get('x-audio-encoding'),'pcm-s16le');
    assert.equal(response.headers.get('x-audio-sample-rate'),'48000');assert.equal(response.headers.get('x-audio-channels'),'2');
    assert.equal(response.headers.get('cache-control'),'no-store');
  }
  const ar=a.body.getReader(),br=b.body.getReader();
  assert.ok((await ar.read()).value.every(x=>x===0));
  assert.ok((await br.read()).value.every(x=>x===0));
  assert.deepEqual((await f.local('status')).launches,[['--live','microphone'],['--live','system-audio']]);
  assert.equal((await f.api('audio-live',{id:mic.scope.id},token)).status,400);
  await f.local('stop-scope',{scopeId:mic.scope.id});
  await until(async()=>!(await f.local('status')).live.some(r=>r.id===mic.scope.id));
  assert.equal((await f.local('status')).live[0].id,system.scope.id);
  assert.equal((await br.read()).done,false);
  await f.local('hide');
  await until(async()=>!(await f.local('status')).live.length);
  assert.equal((await f.api('audio-live',{id:system.scope.id},token)).status,400);
});

test('client disconnect consumes enable and terminates helper without automatic restart',async t=>{
  const f=await liveFixture(t);
  const {token,controller}=await f.pair();
  const {scope,enable}=await f.requestScope('microphone',token,controller);await enable();
  const abort=new AbortController();
  t.after(()=>abort.abort());
  const response=await f.api('audio-live',{id:scope.id},token,{},abort.signal);
  assert.equal(response.status,200);
  const reader=response.body.getReader();
  assert.ok((await reader.read()).value.length>0);
  abort.abort();
  await until(async()=>!(await f.local('status')).live.length);
  const state=await f.local('status');
  assert.equal(state.launches.length,1);assert.equal(state.finished.length,1);
  assert.equal((await f.api('audio-live',{id:scope.id},token)).status,400);
});

test('invalid helper format fails before sending audio, invalidates the scope',async t=>{
  const f=await liveFixture(t,{mode:'invalid'});
  const {token,controller}=await f.pair();
  const {scope,enable}=await f.requestScope('system-audio',token,controller);await enable();
  const response=await f.api('audio-live',{id:scope.id},token);
  assert.equal(response.status,400);assert.match((await response.json()).error,/format/);
  assert.equal((await f.local('status')).live.length,0);
});

test('backpressure disconnects a stalled listener rather than accumulating live audio', {timeout:20000},async t=>{
  const f=await liveFixture(t,{mode:'burst'});
  const {token,controller}=await f.pair();
  const {scope,enable}=await f.requestScope('microphone',token,controller);await enable();
  const body=JSON.stringify({id:scope.id}),request=http.request(f.url+'/api/controller/audio-live',
    {method:'POST',headers:{Origin:f.url,'Content-Type':'application/json','Content-Length':Buffer.byteLength(body),Authorization:'Bearer '+token}});
  t.after(()=>request.destroy());request.end(body);
  const [res]=await once(request,'response');assert.equal(res.statusCode,200);
  res.on('error',()=>{});res.pause();
  const ended=await until(async()=>{const state=await f.local('status');return state.finished.find(r=>r.id===scope.id);},12000);
  assert.equal(ended.reason,'Live listener is too slow');
  assert.equal((await f.local('status')).live.length,0);
  res.destroy();
});

test('live enable expires and cannot be used with web host authorization',async()=>{
  let now=0,allowed=true;
  const manager=new LiveAudio({isAllowed:()=>allowed,clock:()=>now,readyMs:100,launch:()=>{throw new Error('No helper should start');}});
  manager.arm({id:'one',source:'microphone',controllerId:'pair'});
  assert.equal(manager.hasSource('microphone'),true);
  now=101;manager.reconcile();assert.equal(manager.hasSource('microphone'),false);
  manager.arm({id:'two',source:'microphone',controllerId:'pair'});
  allowed=false;manager.reconcile();assert.equal(manager.hostStatus().length,0);
  await assert.rejects(startCompanion({liveAudio:manager}),/native local host approval/);
});

test('PCM browser scheduler handles arbitrary fragments, stereo samples and bounded queue',()=>{
  const all=[],ctx={
    state:'running',currentTime:1,destination:{},
    createBuffer(channels,frames,rate){
      const data=Array.from({length:channels},()=>new Float32Array(frames));return{data,rate,getChannelData:i=>data[i]};
    },
    createBufferSource(){
      const node={connect(){},disconnect(){},start(time){this.time=time;},stop(){this.stopped=true;}};all.push(node);return node;
    }
  };
  const p=new LivePcmPlayer(ctx,8000,2);
  const samples=Buffer.alloc(160*4);samples.writeInt16LE(-32768,0);samples.writeInt16LE(16384,2);
  p.push(samples.subarray(0,1));p.push(samples.subarray(1,37));p.push(samples.subarray(37));
  assert.equal(all[0].buffer.data[0][0],-1);assert.equal(all[0].buffer.data[1][0],0.5);
  for(let i=0;i<100;i++)p.push(samples);
  assert.ok(p.nodes.size<=16);assert.ok(p.next-ctx.currentTime<=0.31);
  p.close();assert.equal(p.nodes.size,0);assert.ok(all.every(n=>n.stopped));
});
