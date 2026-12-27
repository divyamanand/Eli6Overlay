'use strict';
// Test-only native service fixture plus real controller browser UI.
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const {startCompanion}=require('../../companion/server');
const {PairingService}=require('../../companion/pairing');
const {SharedNotes}=require('../../companion/notes');
async function until(check,timeout=10000){
  const end=Date.now()+timeout;
  while(Date.now()<end){const value=check();if(value)return value;await new Promise(r=>setTimeout(r,100));}
  throw new Error('Browser state did not converge');
}
(async()=>{
  const notes=new SharedNotes(),service=new PairingService({notes});
  const runtime=await startCompanion({hostHttp:false,service});
  let browser;
  const presence=setInterval(()=>service.hostPresence(true),1000);
  try{
    service.hostPresence(true);
    const code=service.issueInvite().code;
    browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_BIN?{executablePath:process.env.CHROMIUM_BIN}:{})});
    const controller=await browser.newPage();
    const errors=[];controller.on('pageerror',e=>errors.push(e.message));
    await controller.goto(runtime.controllerUrl);
    await controller.getByLabel('Device name').fill('Notes browser test');
    await controller.getByLabel('One-time invitation').fill(code);
    await controller.getByRole('button',{name:'Request pairing'}).click();
    const pending=await until(()=>service.hostStatus().pairing);
    service.approvePair(pending.id);
    await controller.getByRole('button',{name:'Request shared notes'}).click();
    const req=await until(()=>service.hostStatus().pending.find(r=>r.source==='notes'));
    assert.equal(notes.snapshot().enabled,false);
    service.approveScope(req.id);
    await controller.getByLabel('Text',{exact:true}).fill('Browser notes test');
    await controller.getByLabel('Horizontal position').press('Home');
    await controller.getByLabel('Show notes window').uncheck();
    await controller.getByRole('button',{name:'Apply changes'}).click();
    await until(()=>notes.snapshot().text==='Browser notes test');
    assert.equal(notes.snapshot().x,0);assert.equal(notes.snapshot().visible,false);
    await controller.getByLabel('Show notes window').check();
    await controller.getByRole('button',{name:'Apply changes'}).click();
    await until(()=>notes.snapshot().visible);
    await controller.locator('#approved').getByRole('button',{name:'Stop',exact:true}).click();
    await until(()=>!notes.snapshot().enabled);
    assert.equal(notes.snapshot().text,'');
    await controller.locator('#notes-panel').waitFor({state:'hidden'});
    assert.deepEqual(errors,[]);
    console.log('Notes browser smoke passed: separate approval, form editing, positioning, visibility and revocation.');
  }finally{clearInterval(presence);await browser?.close();await runtime.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
