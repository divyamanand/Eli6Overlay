'use strict';

// Optional browser smoke test. Requires Playwright and a Chromium installation.
// Set CHROMIUM_BIN to an explicit executable when not using Playwright's browser.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const { startCompanion } = require('../../companion/server');

(async()=>{
  const runtime=await startCompanion();
  let browser;
  try {
    browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_BIN?{executablePath:process.env.CHROMIUM_BIN}:{})});
    const hostContext=await browser.newContext(), controllerContext=await browser.newContext();
    const host=await hostContext.newPage(), controller=await controllerContext.newPage();
    const errors=[];
    for(const page of [host,controller]) page.on('pageerror',err=>errors.push(err.message));
    await Promise.all([host.goto(runtime.hostUrl),controller.goto(runtime.controllerUrl)]);
    assert.equal(await host.evaluate(()=>document.visibilityState),'visible');
    await host.getByLabel('Host access key').fill(runtime.hostKey);
    await host.getByRole('button',{name:'Unlock',exact:true}).click();
    await host.getByText('Host ready',{exact:true}).waitFor();
    await host.getByRole('button',{name:'New invitation'}).click();
    await host.getByLabel('One-time invitation').waitFor({state:'visible'});
    const code=await host.getByLabel('One-time invitation').inputValue();
    assert.match(code,/^[A-Za-z0-9_-]{43}$/);
    await controller.getByLabel('Device name').fill('Test laptop');
    await controller.getByLabel('One-time invitation').fill(code);
    await controller.getByRole('button',{name:'Request pairing'}).click();
    await controller.getByText('Awaiting approval',{exact:true}).waitFor();
    await host.locator('#pair-request').getByRole('button',{name:'Approve',exact:true}).click();
    await controller.getByText('Paired',{exact:true}).waitFor();
    const system=controller.locator('.source-card').filter({hasText:'System audio'});
    await system.getByRole('button',{name:'Record',exact:true}).click();
    await host.locator('#pending').getByText('System audio',{exact:true}).waitFor();
    await host.locator('#pending').getByRole('button',{name:'Approve',exact:true}).click();
    await controller.locator('#approved').getByText('System audio',{exact:true}).waitFor();
    await controller.locator('#approved').getByRole('button',{name:'Stop',exact:true}).click();
    await host.locator('#approved').getByText('No approved requests.').waitFor();
    const microphone=controller.locator('.source-card').filter({hasText:'Microphone'});
    await microphone.getByRole('button',{name:'Transcribe',exact:true}).click();
    await host.locator('#pending').getByText('Microphone',{exact:true}).waitFor();
    await host.locator('#pending').getByRole('button',{name:'Deny',exact:true}).click();
    await controller.locator('#pending').getByText('No pending requests.').waitFor();
    await host.getByRole('button',{name:'Stop all & disconnect'}).click();
    await controller.getByText('Disconnected',{exact:true}).waitFor();
    assert.deepEqual(errors,[]);
    console.log('Browser smoke: separate host and controller Chromium contexts; invitation, approval, request, independent transcription denial, stop, revoke — PASS.');
  } finally {
    await browser?.close();
    await runtime.close();
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
