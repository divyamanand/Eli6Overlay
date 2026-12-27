'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {ScreenCapture,ScreenFiles,MAX_FRAME}=require('../../companion/screen-capture');
const {startCompanion}=require('../../companion/server');
const {JPEG,WEBM}=require('./screen-test-media');

test('screen approval, local arming, one-use grant, exact display, fresh bounded preview and revocation',async()=>{
  let allowed=false,display='display1',clock=0;const stopped=[];
  const capture=new ScreenCapture({isAllowed:(scope,mode,peer,id)=>allowed&&scope==='scope'&&mode==='preview'&&peer==='peer'&&id===display,save:()=>assert.fail('preview must never save'),clock:()=>clock,onStop:event=>stopped.push(event)});
  const args={scopeId:'scope',controllerId:'peer',displayId:'display1',mode:'preview'};
  assert.throws(()=>capture.arm(args),/approval/);allowed=true;
  const ready=capture.arm(args);
  assert.equal(ready.state,'armed');
  assert.throws(()=>capture.frame(ready.id,'peer'),/not locally enabled/);
  assert.throws(()=>capture.activate(ready.id),/not locally enabled/);
  assert.throws(()=>capture.arm(args),/current screen/);
  capture.reserve(ready.id);
  assert.throws(()=>capture.reserve(ready.id),/not locally enabled/);
  capture.activate(ready.id);
  assert.throws(()=>capture.frame(ready.id,'peer'),/fresh/);
  assert.throws(()=>capture.publish(ready.id,Buffer.alloc(MAX_FRAME+1)),/size/);
  assert.throws(()=>capture.publish(ready.id,Buffer.alloc(64)),/JPEG/);
  assert.equal(capture.publish(ready.id,JPEG),true);
  assert.equal(capture.publish(ready.id,JPEG),false);
  assert.deepEqual(capture.frame(ready.id,'peer'),JPEG);
  assert.equal(capture.controllerStatus('other'),null);
  assert.deepEqual(Object.keys(capture.controllerStatus('peer')).sort(),['id','scopeId','mode','state','frameReady'].sort());
  assert.throws(()=>capture.frame(ready.id,'other'),/fresh/);
  clock=3000;assert.throws(()=>capture.frame(ready.id,'peer'),/fresh/);
  assert.equal(capture.publish(ready.id,JPEG),true);
  display='display2';capture.reconcile();assert.equal(capture.hostStatus(),null);
  assert.equal(stopped.length,1);assert.throws(()=>capture.frame(ready.id,'peer'),/not locally enabled/);
  const next=capture.arm({...args,displayId:'display2'});
  clock=33000;assert.equal(capture.hostStatus(),null);
  assert.throws(()=>capture.reserve(next.id),/not locally enabled/);
  await assert.rejects(startCompanion({screenCapture:capture}),/native local host approval/);
});

test('screenshot and video are separately authorized, completed locally, and stopped before saving',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'companion-screen-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  let pair='peer',mode='screenshot',clock=0;const stopped=[],finishes=[];
  const files=new ScreenFiles({getControllerId:()=>pair,clock:()=>clock});
  const manager=new ScreenCapture({isAllowed:(scope,m,recipient,id)=>scope==='scope'&&m===mode&&recipient===pair&&id==='display',
    save:selection=>{assert.equal(manager.hostStatus(),null);return files.save(selection);},clock:()=>clock,onStop:e=>stopped.push(e),onFinishRequest:id=>finishes.push(id)});
  const args={scopeId:'scope',controllerId:pair,displayId:'display',mode};
  assert.throws(()=>manager.arm(args),/folder/);
  const s=manager.arm({...args,root});manager.reserve(s.id);manager.activate(s.id);
  assert.throws(()=>manager.frame(s.id,pair),/fresh/);
  assert.throws(()=>manager.requestFinish(s.id,pair),/video/);
  await assert.rejects(manager.complete(s.id,WEBM),/JPEG/);
  const screenshot=await manager.complete(s.id,JPEG);
  assert.deepEqual(await fs.readFile(screenshot.filename),JPEG);
  assert.match(screenshot.filename,/Screenshots/);
  assert.equal(files.controllerStatus(pair),null);
  mode='record';const r=manager.arm({...args,mode,root});manager.reserve(r.id);manager.activate(r.id);
  assert.throws(()=>manager.requestFinish(r.id,'another'),/video/);
  assert.equal(manager.requestFinish(r.id,pair),true);
  assert.deepEqual(finishes,[r.id]);
  assert.equal(manager.controllerStatus(pair).state,'finishing');
  assert.throws(()=>manager.requestFinish(r.id,pair),/video/);
  const saved=await manager.complete(r.id,WEBM);
  assert.match(saved.filename,/Videos/);assert.deepEqual(await fs.readFile(saved.filename),WEBM);
  assert.equal(files.snapshot().saved.id,saved.id);
  assert.equal(await fs.readFile(screenshot.filename).then(x=>x.length),JPEG.length);
  assert.equal(stopped.length,2);
  const a=manager.arm({...args,mode,root});manager.reserve(a.id);manager.activate(a.id);
  manager.requestFinish(a.id,pair);clock=5000;manager.reconcile();
  await assert.rejects(manager.complete(a.id,WEBM),/not locally enabled/);
  assert.equal(files.snapshot().saved.id,saved.id);
  const share=files.offer(saved.id,pair);
  assert.deepEqual(Object.keys(files.controllerStatus(pair)).sort(),['id','format','name','size','state'].sort());
  assert.equal(files.controllerStatus('other'),null);
  pair='replacement';assert.equal(files.controllerStatus(pair),null);
  assert.throws(()=>files.offer(saved.id,'peer'),/visible paired/);
  const offer=files.offer(saved.id,pair);assert.notEqual(share.id,offer.id);
  clock+=120000;files.reconcile();assert.equal(files.hostStatus(),null);
  await assert.rejects(startCompanion({screenFiles:files}),/native local host approval/);
});


test('Electron 45 one-use display permission rejects camera, microphone and unapproved display requests',()=>{
  const {DisplayPermission}=require('../../companion/native/display-permission');
  let clock=0;const permit=new DisplayPermission({clock:()=>clock,duration:100});
  const display={mediaTypes:['video']};
  assert.equal(permit.request('id','display-capture',display),false);
  permit.begin('id');
  assert.throws(()=>permit.begin('id'),/already/);
  assert.equal(permit.request('wrong','display-capture',display),false);
  for(const mediaTypes of [[],['video'],['audio'],['audio','video']]){
    assert.equal(permit.request('id','media',{mediaTypes}),false);
  }
  for(const mediaTypes of [[],['audio'],['video','audio'],['video','video'],undefined]){
    assert.equal(permit.request('id','display-capture',{mediaTypes}),false);
  }
  assert.equal(permit.request('id','geolocation',display),false);
  assert.equal(permit.take('id'),false);
  assert.equal(permit.request('id','display-capture',display),true);
  assert.equal(permit.request('id','display-capture',display),false);
  assert.equal(permit.take('wrong'),false);
  assert.equal(permit.take('id'),true);
  assert.equal(permit.take('id'),false);
  permit.begin('new');clock=100;
  assert.equal(permit.request('new','display-capture',display),false);
  permit.revoke('new');permit.begin('next');
  assert.equal(permit.request('next','display-capture',display),true);
  permit.revoke();assert.equal(permit.take('next'),false);
});
