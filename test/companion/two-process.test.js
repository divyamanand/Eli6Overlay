'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { fork } = require('node:child_process');
const path = require('node:path');

test('controller and separate host process exchange requests without automatic approval', async t => {
  const child = fork(path.join(__dirname,'host-fixture.js'), [], { stdio:['ignore','ignore','ignore','ipc'] });
  t.after(()=>child.kill());
  const call = message => new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>{child.off('message',receive);reject(new Error('IPC timeout'));},3000);
    function receive(value){clearTimeout(timer);resolve(value);}
    child.once('message',receive); child.send(message);
  });
  assert.equal((await call({operation:'request',source:'microphone',mode:'record'})).ok,false);
  assert.equal((await call({operation:'connect'})).ok,true);
  const {result:r}=await call({operation:'request',source:'microphone',mode:'record'});
  assert.equal((await call({operation:'snapshot'})).result.active.length,0);
  // Simulates a separate explicit host-local approval, not a production remote endpoint.
  assert.equal((await call({operation:'fixture-local-approve',id:r.id})).ok,true);
  assert.equal((await call({operation:'snapshot'})).result.active.length,1);
  assert.equal((await call({operation:'fixture-local-stop-all'})).result.connected,false);
  assert.deepEqual((await call({operation:'snapshot'})).result.active,[]);
});
