'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {spawn}=require('node:child_process');
const {AudioRecordings,recordingPath}=require('../../companion/audio');
const {PairingService}=require('../../companion/pairing');
const delay=ms=>new Promise(r=>setTimeout(r,ms));

async function until(check){
  const until=Date.now()+6000;
  while(Date.now()<until){const r=check();if(r)return r;await delay(20);}
  throw new Error('Recorder state did not converge');
}
async function setup(t,{mode='success',clock=()=>Date.now()}={}){
  const folder=await fs.mkdtemp(path.join(os.tmpdir(),'companion-audio-'));
  const approved=new Map(),commands=[],finished=[];
  let visible=true;
  const manager=new AudioRecordings({clock,
    isAllowed:(id,source)=>visible&&approved.get(id)===source,
    launch:args=>{
      commands.push(args);
      return spawn(process.execPath,[path.join(__dirname,'audio-worker-fixture.js'),args[3],mode],{stdio:['pipe','pipe','pipe']});
    },
    onFinish:id=>{finished.push(id);approved.delete(id);}
  });
  const interval=setInterval(()=>manager.reconcile(),80);
  t.after(async()=>{clearInterval(interval);await manager.stopAll();await fs.rm(folder,{recursive:true,force:true});});
  return{manager,folder,commands,approved,finished,hide:()=>{visible=false;manager.reconcile();}};
}

test('approval is not capture: explicit host start, unique local files, independent source lifecycles',async t=>{
  const {manager,folder,commands,approved,finished}=await setup(t);
  await assert.rejects(manager.start({id:'mic',source:'microphone',root:folder}),/approved/);
  approved.set('mic','microphone');approved.set('system','system-audio');
  await assert.rejects(manager.start({id:'mic',source:'system-audio',root:folder}),/approved/);
  assert.equal(commands.length,0);
  await manager.start({id:'mic',source:'microphone',root:folder});
  await manager.start({id:'system',source:'system-audio',root:folder});
  await until(()=>manager.snapshot().active.filter(r=>r.state==='recording').length===2);
  await assert.rejects(manager.start({id:'mic',source:'microphone',root:folder}),/already started/);
  assert.deepEqual(commands.map(a=>a.slice(0,3)),[['--source','microphone','--output'],['--source','system-audio','--output']]);
  manager.stop('mic');
  await until(()=>manager.snapshot().history.length===1);
  assert.equal(manager.snapshot().active[0].id,'system');
  approved.delete('system');manager.reconcile();
  await until(()=>manager.snapshot().active.length===0);
  assert.deepEqual(finished,['mic','system']);
  for(const r of manager.snapshot().history){
    assert.equal(r.state,'saved');
    assert.equal(path.dirname(r.filename),path.join(await fs.realpath(folder),'Audio',r.source==='microphone'?'Microphone':'System'));
    assert.equal((await fs.readFile(r.filename)).subarray(0,4).toString(),'RIFF');
    assert.equal(r.size,364);
    assert.equal(r.identity,undefined);
    const saved=manager.getSavedRecording(r.id);
    assert.equal(saved.filename,r.filename);assert.equal(saved.size,r.size);assert.equal(typeof saved.identity.ino,'string');
  }
  assert.notEqual(commands[0][3],commands[1][3]);
});

test('host disappearance and policy revocation stop recording and cannot resume an old request',async t=>{
  const {manager,folder,commands,approved,hide}=await setup(t);
  approved.set('one','microphone');
  await manager.start({id:'one',source:'microphone',root:folder});
  await until(()=>manager.snapshot().active[0]?.state==='recording');
  hide();
  await until(()=>manager.snapshot().history[0]?.state==='saved');
  assert.equal(manager.snapshot().active.length,0);
  await assert.rejects(manager.start({id:'one',source:'microphone',root:folder}),/approved/);
  assert.equal(commands.length,1);
});

test('revocation during asynchronous file allocation never launches the helper',async t=>{
  const {manager,folder,commands,approved}=await setup(t);
  approved.set('late','microphone');
  const pending=manager.start({id:'late',source:'microphone',root:folder});
  approved.delete('late');manager.reconcile();
  await assert.rejects(pending,/approval ended/);
  assert.equal(commands.length,0);
  assert.equal(manager.snapshot().history[0].state,'error');
});

test('hard deadline ends the recording, even while the source remains locally approved',async t=>{
  let now=0;
  const {manager,folder,approved}=await setup(t,{clock:()=>now});
  approved.set('one','system-audio');
  await manager.start({id:'one',source:'system-audio',root:folder});
  await until(()=>manager.snapshot().active[0]?.state==='recording');
  now=600001;manager.reconcile();
  await until(()=>manager.snapshot().active.length===0);
  assert.equal(manager.snapshot().history[0].state,'saved');
});

test('worker errors are surfaced, never presented as a saved file',async t=>{
  const {manager,folder,approved}=await setup(t,{mode:'failure'});
  approved.set('one','microphone');
  await manager.start({id:'one',source:'microphone',root:folder});
  await until(()=>manager.snapshot().active[0]?.state==='recording');
  manager.stop('one');
  await until(()=>manager.snapshot().active.length===0);
  const result=manager.snapshot().history[0];
  assert.equal(result.state,'error');assert.match(result.error,/Synthetic recorder failure/);
  assert.equal(result.filename,undefined);
  assert.equal(manager.getSavedRecording(result.id),null);
});

test('path allocation rejects unsupported sources, relative paths, and redirected child directories',async t=>{
  const folder=await fs.mkdtemp(path.join(os.tmpdir(),'companion-path-'));
  t.after(()=>fs.rm(folder,{recursive:true,force:true}));
  await assert.rejects(recordingPath('relative','microphone'),/local recording folder/);
  await assert.rejects(recordingPath(folder,'screen'),/local recording folder/);
  await fs.mkdir(path.join(folder,'elsewhere'));
  await fs.symlink(path.join(folder,'elsewhere'),path.join(folder,'Audio'),process.platform==='win32'?'junction':'dir');
  await assert.rejects(recordingPath(folder,'microphone'),/Unsafe/);
});

test('controller reports only recording state for its approved request, not local paths or unrelated recordings',()=>{
  const active=[];
  const service=new PairingService({audioStatus:()=>active});
  service.hostPresence(true);
  const {token}=service.claimInvite(service.issueInvite().code,'Laptop');
  assert.equal(service.controllerStatus(token).localAudioAvailable,false);
  service.approvePair(service.hostStatus().pairing.id);
  const r=service.requestScope(token,'microphone','record');
  active.push({...r,state:'recording',filename:'private.wav'},{id:'other',source:'system-audio',state:'recording'});
  assert.deepEqual(service.controllerStatus(token).audioRecordings,[]);
  service.approveScope(r.id);
  assert.deepEqual(service.controllerStatus(token).audioRecordings,[{id:r.id,source:'microphone',state:'recording'}]);
  assert.equal(service.controllerStatus(token).localAudioAvailable,true);
  service.cancelScope(token,r.id);
  assert.deepEqual(service.controllerStatus(token).audioRecordings,[]);
});
