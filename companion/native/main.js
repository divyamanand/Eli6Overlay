'use strict';

const { app, BrowserWindow, ipcMain, screen, session, powerMonitor }=require('electron');
const path=require('node:path');
const { fileURLToPath }=require('node:url');
const { configFromArgs }=require('../serve');
const { startCompanion }=require('../server');
const { PairingService }=require('../pairing');
const { SharedNotes,notesBounds }=require('../notes');
const { nativeArgs }=require('./args');

app.setName('Companion Host');

const hostHtml=path.join(__dirname,'host.html'),notesHtml=path.join(__dirname,'notes.html');
const notes=new SharedNotes(),service=new PairingService({notes});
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

function localAction(action,body={}){
  if(!body||typeof body!=='object'||Array.isArray(body))throw new Error('Invalid host action');
  const visible=hostVisible();
  if(!visible&&action!=='revoke')throw new Error('Host approval controls must be visible');
  refreshPresence();
  let result;
  switch(action){
    case 'status':break;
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
    case 'stop-scope':service.stopScope(body.id);break;
    case 'revoke':service.revoke();notice='Disconnected. All requests revoked.';break;
    default:throw new Error('Unknown host action');
  }
  syncNotes();
  return{state:service.hostStatus(),controllerUrl:runtime.controllerUrl,notice,result};
}
function trustedSender(event){
  if(!host||host.isDestroyed()||event.sender!==host.webContents||!event.senderFrame||event.senderFrame.parent!==null)return false;
  try{return path.resolve(fileURLToPath(event.senderFrame.url))===path.resolve(hostHtml);}catch{return false;}
}

async function start(){
  const config=await configFromArgs(nativeArgs(process.argv,app.getAppPath(),app.isPackaged));
  if(config.help)throw new Error('Use companion/serve.js --help for the transport options.');
  session.defaultSession.setPermissionRequestHandler((_contents,_permission,callback)=>callback(false));
  session.defaultSession.setPermissionCheckHandler(()=>false);
  runtime=await startCompanion({...config,hostHttp:false,service});
  const area=screen.getPrimaryDisplay().workArea;
  host=new BrowserWindow({
    title:'Companion Host – Local sharing controls',x:area.x+8,y:area.y+8,
    width:Math.min(440,area.width-16),height:Math.min(680,area.height-16),
    minWidth:340,minHeight:360,show:false,alwaysOnTop:true,skipTaskbar:false,
    frame:true,transparent:false,autoHideMenuBar:true,backgroundColor:'#f3f6f2',
    webPreferences:prefs('host-preload.js')
  });
  lockWindow(host);
  ipcMain.handle('companion:host', (event,action,body)=>{
    if(!trustedSender(event))return{ok:false,error:'Host action denied'};
    try{return{ok:true,...localAction(action,body)};}catch(error){return{ok:false,error:error.message};}
  });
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
  host.webContents.on('render-process-gone',()=>{hostReady=false;revokeAll();app.quit();});
  host.webContents.on('did-start-loading',()=>{hostReady=false;revokeAll();});
  await host.loadFile(hostHtml);
  hostReady=true;host.show();refreshPresence();
  timer=setInterval(()=>{
    try{refreshPresence();syncNotes();}
    catch{revokeNotes('Shared notes could not be displayed safely.');}
  },250);
}

app.on('before-quit',event=>{
  if(closing)return;
  event.preventDefault();closing=true;
  if(timer)clearInterval(timer);
  revokeAll();
  ipcMain.removeHandler('companion:host');
  Promise.resolve(runtime?.close()).catch(()=>{}).finally(()=>app.quit());
});
app.whenReady().then(start).catch(error=>{console.error('Companion could not start: '+error.message);app.quit();});
