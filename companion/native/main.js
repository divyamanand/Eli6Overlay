'use strict';

const { app, BrowserWindow, ipcMain, screen, session, powerMonitor, dialog, clipboard, desktopCapturer, shell }=require('electron');
const path=require('node:path');
const fs=require('node:fs');
const fsp=require('node:fs/promises');
const {performance}=require('node:perf_hooks');
const { fileURLToPath }=require('node:url');
const { configFromArgs }=require('../serve');
const { startCompanion }=require('../server');
const { PairingService }=require('../pairing');
const { SharedNotes,notesBounds }=require('../notes');
const { nativeArgs }=require('./args');
const { AudioRecordings,helperPath }=require('../audio');
const { AudioExports }=require('../audio-exports');
const { LiveAudio }=require('../live-audio');
const { OfflineTranscriptions }=require('../transcription');
const { TranscriptShares }=require('../transcript-shares');
const { ScreenCapture,ScreenFiles,modeLabel }=require('../screen-capture');
const { DisplayPermission }=require('./display-permission');
const { SettingsStore,empty,localPath }=require('./settings');
const {assertRuntime}=require('../runtime');
const {connectionDetails,currentPrivateInterfaces}=require('./connection-details');

app.setName('Companion Host');

const hostHtml=path.join(__dirname,'host.html'),notesHtml=path.join(__dirname,'notes.html');
const notes=new SharedNotes();
const audioAvailable=process.platform==='win32'&&fs.existsSync(helperPath);
const service=new PairingService({notes,audioStatus:audioAvailable?()=>recordings.snapshot().active:null});
let audioFolder=null,screenFolder=null,rendererSeen=-Infinity;
const screenAvailable=process.platform==='win32';
const transcriptionTools={ffmpeg:null,whisper:null,model:null};
let settingsStore=null,connectionInfo=null;
async function saveSettings(){
  await settingsStore.save({version:1,audioFolder,screenFolder,transcriptionTools});
}
function applySettings(settings){audioFolder=settings.audioFolder;screenFolder=settings.screenFolder;Object.assign(transcriptionTools,settings.transcriptionTools);}
const recordings=new AudioRecordings({
  isAllowed:(id,source)=>audioAvailable&&hostVisible()&&performance.now()-rendererSeen<2000&&
    service.hostStatus().approved.some(r=>r.id===id&&r.source===source&&r.mode==='record')&&!liveAudio.hasSource(source)&&!transcriptions.snapshot().active,
  onChange:refreshTitle,
  onFinish:id=>service.stopScope(id),
});
const audioExports=new AudioExports({
  getRecording:id=>recordings.getSavedRecording(id),
  getControllerId:()=>audioAvailable&&hostVisible()&&performance.now()-rendererSeen<2000?service.hostStatus().controller?.id??null:null,
  onChange:refreshTitle,
});
const liveAudio=new LiveAudio({
  isAllowed:(id,source,controllerId)=>{
    if(!audioAvailable||!hostVisible()||performance.now()-rendererSeen>=2000)return false;
    const status=service.hostStatus();
    return status.controller?.id===controllerId&&status.approved.some(r=>r.id===id&&r.source===source&&r.mode==='listen')&&
      !recordings.snapshot().active.some(r=>r.source===source)&&!transcriptions.snapshot().active;
  },
  onChange:refreshTitle,
  onFinish:(id,reason)=>{service.stopScope(id);if(reason)notice=reason;},
});
const transcriptions=new OfflineTranscriptions({
  getRecording:id=>recordings.getSavedRecording(id),
  isAllowed:(scopeId,source,controllerId)=>{
    if(!audioAvailable||!hostVisible()||performance.now()-rendererSeen>=2000||recordings.snapshot().active.length||liveAudio.hostStatus().length)return false;
    const status=service.hostStatus();
    return status.controller?.id===controllerId&&status.approved.some(r=>r.id===scopeId&&r.source===source&&r.mode==='transcribe');
  },
  onChange:refreshTitle,
  onFinish:(id,error)=>{service.stopScope(id);notice=error||'Offline transcript ready for local review.';},
});
const transcriptShares=new TranscriptShares({
  getResult:id=>transcriptions.getResult(id),
  getControllerId:()=>audioAvailable&&hostVisible()&&performance.now()-rendererSeen<2000?service.hostStatus().controller?.id??null:null,
  onChange:refreshTitle,
});
function currentDisplay(){
  if(!hostVisible())return null;
  try{return String(screen.getDisplayMatching(host.getBounds()).id);}catch{return null;}
}
const screenFiles=new ScreenFiles({
  getControllerId:()=>screenAvailable&&hostVisible()&&performance.now()-rendererSeen<2000?service.hostStatus().controller?.id??null:null,
  onChange:refreshTitle,
});
const displayPermission=new DisplayPermission();
const screenCapture=new ScreenCapture({
  isAllowed:(scopeId,mode,controllerId,displayId)=>{
    if(!screenAvailable||currentDisplay()!==displayId||performance.now()-rendererSeen>=2000||transcriptions.snapshot().active)return false;
    const state=service.hostStatus();
    return state.controller?.id===controllerId&&state.approved.some(r=>r.id===scopeId&&r.source==='screen'&&r.mode===mode);
  },
  save:async selection=>{
    try{const file=await screenFiles.save(selection);notice='Saved screen file to '+file.filename;return file;}catch(error){notice='Could not save the screen file: '+error.message;throw error;}
  },
  onFinishRequest:id=>{
    if(host&&!host.isDestroyed()&&!host.webContents.isDestroyed())host.webContents.send('companion:screen-finish',id);
  },
  onStop:({id,scopeId,reason})=>{
    displayPermission.revoke(id);service.stopScope(scopeId);notice=reason;
    if(host&&!host.isDestroyed()&&!host.webContents.isDestroyed())host.webContents.send('companion:screen-stop',id);
  },
  onChange:refreshTitle,
});
function refreshTitle(){
  if(host&&!host.isDestroyed()){
    const active=recordings.snapshot().active;
    const labels=active.map(r=>(r.source==='microphone'?'Mic':'System audio')+' '+r.state);
    for(const r of liveAudio.hostStatus())labels.push((r.source==='microphone'?'Mic':'System audio')+' live '+r.state);
    const transcription=transcriptions.snapshot().active;
    if(transcription)labels.push('Offline transcription '+transcription.state);
    const transcript=transcriptShares.hostStatus();
    if(transcript&&transcript.state==='ready')labels.push('Transcript share ready');
    const share=audioExports.hostStatus();
    if(share&&share.state!=='sent')labels.push('Audio share '+share.state);
    const screenState=screenCapture.hostStatus();
    if(screenState)labels.push('Screen '+modeLabel(screenState.mode)+' '+screenState.state);
    if(screenFiles.hostStatus()?.state==='ready')labels.push('Screen file share ready');
    host.setTitle('Companion Host – '+(labels.join(' / ')||'Local sharing controls'));
  }
}
let runtime=null,host=null,noteWindow=null,hostReady=false,closing=false,locked=false,suspended=false,timer=null,lastApplied=null,notice='';
const prefs=preload=>({preload:path.join(__dirname,preload),contextIsolation:true,nodeIntegration:false,sandbox:true,webSecurity:true,devTools:false});

function lockWindow(win){
  win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  win.webContents.on('will-navigate',e=>e.preventDefault());
  win.webContents.on('will-attach-webview',e=>e.preventDefault());
}
function hostVisible(){
  if(!hostReady||!host||host.isDestroyed()||!host.isVisible()||host.isMinimized()||!host.isAlwaysOnTop()||closing||locked||suspended)return false;
  try{
    const b=host.getBounds();
    return screen.getAllDisplays().some(({workArea:a})=>b.x>=a.x&&b.y>=a.y&&b.x+b.width<=a.x+a.width&&b.y+b.height<=a.y+a.height);
  }catch{return false;}
}
function refreshPresence(){return service.hostPresence(!!hostVisible());}
function discardNoteWindow(){
  const win=noteWindow;noteWindow=null;lastApplied=null;
  if(win&&!win.isDestroyed())win.destroy();
}
function revokeNotes(message=''){
  service.revokeNotes();
  discardNoteWindow();
  if(message)notice=message;
}
function revokeAll(message=''){
  service.hostPresence(false);
  recordings.stopAll();
  liveAudio.stopAll();
  transcriptions.stopAll();
  transcriptShares.revoke();
  audioExports.revoke();
  screenCapture.stop();screenFiles.revoke();
  discardNoteWindow();
  if(message)notice=message;
}

function createNoteWindow(){
  const win=new BrowserWindow({
    title:'Companion Shared Notes',width:400,height:300,show:false,alwaysOnTop:true,
    frame:true,transparent:false,skipTaskbar:false,resizable:false,movable:false,
    minimizable:true,maximizable:false,fullscreenable:false,backgroundColor:'#ffffff',
    autoHideMenuBar:true,webPreferences:prefs('notes-preload.js')
  });
  noteWindow=win;
  lockWindow(win);
  win.on('close',e=>{if(!closing&&noteWindow===win){e.preventDefault();revokeNotes('Shared notes stopped locally.');}});
  win.on('minimize',()=>{if(noteWindow===win&&notes.snapshot().visible)revokeNotes('Shared notes stopped locally.');});
  win.on('restore',()=>{
    if(noteWindow===win){
      const current=notes.snapshot();
      if(!current.enabled){discardNoteWindow();return;}
      if(!current.visible){
        // This is a local, explicit restore through the taskbar.
        try{notes.update({visible:true});}catch{revokeNotes('Shared notes stopped.');}
      }
    }
  });
  win.on('closed',()=>{if(noteWindow===win){noteWindow=null;lastApplied=null;if(!closing)service.revokeNotes();}});
  win.webContents.on('render-process-gone',()=>{if(noteWindow===win)revokeNotes('Shared notes renderer stopped.');});
  win.webContents.once('did-finish-load',()=>{if(noteWindow===win){lastApplied=null;syncNotes();}});
  win.loadFile(notesHtml).catch(()=>{if(noteWindow===win)revokeNotes('Unable to open shared notes.');});
}

function syncNotes(){
  const current=notes.snapshot();
  if(!hostVisible()||!current.enabled){discardNoteWindow();return;}
  if(!current.visible&&!noteWindow)return;
  if(!noteWindow)createNoteWindow();
  const win=noteWindow;
  if(!win||win.isDestroyed()||win.webContents.isLoadingMainFrame())return;
  const bounds=notesBounds(screen.getPrimaryDisplay().workArea,host.getBounds(),current);
  if(!bounds){revokeNotes('Not enough room to keep host controls and shared notes visible separately.');return;}
  const signature=JSON.stringify({revision:current.revision,bounds});
  if(lastApplied!==signature){
    win.setBounds(bounds,false);
    if(process.platform==='win32'||process.platform==='darwin')win.setOpacity(current.opacity);
    win.webContents.send('companion:note-content',{text:current.text});
    lastApplied=signature;
  }
  if(current.visible){
    if(win.isMinimized())win.restore();
    if(!win.isVisible())win.showInactive();
  }else if(win.isVisible()&&!win.isMinimized())win.minimize();
}

async function localAction(action,body={}){
  if(!body||typeof body!=='object'||Array.isArray(body))throw new Error('Invalid host action');
  const visible=hostVisible();
  if(!visible&&action!=='revoke')throw new Error('Host approval controls must be visible');
  refreshPresence();
  let result;
  switch(action){
    case 'status':break;
    case 'open-setup-guide':{
      const guide=app.isPackaged?path.join(process.resourcesPath,'..','SETUP.md'):path.join(__dirname,'..','..','docs','companion-windows-preview.md');
      const error=await shell.openPath(guide);
      if(error)throw new Error('Open the setup guide manually at '+guide);
      notice='Setup guide opened locally.';break;
    }
    case 'copy-controller-url':
      clipboard.writeText(runtime.controllerUrl);notice='Controller address copied.';break;
    case 'reset-preferences':{
      if(recordings.snapshot().active.length||liveAudio.hostStatus().length||transcriptions.snapshot().active||screenCapture.hostStatus()||screenFiles.snapshot().saving)throw new Error('Stop capture and transcription before clearing preferences');
      await settingsStore.save(empty());applySettings(empty());notice='Local path preferences cleared. Saved media was not deleted.';break;
    }
    case 'invite':result=service.issueInvite();notice='';break;
    case 'approve-pair':service.approvePair(body.id);notice='';break;
    case 'deny-pair':service.denyPair(body.id);break;
    case 'approve-scope':{
      const request=service.hostStatus().pending.find(r=>r.id===body.id);
      if(request?.source==='notes'&&!notesBounds(screen.getPrimaryDisplay().workArea,host.getBounds(),{width:0.65,height:0.5,x:1,y:0})){
        throw new Error('Not enough display space for shared notes and local host controls');
      }
      service.approveScope(body.id);notice='';break;
    }
    case 'deny-scope':service.denyScope(body.id);break;
    case 'stop-scope':service.stopScope(body.id);recordings.stop(body.id);liveAudio.stop(body.id);transcriptions.stop(body.id);screenCapture.stop(body.id);break;
    case 'revoke':service.revoke();recordings.stopAll();liveAudio.stopAll();transcriptions.stopAll();transcriptShares.revoke();audioExports.revoke();screenCapture.stop();screenFiles.revoke();notice='Disconnected. All requests revoked.';break;
    case 'choose-screen-folder':{
      if(!screenAvailable||screenCapture.hostStatus()||recordings.snapshot().active.length||liveAudio.hostStatus().length||transcriptions.snapshot().active||screenFiles.snapshot().saving)throw new Error('Stop current capture before choosing a screen file folder');
      const selected=await dialog.showOpenDialog(host,{title:'Choose local screenshot and video folder',properties:['openDirectory','createDirectory']});
      if(!selected.canceled&&selected.filePaths.length===1&&hostVisible()){
        if(!localPath(selected.filePaths[0]))throw new Error('Choose a local absolute path');
        screenFolder=selected.filePaths[0];await saveSettings();
      }
      break;
    }
    case 'arm-screen':{
      if(!screenAvailable||screenFiles.snapshot().saving)throw new Error('Screen capture unavailable or saving');
      const scope=service.hostStatus().approved.find(r=>r.id===body.id&&r.source==='screen');
      if(!scope)throw new Error('Approve the individual screen request first');
      screenCapture.arm({scopeId:scope.id,mode:scope.mode,controllerId:body.controllerId,displayId:currentDisplay(),root:screenFolder});
      notice='Ready for a second local Start action on the display containing these controls.';
      break;
    }
    case 'offer-screen':screenFiles.offer(body.id,body.controllerId);notice='One-time screen file share approved.';break;
    case 'revoke-screen':screenFiles.revoke(body.id);notice='Screen file share revoked.';break;
    case 'choose-recording-folder':{
      if(!audioAvailable||recordings.snapshot().active.length||liveAudio.hostStatus().length||transcriptions.snapshot().active||screenCapture.hostStatus())throw new Error('Folder selection unavailable during capture, transcription or without the Windows recorder');
      const selected=await dialog.showOpenDialog(host,{title:'Choose a local audio recording folder',properties:['openDirectory','createDirectory']});
      if(!selected.canceled&&selected.filePaths.length===1&&hostVisible()){
        if(!localPath(selected.filePaths[0]))throw new Error('Choose a local absolute path');
        audioFolder=selected.filePaths[0];await saveSettings();
      }
      break;
    }
    case 'offer-audio':{
      if(!audioAvailable)throw new Error('Windows recorder is unavailable');
      audioExports.offer(body.id,body.controllerId);
      notice='One-time audio share approved for the currently paired device.';
      break;
    }
    case 'revoke-audio':audioExports.revoke(body.id);notice='Audio share revoked.';break;
    case 'choose-transcription-tool':{
      if(!audioAvailable||transcriptions.snapshot().active||recordings.snapshot().active.length||liveAudio.hostStatus().length||screenCapture.hostStatus())
        throw new Error('Stop capture or transcription before configuring local tools');
      const kind=body.kind;
      if(!Object.hasOwn(transcriptionTools,kind))throw new Error('Unknown local transcription tool');
      const selected=await dialog.showOpenDialog(host,{title:kind==='model'?'Select local Whisper model':'Select trusted local '+kind+' executable',
        properties:['openFile'],filters:kind==='model'?[{name:'Whisper model',extensions:['bin']}]:[{name:'Executable',extensions:['exe']}]});
      if(!selected.canceled&&selected.filePaths.length===1&&hostVisible()){
        if(!localPath(selected.filePaths[0]))throw new Error('Choose a local absolute path');
        transcriptionTools[kind]=selected.filePaths[0];await saveSettings();
      }
      break;
    }
    case 'start-transcription':{
      if(!Object.values(transcriptionTools).every(Boolean))throw new Error('Choose FFmpeg, whisper-cli and a local model first');
      if(recordings.snapshot().active.length||liveAudio.hostStatus().length||screenCapture.hostStatus())throw new Error('Stop capture before offline transcription');
      transcriptions.start({recordingId:body.recordingId,scopeId:body.id,controllerId:body.controllerId,language:body.language,tools:{...transcriptionTools}});
      notice='Processing the selected WAV locally; no transcript is shared automatically.';
      break;
    }
    case 'offer-transcript':{
      transcriptShares.offer(body.id,body.controllerId);notice='One-time transcript share approved.';break;
    }
    case 'revoke-transcript':transcriptShares.revoke(body.id);notice='Transcript share revoked.';break;
    case 'discard-transcript':{
      if(transcriptShares.hostStatus()?.resultId===body.id)transcriptShares.revoke();
      transcriptions.discard(body.id);notice='Local in-memory transcript discarded.';break;
    }
    case 'copy-transcript':{
      const result=transcriptions.getResult(body.id);
      if(!result)throw new Error('The transcript is no longer available');
      clipboard.writeText(result.text);notice='Transcript copied locally.';break;
    }
    case 'save-transcript':{
      if(transcriptions.snapshot().active||recordings.snapshot().active.length||liveAudio.hostStatus().length||screenCapture.hostStatus())throw new Error('Stop capture or transcription before choosing a save destination');
      if(!transcriptions.getResult(body.id))throw new Error('The transcript is no longer available');
      const selected=await dialog.showSaveDialog(host,{title:'Save reviewed transcript',defaultPath:'transcript.txt',filters:[{name:'Text file',extensions:['txt']}]});
      if(selected.canceled)break;
      const result=transcriptions.getResult(body.id);
      if(!result||!hostVisible()||!selected.filePath||path.extname(selected.filePath).toLowerCase()!=='.txt')throw new Error('Choose a local .txt destination');
      await fsp.writeFile(selected.filePath,result.text+'\n',{flag:'wx',mode:0o600});
      notice='Saved transcript to '+selected.filePath;break;
    }
    case 'enable-live':{
      const scope=service.hostStatus().approved.find(r=>r.id===body.id&&r.mode==='listen'&&['microphone','system-audio'].includes(r.source));
      if(!scope)throw new Error('Live audio needs a separate approved listen request');
      liveAudio.arm({id:scope.id,source:scope.source,controllerId:body.controllerId});
      notice='Live audio enabled for the paired device. Waiting for its Listen action.';
      break;
    }
    case 'start-recording':{
      if(!audioAvailable||!audioFolder)throw new Error('Build the Windows recorder and choose a local folder first');
      const scope=service.hostStatus().approved.find(r=>r.id===body.id&&r.mode==='record'&&['microphone','system-audio'].includes(r.source));
      if(!scope)throw new Error('Audio recording needs a separate approved request');
      if(transcriptions.snapshot().active)throw new Error('Stop offline transcription before starting capture');
      if(liveAudio.hasSource(scope.source))throw new Error('Stop live listening on this source before recording');
      await recordings.start({id:scope.id,source:scope.source,root:audioFolder});
      break;
    }
    default:throw new Error('Unknown host action');
  }
  syncNotes();recordings.reconcile();audioExports.reconcile();liveAudio.reconcile();transcriptions.reconcile();transcriptShares.reconcile();screenCapture.reconcile();screenFiles.reconcile();
  return{state:service.hostStatus(),screen:{available:screenAvailable,folder:screenFolder,active:screenCapture.hostStatus(),...screenFiles.snapshot()},audio:{available:audioAvailable,folder:audioFolder,...recordings.snapshot(),share:audioExports.hostStatus(),live:liveAudio.hostStatus()},transcription:{available:audioAvailable,tools:{...transcriptionTools},...transcriptions.snapshot(),share:transcriptShares.hostStatus()},controllerUrl:runtime.controllerUrl,connection:connectionInfo,electronVersion:process.versions.electron,settingsFile:settingsStore.filename,notice,result};
}
function trustedSender(event){
  if(!host||host.isDestroyed()||event.sender!==host.webContents||!event.senderFrame||event.senderFrame.parent!==null)return false;
  try{return path.resolve(fileURLToPath(event.senderFrame.url))===path.resolve(hostHtml);}catch{return false;}
}

function trustedScreenFrame(frame){
  if(!host||host.isDestroyed()||!frame)return false;
  const main=host.webContents.mainFrame;
  return frame.processId===main.processId&&frame.routingId===main.routingId&&trustedSender({sender:host.webContents,senderFrame:frame});
}
function screenPermission(contents,permission,details){
  if(!screenAvailable||!host||host.isDestroyed()||contents!==host.webContents||details?.isMainFrame!==true||!trustedScreenFrame(contents.mainFrame))return false;
  try{if(path.resolve(fileURLToPath(details.requestingUrl))!==path.resolve(hostHtml))return false;}catch{return false;}
  const active=screenCapture.hostStatus();
  return active?.state==='armed'&&displayPermission.request(active.id,permission,details);
}
async function grantScreen(request,callback){
  let reservation=null;
  try{
    if(!screenAvailable||!trustedScreenFrame(request.frame))throw new Error('Untrusted display request');
    if(!request.userGesture)throw new Error('A direct local Start gesture is required');
    if(!request.videoRequested||request.audioRequested)throw new Error('Display video only is permitted');
    const armed=screenCapture.hostStatus();
    if(armed?.state!=='armed'||!displayPermission.take(armed.id))throw new Error('No current one-use local display permission');
    reservation=screenCapture.reserve(armed.id);
    // Enumerate source identifiers only; no other monitor thumbnails.
    const sources=await desktopCapturer.getSources({types:['screen'],thumbnailSize:{width:0,height:0},fetchWindowIcons:false});
    const matching=sources.filter(s=>s.display_id===reservation.displayId);
    const active=screenCapture.hostStatus();
    if(matching.length!==1)throw new Error('Selected display could not be identified');
    if(active?.id!==reservation.id||active.state!=='starting'||!trustedScreenFrame(request.frame))throw new Error('Display approval changed');
    callback({video:matching[0]});
  }catch(error){
    if(trustedScreenFrame(request.frame)){
      const active=screenCapture.hostStatus();
      if(active&&(!reservation||active.id===reservation.id))screenCapture.stop(active.scopeId,'Display capture denied: '+error.message);
    }
    callback({});
  }
}
async function screenAction(action,body){
  if(!body||typeof body!=='object'||Array.isArray(body)||typeof body.id!=='string')throw new Error('Invalid local screen action');
  const state=screenCapture.hostStatus();
  if(!state||state.id!==body.id)throw new Error('Screen approval ended');
  switch(action){
    case 'begin':{
      if(state.state!=='armed')throw new Error('Prepare a display action first');
      displayPermission.begin(state.id);return true;
    }
    case 'activate':return screenCapture.activate(body.id);
    case 'frame':return screenCapture.publish(body.id,body.data);
    case 'complete':return await screenCapture.complete(body.id,body.data);
    case 'stop':{
      const reason=typeof body.reason==='string'?body.reason.replace(/[\x00-\x1f\x7f]/g,' ').slice(0,240):'Screen capture stopped.';
      return screenCapture.stop(state.scopeId,reason);
    }
    default:throw new Error('Unknown local screen action');
  }
}
async function start(){
  assertRuntime(process.versions.electron);
  settingsStore=new SettingsStore(app.getPath('userData'));
  const loaded=await settingsStore.load();
  applySettings(loaded.settings);notice=loaded.warning;
  const config=await configFromArgs(nativeArgs(process.argv,app.getAppPath(),app.isPackaged));
  if(config.help)throw new Error('Use companion/serve.js --help for the transport options.');
  session.defaultSession.setPermissionRequestHandler((contents,permission,callback,details)=>callback(screenPermission(contents,permission,details)));
  // A read-only permission check must never consume the one-use request.
  session.defaultSession.setPermissionCheckHandler(()=>false);
  session.defaultSession.setDisplayMediaRequestHandler(grantScreen);
  runtime=await startCompanion({...config,hostHttp:false,service,audioExports:audioAvailable?audioExports:null,liveAudio:audioAvailable?liveAudio:null,transcriptShares:audioAvailable?transcriptShares:null,screenCapture:screenAvailable?screenCapture:null,screenFiles:screenAvailable?screenFiles:null});
  connectionInfo=connectionDetails(runtime.controllerUrl,config.controllerTls,currentPrivateInterfaces());
  const area=screen.getPrimaryDisplay().workArea;
  host=new BrowserWindow({
    title:'Companion Host – Local sharing controls',x:area.x+8,y:area.y+8,
    width:Math.min(440,area.width-16),height:Math.min(680,area.height-16),
    minWidth:340,minHeight:360,show:false,alwaysOnTop:true,skipTaskbar:false,
    frame:true,transparent:false,autoHideMenuBar:true,backgroundColor:'#f3f6f2',
    webPreferences:prefs('host-preload.js')
  });
  lockWindow(host);
  ipcMain.handle('companion:host', async(event,action,body)=>{
    if(!trustedSender(event))return{ok:false,error:'Host action denied'};
    rendererSeen=performance.now();
    try{return{ok:true,...await localAction(action,body)};}catch(error){return{ok:false,error:error.message};}
  });
  ipcMain.handle('companion:screen',async(event,action,body)=>{
    if(!trustedSender(event))return{ok:false,error:'Local screen action denied'};
    try{return{ok:true,data:await screenAction(action,body)};}catch(error){return{ok:false,error:error.message};}
  });
  screen.on('display-removed',()=>screenCapture.stop(null,'Display disconnected.'));
  screen.on('display-metrics-changed',()=>screenCapture.stop(null,'Display configuration changed.'));
  host.on('move',()=>{if(!hostVisible())revokeAll('Host controls moved outside the visible work area.');});
  host.on('resize',()=>{if(!hostVisible())revokeAll('Host controls moved outside the visible work area.');});
  powerMonitor.on('lock-screen',()=>{locked=true;revokeAll('Screen locked; session revoked.');});
  powerMonitor.on('unlock-screen',()=>{locked=false;});
  powerMonitor.on('suspend',()=>{suspended=true;revokeAll('System suspended; session revoked.');});
  powerMonitor.on('resume',()=>{suspended=false;});
  host.on('minimize',()=>revokeAll('Host minimized; session revoked.'));
  host.on('hide',()=>revokeAll('Host hidden; session revoked.'));
  host.on('restore',()=>refreshPresence());
  host.on('show',()=>refreshPresence());
  host.on('close',()=>{hostReady=false;revokeAll();});
  host.on('closed',()=>{host=null;app.quit();});
  host.on('unresponsive',()=>revokeAll('Host controls stopped responding; session revoked.'));
  host.webContents.on('render-process-gone',()=>{hostReady=false;revokeAll();app.quit();});
  host.webContents.on('did-start-loading',()=>{hostReady=false;revokeAll();});
  await host.loadFile(hostHtml);
  hostReady=true;host.show();refreshPresence();
  timer=setInterval(()=>{
    try{refreshPresence();syncNotes();recordings.reconcile();audioExports.reconcile();liveAudio.reconcile();transcriptions.reconcile();transcriptShares.reconcile();screenCapture.reconcile();screenFiles.reconcile();}
    catch{revokeAll('Host controls could not be verified; session revoked.');}
  },250);
}

app.on('before-quit',event=>{
  if(closing)return;
  event.preventDefault();closing=true;
  if(timer)clearInterval(timer);
  revokeAll();
  ipcMain.removeHandler('companion:host');ipcMain.removeHandler('companion:screen');
  Promise.allSettled([recordings.stopAll(),liveAudio.stopAll(),transcriptions.stopAll(),Promise.resolve(runtime?.close())]).finally(()=>app.quit());
});
app.whenReady().then(start).catch(async error=>{
  console.error('Companion could not start: '+error.message);
  // Never keep a listener open behind an error dialog.
  revokeAll();
  try{await runtime?.close();}catch{}
  runtime=null;
  if(app.isPackaged)dialog.showErrorBox('Companion Host could not start',error.message);
  app.quit();
});
