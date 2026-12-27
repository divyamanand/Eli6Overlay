'use strict';
// Real controller browser against a separate test-only native host supervisor.
const {test}=require('node:test');
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const {exportFixture}=require('./audio-export-test-utils');

test('browser receives and decodes a locally approved synthetic WAV, downloads exact bytes and clears revoked share', {timeout:45000},async t=>{
  const f=await exportFixture(t);
  const browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_BIN?{executablePath:process.env.CHROMIUM_BIN}:{})});
  t.after(()=>browser.close());
  const controller=await browser.newPage({acceptDownloads:true});
  const errors=[];controller.on('pageerror',error=>errors.push(error.message));
  const {code}=await f.local('invite');
  await controller.goto(f.url);
  await controller.getByLabel('Device name').fill('Browser audio controller');
  await controller.getByLabel('One-time invitation').fill(code);
  await controller.getByRole('button',{name:'Request pairing'}).click();
  await controller.getByText('Awaiting approval',{exact:true}).waitFor();
  const recipient=await f.local('approve-pair');
  await controller.getByText('No WAV file shared by the host.').waitFor();
  assert.equal(await controller.locator('#audio-receive').isVisible(),false);
  await f.local('offer',{controllerId:recipient.id});
  await controller.getByRole('button',{name:'Receive WAV'}).click();
  const downloadLink=controller.getByRole('link',{name:'Download WAV'});
  await downloadLink.waitFor();
  const duration=await controller.locator('#audio-player').evaluate(el=>new Promise((resolve,reject)=>{
    if(el.readyState>=1)return resolve(el.duration);
    const timer=setTimeout(()=>reject(new Error('Audio metadata did not load')),7000);
    el.addEventListener('loadedmetadata',()=>{clearTimeout(timer);resolve(el.duration);},{once:true});
    el.addEventListener('error',()=>{clearTimeout(timer);reject(new Error('Browser WAV decode failed'));},{once:true});
    el.preload='metadata';el.load();
  }));
  assert.ok(Math.abs(duration-1)<0.02);
  const nextDownload=controller.waitForEvent('download');
  await downloadLink.click();
  const download=await nextDownload;
  assert.match(download.suggestedFilename(),/^microphone-[0-9a-f-]+\.wav$/);
  assert.deepEqual(await fs.readFile(await download.path()),f.data);
  await f.local('revoke');
  await downloadLink.waitFor({state:'hidden'});
  assert.equal(await controller.locator('#audio-download').getAttribute('href'),null);
  assert.equal(await controller.locator('#audio-player').getAttribute('src'),null);
  assert.deepEqual(errors,[]);
});
