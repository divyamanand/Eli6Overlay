'use strict';

const $ = id => document.getElementById(id);
const role = document.body.dataset.role;
let token = null, busy = false, refreshing = false;
let epoch = 0;
let notesDirty=false,notesRevision=null,notesRequestId=null,notesFormVersion=0;
let currentAudioShare=null,audioReceive=null,receivedAudio=null;
let currentLive=[];const liveSessions=new Map();
let currentTranscriptShare=null,receivedTranscript=null;
const MAX_AUDIO_BYTES=256*1024*1024+65536;
const sourceNames = { 'system-audio':'System audio', microphone:'Microphone', screen:'Screen', notes:'Shared notes' };
const modes = { 'system-audio':['listen','record','transcribe'], microphone:['listen','record','transcribe'], screen:['preview','record','screenshot'], notes:['edit'] };
const displayMode = { listen:'Listen live', record:'Record', transcribe:'Transcribe', preview:'Live preview', screenshot:'Screenshot', edit:'Request shared notes' };
const seconds = ms => Math.max(0, Math.ceil(ms/1000)) + 's remaining';

function feedback(message, isError = false) {
  $('feedback').textContent = message;
  $('feedback').classList.toggle('error',isError);
}

async function api(action, data = {}, auth = token) {
  const response = await fetch('/api/' + role + '/' + action, {
    method:'POST', headers:{ 'Content-Type':'application/json', ...(auth ? {Authorization:'Bearer '+auth} : {}) },
    body:JSON.stringify(data), cache:'no-store',
  });
  const value = await response.json();
  if (!response.ok || !value.ok) throw new Error(value.error || 'Request failed');
  return value.data;
}

function actionButton(label, handler, style = 'secondary') {
  const button = document.createElement('button');
  button.type = 'button'; button.className = style; button.textContent = label;
  button.addEventListener('click', () => run(handler));
  return button;
}

function renderRows(container, rows, actions, empty) {
  const active = document.activeElement;
  // Periodic polling must not replace a focused approval button.
  const signature = JSON.stringify(rows);
  if (container.dataset.signature === signature) return;
  if (container.contains(active) && active?.matches('button')) active.blur();
  container.dataset.signature = signature;
  container.replaceChildren();
  if (!rows.length) {
    const p = document.createElement('p'); p.className='empty'; p.textContent=empty; container.append(p); return;
  }
  for (const row of rows) {
    const el=document.createElement('div'); el.className='request-row';
    const description=document.createElement('div');
    const name=document.createElement('strong');
    name.textContent=row.deviceName || sourceNames[row.source] || row.source;
    const detail=document.createElement('p');
    detail.textContent=row.mode ? displayMode[row.mode]+(row.localRecording?' · '+row.localRecording:'') : 'Requests permission to pair' + (row.peerAddress ? ' · '+row.peerAddress : '');
    description.append(name,detail);
    const buttons=document.createElement('div'); buttons.className='actions';
    for (const create of actions) buttons.append(create(row));
    el.append(description,buttons); container.append(el);
  }
}

async function run(handler) {
  if (busy) return;
  busy = true; epoch++;
  try { await handler(); }
  catch(e) { feedback(e.message,true); }
  finally { busy=false; }
}

function hostRender(state) {
  $('connection').textContent = state.controller ? 'Controller paired' : 'Host ready';
  $('pair-status').textContent = state.controller ?
    state.controller.deviceName+(state.controller.peerAddress?' · '+state.controller.peerAddress:'')+' · '+seconds(state.controller.remainingMs) :
    state.pairing ? 'Review the pairing request.' : 'No controller paired.';
  $('new-invite').disabled = !!(state.pairing || state.controller) || !state.hostPresent;
  $('revoke').disabled = !(state.inviteOutstanding || state.pairing || state.controller);
  if (!state.inviteOutstanding) { $('invite').hidden=true; $('invite-code').value=''; }
  else $('invite-expiry').textContent = seconds(state.inviteRemainingMs);
  renderRows($('pair-request'),state.pairing ? [state.pairing] : [],[
    item=>actionButton('Approve',async()=>{await api('approve-pair',{id:item.id}); await hostRefresh();},''),
    item=>actionButton('Deny',async()=>{await api('deny-pair',{id:item.id}); await hostRefresh();},'danger')
  ],'');
  renderRows($('pending'),state.pending,[
    item=>actionButton('Approve',async()=>{await api('approve-scope',{id:item.id}); await hostRefresh();},''),
    item=>actionButton('Deny',async()=>{await api('deny-scope',{id:item.id}); await hostRefresh();},'danger')
  ],'No pending requests.');
  renderRows($('approved'),state.approved,[
    item=>actionButton('Stop',async()=>{await api('stop-scope',{id:item.id}); await hostRefresh();},'danger')
  ],'No approved requests.');
}

async function hostRefresh() {
  if (!token) return;
  const current = epoch;
  const state = await api('presence',{visible:document.visibilityState === 'visible'});
  if (current !== epoch) return;
  hostRender(state);
}

function renderNotes(state) {
  const panel=$('notes-panel'),scope=state.approved.find(r=>r.source==='notes'&&r.mode==='edit');
  const changed=notesRequestId!==scope?.id;
  if(changed){notesDirty=false;notesRevision=null;notesRequestId=scope?.id??null;}
  panel.hidden=!scope||!state.notes?.enabled;
  if(panel.hidden){notesDirty=false;notesRevision=null;$('notes-text').value='';return;}
  if(!notesDirty&&notesRevision!==state.notes.revision){
    const n=state.notes;
    $('notes-text').value=n.text;
    for(const key of ['x','y','width','height','opacity']) $('notes-'+key).value=Math.round(n[key]*100);
    $('notes-visible').checked=n.visible;
    notesRevision=n.revision;
  }
}

function clearReceivedAudio(){
  if(audioReceive){audioReceive.abort.abort();audioReceive=null;}
  if(receivedAudio){
    $('audio-player').pause();$('audio-player').removeAttribute('src');$('audio-player').load();
    $('audio-download').removeAttribute('href');$('audio-download').removeAttribute('download');
    URL.revokeObjectURL(receivedAudio.url);receivedAudio=null;
  }
}
function renderAudio(share){
  if(currentAudioShare?.id!==share?.id)clearReceivedAudio();
  currentAudioShare=share||null;
  const status=$('audio-share-status'),button=$('audio-receive'),received=$('audio-received');
  received.hidden=!receivedAudio;button.hidden=!share||!!receivedAudio||share.state!=='ready'||!!audioReceive;
  if(!share){status.textContent='No WAV file shared by the host.';return;}
  const fileLabel=(sourceNames[share.source]||'Audio')+' · '+(share.size/1048576).toFixed(2)+' MB';
  status.textContent=fileLabel+' · '+(receivedAudio?'Received':audioReceive?'Receiving…':share.state==='ready'?'Ready to receive':share.state==='sent'?'Already sent; ask the host to share again':'Transfer in progress');
}
async function receiveAudio(){
  const share=currentAudioShare;
  if(!token||!share||share.state!=='ready'||audioReceive||receivedAudio)return;
  if(!Number.isSafeInteger(share.size)||share.size<44||share.size>MAX_AUDIO_BYTES){feedback('Invalid audio file size.',true);return;}
  const request={abort:new AbortController(),token,id:share.id};audioReceive=request;renderAudio(share);
  try{
    const response=await fetch('/api/controller/audio-download',{method:'POST',cache:'no-store',
      headers:{'Content-Type':'application/json',Authorization:'Bearer '+request.token},
      body:JSON.stringify({id:request.id}),signal:request.abort.signal});
    if(!response.ok){
      const data=await response.json().catch(()=>null);
      throw new Error(data?.error||'Audio transfer failed');
    }
    if(response.headers.get('Content-Type')!=='audio/wav'||Number(response.headers.get('Content-Length'))!==share.size)throw new Error('Unexpected audio response');
    const blob=await response.blob();
    if(blob.size!==share.size)throw new Error('Incomplete audio transfer');
    if(audioReceive!==request||token!==request.token||currentAudioShare?.id!==request.id)return;
    const url=URL.createObjectURL(blob);
    receivedAudio={id:request.id,url};
    $('audio-player').src=url;
    $('audio-download').href=url;$('audio-download').download=share.name;
    feedback('WAV received. Play it or download a local copy.');
  }catch(e){
    if(audioReceive===request&&!request.abort.signal.aborted)feedback(e.message,true);
  }finally{
    if(audioReceive===request){audioReceive=null;renderAudio(currentAudioShare);}
  }
}

function closeLive(id){
  const item=liveSessions.get(id);if(!item)return;
  liveSessions.delete(id);item.abort.abort();item.player?.close();
  item.context.close().catch(()=>{});
}
function clearLive(){
  for(const id of liveSessions.keys())closeLive(id);
  currentLive=[];
}
function renderLive(rows=currentLive){
  currentLive=rows;
  for(const id of liveSessions.keys())if(!rows.some(r=>r.id===id&&r.state!=='stopping'))closeLive(id);
  const container=$('live-sources');
  const signature=JSON.stringify(rows.map(r=>({...r,client:liveSessions.get(r.id)?.state})));
  if(container.dataset.signature===signature)return;
  container.dataset.signature=signature;container.replaceChildren();
  if(!rows.length){
    const p=document.createElement('p');p.className='empty';p.textContent='No live audio source enabled by the host.';container.append(p);
    return;
  }
  for(const row of rows){
    const item=liveSessions.get(row.id);
    const wrap=document.createElement('div');wrap.className='request-row';
    const details=document.createElement('div'),name=document.createElement('strong'),state=document.createElement('p');
    name.textContent=sourceNames[row.source]||'Audio';
    state.textContent=item?.state||(row.state==='ready'?'Ready to listen':row.state);
    details.append(name,state);wrap.append(details);
    if(row.state==='ready'&&!item){
      const button=document.createElement('button');button.type='button';button.textContent='Listen to '+(sourceNames[row.source]||'audio');
      button.addEventListener('click',()=>listenLive(row.id));wrap.append(button);
    }else if(item||row.state!=='stopping'){
      const button=document.createElement('button');button.type='button';button.className='danger';button.textContent='Stop listening';
      button.addEventListener('click',()=>stopListening(row.id));wrap.append(button);
    }
    container.append(wrap);
  }
}
async function stopListening(id){
  closeLive(id);renderLive(currentLive.filter(r=>r.id!==id));
  const auth=token;
  try{if(auth)await api('cancel',{id},auth);if(token===auth)await controllerRefresh();}
  catch(error){if(token===auth)feedback(error.message,true);}
}
async function listenLive(id){
  if(!token||liveSessions.has(id)||!currentLive.some(r=>r.id===id&&r.state==='ready'))return;
  let item;
  try{
    // Create/resume directly in the user's click handler, before network IO.
    const AudioContext=window.AudioContext||window.webkitAudioContext;
    if(!AudioContext)throw new Error('This browser does not support live audio playback');
    const context=new AudioContext();
    item={context,token,abort:new AbortController(),state:'Connecting…',player:null};
    liveSessions.set(id,item);renderLive();
    await context.resume();
    if(liveSessions.get(id)!==item)return;
    if(context.state!=='running')throw new Error('Browser audio playback could not start');
    const response=await fetch('/api/controller/audio-live',{method:'POST',cache:'no-store',
      headers:{'Content-Type':'application/json',Authorization:'Bearer '+item.token},
      body:JSON.stringify({id}),signal:item.abort.signal});
    if(!response.ok){const data=await response.json().catch(()=>null);throw new Error(data?.error||'Live audio request failed');}
    if(response.headers.get('Content-Type')!=='application/octet-stream'||response.headers.get('X-Audio-Encoding')!=='pcm-s16le'||!response.body)
      throw new Error('Unexpected live audio response');
    if(liveSessions.get(id)!==item||token!==item.token)return;
    item.player=new LivePcmPlayer(context,Number(response.headers.get('X-Audio-Sample-Rate')),Number(response.headers.get('X-Audio-Channels')));
    item.state='Listening live';renderLive();
    const reader=response.body.getReader();
    try{
      while(liveSessions.get(id)===item){
        const {done,value}=await reader.read();if(done)break;
        if(liveSessions.get(id)!==item)break;
        item.player.push(value);
      }
    }finally{reader.releaseLock();}
  }catch(error){
    if(!item||liveSessions.get(id)===item)feedback(error.message,true);
  }finally{
    if(item&&liveSessions.get(id)===item){
      // No automatic reconnection; a fresh request and host Enable is needed.
      const auth=item.token;closeLive(id);renderLive(currentLive.filter(r=>r.id!==id));
      if(token===auth)api('cancel',{id},auth).catch(()=>{});
    }
  }
}

function clearTranscript(){
  if(receivedTranscript)URL.revokeObjectURL(receivedTranscript.url);
  receivedTranscript=null;currentTranscriptShare=null;
  if($('transcript-text'))$('transcript-text').value='';
  if($('transcript-download')){$('transcript-download').removeAttribute('href');$('transcript-download').removeAttribute('download');}
  if($('transcript-received'))$('transcript-received').hidden=true;
}
function renderTranscript(share){
  if(currentTranscriptShare?.id!==share?.id)clearTranscript();
  currentTranscriptShare=share||null;
  $('transcript-receive').hidden=!share||share.state!=='ready'||!!receivedTranscript;
  $('transcript-received').hidden=!receivedTranscript;
  $('transcript-status').textContent=!share?'No transcript shared by the host.':
    (sourceNames[share.source]||'Audio')+' · '+(receivedTranscript?'Received':share.state==='ready'?'Ready to receive':'Already sent; ask the host to share again');
}
async function receiveTranscript(){
  const share=currentTranscriptShare,auth=token;
  if(!auth||!share||share.state!=='ready'||receivedTranscript)return;
  const result=await api('transcript-receive',{id:share.id},auth);
  if(token!==auth||currentTranscriptShare?.id!==share.id)return;
  if(result.id!==share.id||typeof result.text!=='string'||new TextEncoder().encode(result.text).length!==share.size||share.size>65536)
    throw new Error('Unexpected transcript response');
  const url=URL.createObjectURL(new Blob([result.text+'\n'],{type:'text/plain;charset=utf-8'}));
  receivedTranscript={id:share.id,text:result.text,url};
  $('transcript-text').value=result.text;$('transcript-download').href=url;$('transcript-download').download=share.name;
  renderTranscript({...share,state:'sent'});feedback('Transcript received. Copy or download it when ready.');
}
async function copyTranscript(){
  if(!receivedTranscript)return;
  try{await navigator.clipboard.writeText(receivedTranscript.text);feedback('Transcript copied. Paste it in the application you choose.');}
  catch{$('transcript-text').focus();$('transcript-text').select();feedback('Text selected. Press Ctrl+C or Command+C to copy.');}
}

function controllerRender(state) {
  $('controller-login').hidden=true;
  $('controller-dashboard').hidden=false;
  const paired = state.state === 'paired';
  $('connection').textContent = paired ? 'Paired' : 'Awaiting approval';
  $('device-status').textContent = paired ? state.deviceName : 'Waiting for host approval';
  $('session-time').textContent=seconds(state.remainingMs);
  $('action-area').hidden=!paired;
  if (!paired) return;
  const notesCard=$('source-list').querySelector('[data-source-card="notes"]');
  if(notesCard)notesCard.hidden=!state.notesAvailable;
  renderNotes(state);
  $('audio-panel').hidden=!state.localAudioAvailable&&!state.audioShare;
  renderAudio(state.audioShare);
  $('live-panel').hidden=!state.liveAudioAvailable;
  renderLive(state.liveAudio||[]);
  $('transcript-panel').hidden=!state.transcriptAvailable;
  renderTranscript(state.transcriptShare);
  window.screenController.render(state.screenAvailable,state.screenCapture,state.screenShare,token);
  const existing = [...state.pending,...state.approved];
  for (const button of $('source-list').querySelectorAll('button')) {
    button.disabled=existing.some(item=>item.source===button.dataset.source && item.mode===button.dataset.mode);
  }
  renderRows($('pending'),state.pending,[
    item=>actionButton('Cancel',async()=>{await api('cancel',{id:item.id}); await controllerRefresh();})
  ],'No pending requests.');
  const approved=state.approved.map(r=>({...r,localRecording:state.localAudioAvailable&&r.mode==='record'&&['system-audio','microphone'].includes(r.source)?
    (state.audioRecordings?.find(a=>a.id===r.id)?.state||'waiting for local Start'):null}));
  renderRows($('approved'),approved,[
    item=>actionButton('Stop',async()=>{await api('cancel',{id:item.id}); await controllerRefresh();},'danger')
  ],'No approved requests.');
}

function controllerReset() {
  clearReceivedAudio();currentAudioShare=null;clearLive();clearTranscript();window.screenController.reset();
  epoch++; token=null;notesDirty=false;notesRevision=null;notesRequestId=null;
  if($('notes-panel')){$('notes-panel').hidden=true;$('notes-text').value='';}
  $('controller-login').hidden=false; $('controller-dashboard').hidden=true; $('action-area').hidden=true;
  $('connection').textContent='Disconnected';
}

async function controllerRefresh() {
  if (!token) return;
  const current=epoch;
  const state=await api('status');
  if (current===epoch) controllerRender(state);
}

if (role==='host') {
  $('host-form').addEventListener('submit',event=>{
    event.preventDefault();
    run(async()=>{
      const key=$('host-key').value.trim();
      const state=await api('presence',{visible:document.visibilityState==='visible'},key);
      token=key; $('host-key').value='';
      $('host-login').hidden=true; $('host-dashboard').hidden=false;
      hostRender(state); feedback('Host controls unlocked.');
    });
  });
  $('new-invite').addEventListener('click',()=>run(async()=>{
    const invitation=await api('invite');
    $('invite-code').value=invitation.code; $('invite').hidden=false;
    $('invite-expiry').textContent=seconds(invitation.expiresInMs); await hostRefresh();
  }));
  $('copy-code').addEventListener('click',()=>run(async()=>{
    await navigator.clipboard.writeText($('invite-code').value); feedback('Invitation copied.');
  }));
  $('revoke').addEventListener('click',()=>run(async()=>{
    const state=await api('revoke'); hostRender(state); feedback('All requests revoked.');
  }));
  document.addEventListener('visibilitychange',()=> {
    if(document.visibilityState!=='visible' && token) {
      epoch++;
      api('presence',{visible:false}).catch(()=>{});
    }
  });
} else {
  $('audio-receive').addEventListener('click',receiveAudio);
  $('transcript-receive').addEventListener('click',()=>run(receiveTranscript));
  $('transcript-copy').addEventListener('click',copyTranscript);
  window.addEventListener('pagehide',()=>{clearReceivedAudio();clearLive();clearTranscript();window.screenController.reset();});
  for (const [source,actions] of Object.entries(modes)) {
    const card=document.createElement('div'); card.className='source-card';card.dataset.sourceCard=source;
    if(source==='notes')card.hidden=true;
    const h=document.createElement('h3'); h.textContent=sourceNames[source]; card.append(h);
    for (const mode of actions) {
      const b=actionButton(displayMode[mode],async()=>{await api('request',{source,mode}); await controllerRefresh();});
      b.dataset.source=source;b.dataset.mode=mode; card.append(b);
    }
    $('source-list').append(card);
  }
  for(const field of $('notes-panel').querySelectorAll('textarea,input'))field.addEventListener('input',()=>{notesDirty=true;notesFormVersion++;});
  $('notes-apply').addEventListener('click',()=>run(async()=>{
    const version=notesFormVersion,patch={text:$('notes-text').value,visible:$('notes-visible').checked};
    for(const key of ['x','y','width','height','opacity'])patch[key]=Number($('notes-'+key).value)/100;
    await api('notes',patch);if(notesFormVersion===version){notesDirty=false;notesRevision=null;}await controllerRefresh();feedback('Shared notes updated.');
  }));
  $('pair-form').addEventListener('submit',event=>{
    event.preventDefault();
    run(async()=>{
      const res=await api('claim',{deviceName:$('device-name').value,code:$('pair-code').value.trim()},null);
      token=res.token; $('pair-code').value=''; await controllerRefresh(); feedback('Pairing request sent.');
    });
  });
  $('leave').addEventListener('click',()=>run(async()=>{
    try { await api('leave'); }
    finally { controllerReset(); feedback('Disconnected.'); }
  }));
}

setInterval(async()=>{
  if (!token || busy || refreshing) return;
  if (role==='host' && document.visibilityState!=='visible') return;
  refreshing=true; const current=epoch;
  try { await (role==='host' ? hostRefresh() : controllerRefresh()); }
  catch(e) {
    if(current!==epoch) return;
    if(role==='controller') { controllerReset(); feedback('Session ended or unavailable: '+e.message,true); }
    else feedback(e.message,true);
  }
  finally { refreshing=false; }
},2000);
