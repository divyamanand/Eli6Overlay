'use strict';
// Run only on the disposable Windows CI runner against an extracted package.
const assert=require('node:assert/strict');
const { _electron }=require('playwright');
const path=require('node:path');
const fs=require('node:fs/promises');
const os=require('node:os');
const {SettingsStore,empty}=require('../../companion/native/settings');
const {ELECTRON_VERSION}=require('../../companion/runtime');
const exe=process.env.COMPANION_TEST_EXE;
if(process.platform!=='win32'||!exe||!path.isAbsolute(exe))throw new Error('Specify packaged Windows executable');
const launch=()=>_electron.launch({executablePath:exe,args:[]});
(async()=>{
  let desktop;
  const folder=await fs.mkdtemp(path.join(os.tmpdir(),'companion-package-test-'));
  let store,original;
  try{
    desktop=await launch();
    const host=await desktop.firstWindow();
    await host.getByText('Ready',{exact:true}).waitFor();
    const info=await desktop.evaluate(({app})=>({packaged:app.isPackaged,userData:app.getPath('userData'),resource:process.resourcesPath,electronVersion:process.versions.electron}));
    assert.equal(info.packaged,true);
    assert.equal(info.electronVersion,ELECTRON_VERSION);
    assert.equal(await host.locator('#runtime-version').textContent(),'Electron '+ELECTRON_VERSION);
    assert.match(await host.locator('#connection-mode').textContent(),/Local-only HTTP/);
    await fs.access(path.join(info.resource,'companion-audio-recorder','Companion.AudioRecorder.exe'));
    assert.match(await host.getByLabel('Controller address').inputValue(),/^http:\/\/127\.0\.0\.1:/);
    assert.match(await host.locator('#audio-availability').textContent(),/Windows recorder available/);
    await host.getByRole('button',{name:'Copy controller address'}).click();
    assert.equal(await desktop.evaluate(({clipboard})=>clipboard.readText()),await host.getByLabel('Controller address').inputValue());
    await host.getByRole('button',{name:'Create invitation'}).click();
    await host.getByLabel('One-time pairing invitation').waitFor();
    const old=await host.getByLabel('One-time pairing invitation').inputValue();
    await desktop.close();desktop=null;

    // Simulate prior legitimate local selections; use actual on-disk settings
    // and a restart, never an app runtime testing bypass.
    store=new SettingsStore(info.userData);
    try{original=await fs.readFile(store.filename);}catch(error){if(error.code!=='ENOENT')throw error;}
    const model=path.join(folder,'fixture.bin');
    await fs.writeFile(model,'not a real model; never executed');
    await store.save({...empty(),audioFolder:folder,screenFolder:folder,transcriptionTools:{ffmpeg:null,whisper:null,model}});
    desktop=await launch();
    const reopened=await desktop.firstWindow();
    await reopened.getByText('Ready',{exact:true}).waitFor();
    assert.equal(await reopened.getByLabel('Local save folder').inputValue(),folder);
    assert.equal(await reopened.getByLabel('Local screen save folder').inputValue(),folder);
    assert.equal(await reopened.getByLabel('Local model (.bin)').inputValue(),model);
    assert.equal(await reopened.locator('#invite-box').isVisible(),false);
    assert.equal(await reopened.locator('#record-indicator').isVisible(),false);
    assert.equal(await reopened.locator('#screen-live-controls').isVisible(),false);
    const base=await reopened.getByLabel('Controller address').inputValue();
    const rejected=await fetch(base+'/api/controller/claim',{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},body:JSON.stringify({code:old,deviceName:'Expired invitation'})});
    assert.notEqual(rejected.status,200);
    await reopened.getByRole('button',{name:'Clear saved paths'}).click();
    await reopened.waitForFunction(()=>document.querySelector('#recording-folder').value==='');
    assert.equal(await reopened.getByLabel('Local screen save folder').inputValue(),'');
    assert.equal(await reopened.getByLabel('Local model (.bin)').inputValue(),'');
    assert.deepEqual((await store.load()).settings,empty());
    await fs.access(model);
    console.log('Packaged host UI, bundled helper, restart-safe preferences, copy address and invitation reset passed.');
  }finally{
    if(desktop)await desktop.close();
    if(store){
      if(original)await fs.writeFile(store.filename,original);
      else await fs.rm(store.filename,{force:true});
    }
    await fs.rm(folder,{recursive:true,force:true});
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
