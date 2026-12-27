'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {SharedNotes,notesBounds}=require('../../companion/notes');
const {PairingService}=require('../../companion/pairing');
const {startCompanion}=require('../../companion/server');

function setup(options={}){
  const notes=new SharedNotes(),service=new PairingService({notes,...options});
  service.hostPresence(true);
  const {code}=service.issueInvite();
  const {token}=service.claimInvite(code,'Test laptop','127.0.0.1');
  service.approvePair(service.hostStatus().pairing.id);
  return {notes,service,token,peer:'127.0.0.1'};
}
test('notes remain unavailable until separately approved; no hardware or other window operations',()=>{
  const {service,notes,token,peer}=setup();
  assert.equal(service.controllerStatus(token,peer).notes,null);
  assert.throws(()=>service.updateNotes(token,{text:'hello'},peer),/not approved/);
  const r=service.requestScope(token,'notes','edit',peer);
  assert.equal(notes.snapshot().enabled,false);
  assert.throws(()=>service.updateNotes(token,{text:'hello'},peer),/not approved/);
  service.approveScope(r.id);
  const state=service.updateNotes(token,{text:'<script>not executed</script>',x:0,y:1,width:.4,height:.6,opacity:.8},peer);
  assert.equal(state.text,'<script>not executed</script>');
  assert.equal(state.visible,true);
  assert.equal(service.controllerStatus(token,peer).hardwareEnabled,false);
  assert.throws(()=>service.updateNotes(token,{text:'other'},'127.0.0.1x'),/not approved/);
  assert.throws(()=>service.updateNotes(token,{keys:['a']},peer),/Invalid/);
  assert.throws(()=>service.updateNotes(token,{opacity:0},peer),/out of range/);
  assert.throws(()=>service.updateNotes(token,{x:-1},peer),/out of range/);
  assert.throws(()=>service.updateNotes(token,{text:'x'.repeat(1001)},peer),/limited/);
  assert.throws(()=>service.updateNotes(token,{text:'\u0000'},peer),/limited/);
  assert.throws(()=>service.updateNotes(token,{width:.8,height:'0.8'},peer),/out of range/);
  assert.equal(notes.snapshot().width,.4,'partial patch must not apply on failure');
  service.updateNotes(token,{visible:false},peer);
  assert.equal(notes.snapshot().enabled,true);
  assert.equal(notes.snapshot().visible,false);
  service.updateNotes(token,{visible:true},peer);
  assert.equal(notes.snapshot().visible,true);
  service.cancelScope(token,r.id,peer);
  assert.equal(notes.snapshot().enabled,false);assert.equal(notes.snapshot().text,'');
  assert.throws(()=>service.updateNotes(token,{text:'stale'},peer),/not approved/);
});

test('local note stop, disconnect, and host presence loss clear notes and pending authority',()=>{
  const {notes,service,token,peer}=setup();
  let r=service.requestScope(token,'notes','edit',peer);service.revokeNotes();
  assert.throws(()=>service.approveScope(r.id),/Unknown/);
  r=service.requestScope(token,'notes','edit',peer);service.approveScope(r.id);
  service.updateNotes(token,{text:'test'},peer);service.revokeNotes();
  assert.equal(notes.snapshot().enabled,false);assert.equal(notes.snapshot().text,'');
  assert.equal(service.controllerStatus(token,peer).state,'paired');
  r=service.requestScope(token,'notes','edit',peer);service.approveScope(r.id);
  service.updateNotes(token,{text:'second'},peer);service.hostPresence(false);
  assert.equal(notes.snapshot().text,'');
  assert.equal(notes.snapshot().enabled,false);
  assert.throws(()=>service.updateNotes(token,{text:'stale'},peer),/host approval interface/);
});

test('session expiry clears notes rather than leaving the last content visible',()=>{
  let now=0;
  const {notes,service,token,peer}=setup({clock:()=>now,hostPresenceMs:1000,controllerIdleMs:25});
  const r=service.requestScope(token,'notes','edit',peer);service.approveScope(r.id);
  service.updateNotes(token,{text:'live'},peer);
  now=25;service.expire();
  assert.equal(notes.snapshot().enabled,false);
  assert.equal(notes.snapshot().text,'');
  assert.throws(()=>service.updateNotes(token,{visible:true},peer),/not approved/);
});

test('geometry clamps notes inside work area and outside local host controls',()=>{
  const area={x:-300,y:40,width:1200,height:800};
  const intersect=(a,b)=>a.x<b.x+b.width&&a.x+a.width>b.x&&a.y<b.y+b.height&&a.y+a.height>b.y;
  const hosts=[{x:-292,y:48,width:440,height:680},{x:100,y:200,width:400,height:400},{x:-900,y:0,width:440,height:500}];
  for(const host of hosts){
    for(const x of [0,.5,1])for(const y of [0,.5,1])for(const width of [.25,.65,1])for(const height of [.25,.5,1]){
      const b=notesBounds(area,host,{x,y,width,height});
      assert.ok(b);
      assert.ok(b.x>=area.x&&b.y>=area.y&&b.x+b.width<=area.x+area.width&&b.y+b.height<=area.y+area.height);
      assert.equal(intersect(b,host),false);
      assert.ok(b.width>=260&&b.height>=180);
    }
  }
  assert.equal(notesBounds({x:0,y:0,width:500,height:500},{x:0,y:0,width:480,height:480},{x:1,y:0,width:.65,height:.5}),null);
});

test('native-only server has no web admin listener; real HTTP notes flow requires host approval',{timeout:10000},async t=>{
  const notes=new SharedNotes(),service=new PairingService({notes});
  await assert.rejects(startCompanion({service}),/native host control/);
  const runtime=await startCompanion({service,hostHttp:false});
  t.after(()=>runtime.close());
  assert.equal(runtime.hostUrl,null);assert.equal(runtime.hostKey,null);
  const base=runtime.controllerUrl;
  async function post(route,body={},token=null){
    const res=await fetch(base+route,{method:'POST',headers:{Origin:base,'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},body:JSON.stringify(body)});
    return{status:res.status,value:await res.json()};
  }
  service.hostPresence(true);
  const code=service.issueInvite().code;
  const {value:{data:{token}}}=await post('/api/controller/claim',{code,deviceName:'Browser laptop'});
  assert.equal((await post('/api/host/approve-pair',{id:service.hostStatus().pairing.id},token)).status,404);
  service.approvePair(service.hostStatus().pairing.id);
  assert.equal((await post('/api/controller/notes',{text:'before approval'},token)).status,400);
  const {value:{data:r}}=await post('/api/controller/request',{source:'notes',mode:'edit'},token);
  assert.equal((await post('/api/controller/notes',{text:'pending'},token)).status,400);
  service.approveScope(r.id);
  assert.equal((await post('/api/controller/notes',{text:'Hello from controller',opacity:.85},token)).status,200);
  assert.equal(notes.snapshot().text,'Hello from controller');
  service.stopScope(r.id);
  assert.equal((await post('/api/controller/notes',{text:'stale'},token)).status,400);
  assert.equal(notes.snapshot().text,'');
});

test('native argument parsing excludes Electron/Playwright switches before the app entry',async()=>{
  const {nativeArgs}=require('../../companion/native/args');
  const {configFromArgs}=require('../../companion/serve');
  const path=require('node:path'),app=path.resolve(__dirname,'../../companion/native');
  const launch=['electron','--inspect=0','--remote-debugging-port=0',app,'--controller-port','8443'];
  assert.deepEqual(nativeArgs(launch,app),['--controller-port','8443']);
  assert.equal((await configFromArgs(nativeArgs(launch,app))).controllerPort,8443);
  assert.deepEqual(nativeArgs(['electron',path.join(app,'main.js')],app),[]);
  assert.deepEqual(nativeArgs(['companion.exe','--controller-port','8443'],app,true),['--controller-port','8443']);
  assert.throws(()=>nativeArgs(['electron','--inspect=0'],app),/application entry/);
  await assert.rejects(configFromArgs(nativeArgs(['electron',app,'--unknown'],app)),/Unknown option/);
});
