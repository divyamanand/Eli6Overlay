'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const {chromium}=require('playwright');
const {exportFixture}=require('./audio-export-test-utils');
const {until}=require('./live-test-utils');
const {JPEG,WEBM}=require('./screen-test-media');

test('Chromium: explicit live view, remote stop, screenshot and video receive/download and revocation',{timeout:60000},async t=>{
  const f=await exportFixture(t,{fixtureName:'screen-host-fixture.js'});
  const browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_BIN?{executablePath:process.env.CHROMIUM_BIN}:{})});
  t.after(()=>browser.close());
  const page=await browser.newPage({acceptDownloads:true}),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  const {code}=await f.local('invite');await page.goto(f.url);
  await page.getByLabel('Device name').fill('Screen browser fixture');
  await page.getByLabel('One-time invitation').fill(code);
  await page.getByRole('button',{name:'Request pairing'}).click();
  await page.getByText('Awaiting approval',{exact:true}).waitFor();
  const recipient=await f.local('approve-pair');
  await page.getByText('No screen action enabled by the host.').waitFor();
  const card=page.locator('[data-source-card="screen"]');
  async function start(label,mode){
    await card.getByRole('button',{name:label,exact:true}).click();
    const scope=await until(async()=>(await f.local('status')).policy.pending.find(r=>r.source==='screen'&&r.mode===mode));
    await f.local('approve-scope',{scopeId:scope.id});
    const state=await f.local('arm',{scopeId:scope.id,controllerId:recipient.id,mode});
    assert.equal(await page.locator('#screen-preview').isVisible(),false);
    await f.local('start',{captureId:state.id});return state;
  }
  await start('Live preview','preview');
  await page.getByRole('button',{name:'View live preview'}).waitFor();
  assert.equal(await page.locator('#screen-preview').isVisible(),false);
  await page.getByRole('button',{name:'View live preview'}).click();
  await page.waitForFunction(()=>document.getElementById('screen-preview').naturalWidth===32);
  await page.getByRole('button',{name:'Stop screen preview'}).click();
  await until(async()=>!(await f.local('status')).capture);
  await page.getByText('No screen action enabled by the host.').waitFor();
  assert.equal(await page.locator('#screen-preview').getAttribute('src'),null);
  const screenshot=await start('Screenshot','screenshot');
  const saved=await f.local('complete',{captureId:screenshot.id,format:'jpg'});
  assert.equal(await page.getByRole('button',{name:'Receive screen file'}).count(),0);
  await f.local('offer',{recordingId:saved.id,controllerId:recipient.id});
  await page.getByRole('button',{name:'Receive screen file'}).click();
  await page.waitForFunction(()=>document.getElementById('screen-image').naturalWidth===32);
  async function download(expected){
    const downloaded=page.waitForEvent('download');
    await page.getByRole('link',{name:'Download screen file'}).click();
    assert.deepEqual(await fs.readFile(await (await downloaded).path()),expected);
  }
  await download(JPEG);await f.local('revoke');
  await page.getByText('No screen file shared by the host.').waitFor();
  assert.equal(await page.locator('#screen-image').getAttribute('src'),null);
  await start('Record','record');
  await page.getByRole('button',{name:'Finish & save video on host'}).click();
  const video=await until(async()=>{const fstate=(await f.local('status')).files;return !fstate.saving&&fstate.saved?.format==='webm'?fstate.saved:null;});
  await f.local('offer',{recordingId:video.id,controllerId:recipient.id});
  await page.getByRole('button',{name:'Receive screen file'}).click();
  await page.waitForFunction(()=>document.getElementById('screen-video').videoWidth===32);
  await download(WEBM);
  await f.local('hide');
  await page.getByText('Disconnected',{exact:true}).waitFor();
  assert.equal(await page.locator('#screen-video').getAttribute('src'),null);
  assert.deepEqual(errors,[]);
});
