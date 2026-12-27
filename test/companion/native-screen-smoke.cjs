'use strict';
// Windows CI integration: local Playwright clicks exercise the real display
// media permission handler, Electron/Chromium capture and encoder. A synthetic
// test window covers the CI desktop behind visible host controls. No captured
// content is uploaded, printed, or retained after this ephemeral test.
const {_electron}=require('playwright');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const assert=require('node:assert/strict');
const {ELECTRON_VERSION}=require('../../companion/runtime');

async function until(check,timeout=15000){
  const deadline=Date.now()+timeout;
  while(Date.now()<deadline){const value=await check();if(value)return value;await new Promise(r=>setTimeout(r,150));}
  throw new Error('Windows screen integration state did not converge');
}

(async()=>{
  assert.equal(process.platform,'win32','Windows display integration requires Windows');
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'companion-native-screen-'));
  let desktop;
  try{
    const packaged=process.env.COMPANION_TEST_EXE;
    desktop=await _electron.launch({executablePath:packaged||require('electron'),args:packaged?[]:[path.resolve(__dirname,'../../companion/native')]});
    assert.equal(await desktop.evaluate(()=>process.versions.electron),ELECTRON_VERSION);
    const host=await desktop.firstWindow();host.on('console',message=>{if(message.text().startsWith('Companion screen capture:'))console.log(message.text());});await host.getByText('Ready',{exact:true}).waitFor();
    // Only the native folder chooser is stubbed to pick this isolated temporary
    // destination. Capture permissions, source matching, data and UI use the
    // actual production path.
    await desktop.evaluate(async({BrowserWindow,screen,dialog},root)=>{
      dialog.showOpenDialog=async()=>({canceled:false,filePaths:[root]});
      const area=screen.getPrimaryDisplay().workArea;
      const backdrop=new BrowserWindow({x:area.x,y:area.y,width:area.width,height:area.height,
        show:false,frame:false,focusable:false,skipTaskbar:true,backgroundColor:'#1d609d',
        webPreferences:{sandbox:true,nodeIntegration:false,contextIsolation:true}});
      await backdrop.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent('<!doctype html><body style="background:#1d609d;color:#fff;font:40px sans-serif;padding:40px"><h1>Synthetic screen test</h1><p>Blue test pattern</p></body>'));
      backdrop.showInactive();
    },root);
    // Before approval, even a display API call from the trusted renderer
    // cannot acquire a track. No screen source grant is attempted by CI
    // until the explicitly approved synthetic test.
    const denied=await host.evaluate(async()=>{
      try{const stream=await navigator.mediaDevices.getDisplayMedia({video:true,audio:false});stream.getTracks().forEach(t=>t.stop());return false;}
      catch{return true;}
    });
    assert.equal(denied,true,'Unapproved display permission was granted');
    const base=await host.getByLabel('Controller address').inputValue();
    const api=(route,body={},auth=null)=>fetch(base+'/api/controller/'+route,{method:'POST',headers:{Origin:base,'Content-Type':'application/json',...(auth?{Authorization:'Bearer '+auth}:{})},body:JSON.stringify(body)});
    await host.getByRole('button',{name:'Choose screen folder'}).click();
    await until(async()=>!!(await host.getByLabel('Local screen save folder').inputValue()));
    await host.getByRole('button',{name:'Create invitation'}).click();
    const code=await host.getByLabel('One-time pairing invitation').inputValue();
    const claim=await api('claim',{code,deviceName:'Native synthetic screen controller'});
    assert.equal(claim.status,200);
    const token=(await claim.json()).data.token;
    await host.getByRole('button',{name:'Approve device'}).click();
    const status=async()=>{const response=await api('status',{},token);assert.equal(response.status,200);return(await response.json()).data;};
    await until(async()=>(await status()).state==='paired');
    const prepare=async(mode,label)=>{
      assert.equal((await api('request',{source:'screen',mode},token)).status,200);
      await host.locator('#pending').getByRole('button',{name:'Approve',exact:true}).click();
      await host.getByRole('button',{name:label}).click();
      const armed=(await status()).screenCapture;
      assert.equal(armed.state,'armed');
      assert.equal((await api('screen-frame',{id:armed.id},token)).status,400);
      await host.getByRole('button',{name:'Start sharing this display'}).click();
      return armed;
    };
    const awaitState=async(check)=>{
      try{return await until(check);}catch(e){throw new Error(e.message+'; visible host status: '+await host.locator('#feedback').textContent());}
    };
    const preview=await prepare('preview','Prepare live preview');
    await awaitState(async()=>(await status()).screenCapture?.frameReady===true);
    const response=await api('screen-frame',{id:preview.id},token);
    assert.equal(response.status,200);
    const data=Buffer.from(await response.arrayBuffer());
    assert.equal(data[0],255);assert.equal(data[1],216);assert.ok(data.length>100);
    assert.equal(await host.locator('#screen-live-label').isVisible(),true);
    assert.equal((await api('cancel',{id:preview.scopeId},token)).status,200);
    await awaitState(async()=>!(await status()).screenCapture);
    assert.equal((await api('screen-frame',{id:preview.id},token)).status,400);
    await prepare('screenshot','Prepare screenshot');
    const shot=await awaitState(async()=>{
      const folder=path.join(root,'Screenshots');
      const files=await fs.readdir(folder).catch(()=>[]);
      return files.length===1&&await fs.stat(path.join(folder,files[0])).then(s=>s.size>100)?path.join(folder,files[0]):null;
    });
    await host.getByRole('button',{name:/Share screen file with/}).waitFor();
    assert.equal((await status()).screenShare,null);
    await host.getByRole('button',{name:/Share screen file with/}).click();
    const offered=(await status()).screenShare;
    const fetched=await api('screen-download',{id:offered.id},token);
    assert.equal(fetched.status,200);assert.deepEqual(Buffer.from(await fetched.arrayBuffer()),await fs.readFile(shot));
    await host.getByRole('button',{name:'Revoke screen file share'}).click();
    await awaitState(async()=>!(await status()).screenShare);
    const video=await prepare('record','Prepare video recording');
    await awaitState(async()=>(await status()).screenCapture?.state==='active');
    await host.getByRole('button',{name:'Finish video & save'}).waitFor();
    await new Promise(r=>setTimeout(r,2000));
    assert.equal((await api('screen-finish',{id:video.id},token)).status,200);
    const output=await awaitState(async()=>{
      const folder=path.join(root,'Videos'),files=await fs.readdir(folder).catch(()=>[]);
      return files.length===1&&await fs.stat(path.join(folder,files[0])).then(s=>s.size>100)?path.join(folder,files[0]):null;
    });
    const webm=await fs.readFile(output);
    assert.deepEqual(webm.subarray(0,4),Buffer.from([0x1a,0x45,0xdf,0xa3]));
    assert.equal((await status()).screenShare,null);
    await host.getByRole('button',{name:/Share screen file with/}).waitFor();
    console.log('Actual Windows display capture passed: preview JPEG, one saved screenshot, real WebM encoder, consent, remote finish and local file export.');
  }finally{
    if(desktop)await desktop.close();
    await fs.rm(root,{recursive:true,force:true});
  }
})().catch(error=>{console.error(error.message);process.exitCode=1;});
