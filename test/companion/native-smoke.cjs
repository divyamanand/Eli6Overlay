'use strict';
// Optional Electron smoke test, designed for a desktop-capable Windows runner.
const { _electron }=require('playwright');
const path=require('node:path');
const assert=require('node:assert/strict');
const {ELECTRON_VERSION}=require('../../companion/runtime');

async function until(check,timeout=10000){
  const end=Date.now()+timeout;
  while(Date.now()<end){const value=await check();if(value)return value;await new Promise(r=>setTimeout(r,150));}
  throw new Error('Native state did not converge');
}

(async()=>{
  const packaged=process.env.COMPANION_TEST_EXE;
  const executablePath=packaged||require('electron');
  const desktop=await _electron.launch({executablePath,args:packaged?[]:[path.resolve(__dirname,'../../companion/native')]});
  try{
    assert.equal(await desktop.evaluate(()=>process.versions.electron),ELECTRON_VERSION);
    const host=await desktop.firstWindow();
    await host.getByText('Ready',{exact:true}).waitFor();
    const base=await host.getByLabel('Controller address').inputValue();
    assert.match(base,/^http:\/\/127\.0\.0\.1:/);
    const api=async(route,body={},token=null)=>{
      const res=await fetch(base+route,{method:'POST',headers:{Origin:base,'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},body:JSON.stringify(body)});
      return{status:res.status,value:await res.json()};
    };
    await host.getByRole('button',{name:'Create invitation'}).click();
    await host.getByLabel('One-time pairing invitation').waitFor();
    const code=await host.getByLabel('One-time pairing invitation').inputValue();
    const {value:{data:{token}}}=await api('/api/controller/claim',{code,deviceName:'Native smoke controller'});
    await host.getByRole('button',{name:'Approve device'}).click();
    await until(async()=>{const r=await api('/api/controller/status',{},token);return r.value.data?.state==='paired';});
    // Approval must not start audio. A save folder and a further local
    // Start action are mandatory; no actual hardware is opened on CI.
    const mic=await api('/api/controller/request',{source:'microphone',mode:'record'},token);
    assert.equal(mic.status,200);
    await host.locator('#pending').getByText('Microphone',{exact:true}).waitFor();
    await host.locator('#pending').getByRole('button',{name:'Approve',exact:true}).click();
    await host.locator('#approved').getByText('Microphone',{exact:true}).waitFor();
    assert.equal(await host.locator('#approved').getByRole('button',{name:'Start recording'}).count(),0);
    assert.equal(await host.locator('#record-indicator').isVisible(),false);
    const audioStatus=(await api('/api/controller/status',{},token)).value.data;
    assert.deepEqual(audioStatus.audioRecordings,[]);
    assert.equal(audioStatus.localAudioAvailable,true);
    assert.equal(audioStatus.audioShare,null);
    assert.equal(await host.locator('#share-controls').isVisible(),false);
    assert.equal(await host.getByRole('button',{name:/Share WAV with/}).count(),0);
    assert.equal((await api('/api/controller/audio-download',{id:'not-approved'},token)).status,400);
    await host.locator('#approved').getByRole('button',{name:'Stop',exact:true}).click();
    await host.locator('#approved').getByText('No approved requests.').waitFor();
    // Enabling live listening is a separate local action. The worker must
    // remain unopened while ready; CI never subscribes to a physical device.
    const listen=await api('/api/controller/request',{source:'microphone',mode:'listen'},token);
    await host.locator('#pending').getByText('Microphone',{exact:true}).waitFor();
    await host.locator('#pending').getByRole('button',{name:'Approve',exact:true}).click();
    await host.getByRole('button',{name:'Enable live listening'}).waitFor();
    const listenId=listen.value.data.id;
    assert.equal((await api('/api/controller/audio-live',{id:listenId},token)).status,400);
    await host.getByRole('button',{name:'Enable live listening'}).click();
    await until(async()=> (await host.locator('#record-indicator').textContent()).includes('Microphone LIVE · READY'));
    const liveState=(await api('/api/controller/status',{},token)).value.data;
    assert.equal(liveState.liveAudioAvailable,true);
    assert.deepEqual(liveState.liveAudio,[{id:listenId,source:'microphone',state:'ready'}]);
    await host.locator('#approved').getByRole('button',{name:'Stop',exact:true}).click();
    await host.locator('#approved').getByText('No approved requests.').waitFor();
    assert.equal((await api('/api/controller/audio-live',{id:listenId},token)).status,400);
    // The native UI exposes local tool setup, but cannot start recognition of
    // a non-existent recording or receive any text without explicit sharing.
    assert.equal((await api('/api/controller/status',{},token)).value.data.transcriptAvailable,true);
    await host.getByRole('button',{name:'Choose FFmpeg'}).waitFor();
    await api('/api/controller/request',{source:'microphone',mode:'transcribe'},token);
    await host.locator('#pending').getByText('Microphone',{exact:true}).waitFor();
    await host.locator('#pending').getByRole('button',{name:'Approve',exact:true}).click();
    await host.locator('#approved').getByText('Select local Whisper tools').waitFor();
    assert.equal(await host.getByRole('button',{name:'Transcribe this WAV'}).count(),0);
    assert.equal((await api('/api/controller/status',{},token)).value.data.transcriptShare,null);
    assert.equal((await api('/api/controller/transcript-receive',{id:'none'},token)).status,400);
    assert.equal(await host.locator('#transcript-result').isVisible(),false);
    await host.locator('#approved').getByRole('button',{name:'Stop',exact:true}).click();
    await host.locator('#approved').getByText('No approved requests.').waitFor();
    // Screen approvals do not grant or capture automatically. Prepare is a
    // second local action, followed by a separate user-gesture Start.
    const asked=await api('/api/controller/request',{source:'screen',mode:'preview'},token);
    await host.locator('#pending').getByText('Screen',{exact:true}).waitFor();
    await host.locator('#pending').getByRole('button',{name:'Approve',exact:true}).click();
    await host.getByRole('button',{name:'Prepare live preview'}).waitFor();
    assert.equal((await api('/api/controller/status',{},token)).value.data.screenCapture,null);
    assert.equal(await host.locator('#screen-start').isVisible(),false);
    await host.getByRole('button',{name:'Prepare live preview'}).click();
    await host.getByRole('button',{name:'Start sharing this display'}).waitFor();
    const screenState=(await api('/api/controller/status',{},token)).value.data.screenCapture;
    assert.equal(screenState.state,'armed');
    assert.equal((await api('/api/controller/screen-frame',{id:screenState.id},token)).status,400);
    assert.equal((await api('/api/controller/screen-start',{id:asked.value.data.id},token)).status,404);
    await host.locator('#approved').getByRole('button',{name:'Stop',exact:true}).click();
    await host.locator('#approved').getByText('No approved requests.').waitFor();
    assert.equal(await host.locator('#screen-start').isVisible(),false);
    const before=await api('/api/controller/notes',{text:'not approved'},token);
    assert.equal(before.status,400);
    await api('/api/controller/request',{source:'notes',mode:'edit'},token);
    await host.locator('#pending').getByText('Shared notes',{exact:true}).waitFor();
    const newWindow=desktop.waitForEvent('window');
    await host.locator('#pending').getByRole('button',{name:'Approve',exact:true}).click();
    const note=await newWindow;
    const updated=await api('/api/controller/notes',{text:'<b>Shared note from laptop</b>',x:1,y:1,width:.6,height:.5,opacity:.8},token);
    assert.equal(updated.status,200);
    await note.getByText('<b>Shared note from laptop</b>',{exact:true}).waitFor();
    assert.equal(await note.locator('b').count(),0);
    const nativeState=()=>desktop.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().map(w=>({
      title:w.getTitle(),bounds:w.getBounds(),visible:w.isVisible(),minimized:w.isMinimized(),top:w.isAlwaysOnTop(),
      opacity:w.getOpacity()
    })));
    const windows=await until(async()=>{
      const all=await nativeState(),note=all.find(w=>w.title==='Companion Shared Notes');
      return note?.visible&&Math.abs(note.opacity-.8)<.05?all:null;
    });
    const n=windows.find(w=>w.title==='Companion Shared Notes'),h=windows.find(w=>w.title.startsWith('Companion Host'));
    assert.ok(n.top&&h.top&&h.visible);
    const a=n.bounds,b=h.bounds;
    assert.ok(a.x+a.width<=b.x||b.x+b.width<=a.x||a.y+a.height<=b.y||b.y+b.height<=a.y,'notes must not obscure host controls');
    assert.equal((await api('/api/controller/notes',{visible:false},token)).status,200);
    await until(async()=>(await nativeState()).some(w=>w.title==='Companion Shared Notes'&&w.minimized));
    assert.equal((await api('/api/controller/notes',{visible:true},token)).status,200);
    await until(async()=>(await nativeState()).some(w=>w.title==='Companion Shared Notes'&&w.visible&&!w.minimized));
    await host.getByRole('button',{name:'Stop all & disconnect'}).click();
    await until(async()=>!(await nativeState()).some(w=>w.title==='Companion Shared Notes'));
    assert.equal((await api('/api/controller/notes',{visible:true},token)).status,400);
    console.log('Native smoke passed: host-only approval, remote notes, literal text, size/opacity/topmost, minimize/restore, non-overlap and revocation.');
  }finally{await desktop.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
