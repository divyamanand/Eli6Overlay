'use strict';
// Real browser Web Audio scheduling with separate synthetic-silence host.
const {test}=require('node:test');
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const {liveFixture,until}=require('./live-test-utils');

test('controller starts actual Web Audio scheduling only after native enable and listener click; stops on revocation', {timeout:45000},async t=>{
  const f=await liveFixture(t);
  const browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_BIN?{executablePath:process.env.CHROMIUM_BIN}:{})});
  t.after(()=>browser.close());
  const page=await browser.newPage();
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(()=>{
    // Test observation only: preserve the real browser audio scheduling call.
    window.pcmScheduled=0;
    const original=AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start=function(...args){window.pcmScheduled++;return original.apply(this,args);};
  });
  const {code}=await f.local('invite');
  await page.goto(f.url);
  await page.getByLabel('Device name').fill('Live browser fixture');
  await page.getByLabel('One-time invitation').fill(code);
  await page.getByRole('button',{name:'Request pairing'}).click();
  await page.getByText('Awaiting approval',{exact:true}).waitFor();
  const recipient=await f.local('approve-pair');
  await page.getByText('No live audio source enabled by the host.').waitFor();
  await page.locator('[data-source-card="microphone"]').getByRole('button',{name:'Listen live'}).click();
  const scope=await until(async()=>(await f.local('status')).policy.pending.find(r=>r.mode==='listen'));
  await f.local('approve-scope',{scopeId:scope.id});
  assert.equal((await f.local('status')).launches.length,0);
  assert.equal(await page.getByRole('button',{name:'Listen to Microphone'}).count(),0);
  await f.local('arm',{scopeId:scope.id,source:scope.source,controllerId:recipient.id});
  await page.getByRole('button',{name:'Listen to Microphone'}).waitFor();
  assert.equal((await f.local('status')).launches.length,0);
  await page.getByRole('button',{name:'Listen to Microphone'}).click();
  await page.getByText('Listening live',{exact:true}).waitFor();
  await page.waitForFunction(()=>window.pcmScheduled>=5);
  await f.local('stop-scope',{scopeId:scope.id});
  await page.getByText('No live audio source enabled by the host.').waitFor();
  const scheduled=await page.evaluate(()=>window.pcmScheduled);
  await new Promise(r=>setTimeout(r,400));
  assert.equal(await page.evaluate(()=>window.pcmScheduled),scheduled);
  assert.deepEqual(errors,[]);
});
