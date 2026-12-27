'use strict';
const $=id=>document.getElementById(id);
const labels={'system-audio':'System audio',microphone:'Microphone',screen:'Screen',notes:'Shared notes'};
let busy=false,polling=false,invitation=null,generation=0,shareId=null,transcriptShareId=null,screenShareId=null;
const audioSource=r=>['microphone','system-audio'].includes(r.source)&&r.mode==='record';
const listenSource=r=>['microphone','system-audio'].includes(r.source)&&r.mode==='listen';
const screenSource=r=>r.source==='screen';
const transcribeSource=r=>['microphone','system-audio'].includes(r.source)&&r.mode==='transcribe';
function button(label,action,id,style='',extra={}){
  const b=document.createElement('button');b.type='button';b.textContent=label;b.className=style;
  b.addEventListener('click',()=>perform(action,{id,...extra}));return b;
}
function list(target,rows,actions,empty,details=null){
  const key=JSON.stringify(rows);if(target.dataset.key===key)return;target.dataset.key=key;target.replaceChildren();
  if(!rows.length){const p=document.createElement('p');p.textContent=empty;p.className='sub';target.append(p);return;}
  for(const r of rows){
    const item=document.createElement('div');item.className='row';
    const title=document.createElement('strong');title.textContent=r.deviceName||labels[r.source]||r.source;
    const detail=document.createElement('p');detail.className='sub';detail.textContent=r.deviceName?(r.peerAddress||'Local peer'):(details?details(r):r.source==='notes'?'Edit this shared notes window only':audioSource(r)?'Record audio on the host after local Start':listenSource(r)?'Live audio requires local Enable and an explicit listener action':transcribeSource(r)?'Transcribe a completed WAV locally':screenSource(r)?'Prepare and start only on the visible host':r.mode+' · simulation only');
    const controls=document.createElement('div');for(const a of (typeof actions==='function'?actions(r):actions))controls.append(button(a[0],a[1],r.id,a[2],a[3]));
    item.append(title,detail,controls);target.append(item);
  }
}
function render(result){
  const s=result.state,a=result.audio,t=result.transcription,d=result.screen;
  const captureBusy=!!(a.active.length||a.live.length||d.active),toolsReady=Object.values(t.tools).every(Boolean);
  window.renderScreenHost(d,s.controller);
  $('screen-storage').hidden=!d.available;
  $('screen-folder').value=d.folder||'';
  $('choose-screen-folder').disabled=!d.available||captureBusy||!!t.active||d.saving;
  screenShareId=d.share?.id||null;
  $('screen-share-controls').hidden=!d.share;
  $('screen-share-indicator').textContent=d.share?'Screen file · '+d.share.state.toUpperCase()+' · '+(s.controller?.deviceName||''):'';
  const screenFiles=$('screen-files'),screenKey=JSON.stringify({saved:d.saved,share:d.share,saving:d.saving,recipient:s.controller?.id,device:s.controller?.deviceName});
  if(screenFiles.dataset.key!==screenKey){
    screenFiles.dataset.key=screenKey;screenFiles.replaceChildren();
    const p=document.createElement('p');p.className='sub file-path';p.textContent=d.saving?'Saving local screen file…':d.saved?d.saved.filename+' · '+(d.saved.size/1048576).toFixed(2)+' MB':'No screen files this session.';
    screenFiles.append(p);
    if(d.saved&&!d.share&&s.controller&&!d.saving)screenFiles.append(button('Share screen file with '+s.controller.deviceName,'offer-screen',d.saved.id,'',{controllerId:s.controller.id}));
  }
  $('controller-url').value=result.controllerUrl;
  $('connection-help').textContent=result.controllerUrl.startsWith('https:')?'Open this HTTPS address in the controller browser. Verify its certificate before entering the invitation.':'Local test only. For another device, use the private HTTPS setup described in the included Windows setup guide.';
  $('connection-mode').textContent=result.connection.mode==='https'?'Private HTTPS session. The controller must independently trust the certificate.':'Local-only HTTP. No other device can connect in this mode.';
  $('private-addresses').textContent=result.connection.addresses.length?'Private IPv4 addresses at launch: '+result.connection.addresses.join(', '):'No private IPv4 addresses found at launch.';
  const cert=result.connection.certificate;
  $('certificate-details').hidden=!cert;
  $('certificate-details').textContent=cert?'Certificate expires '+cert.expiresAt+' · SHA-256 '+cert.sha256:'';
  $('runtime-version').textContent='Electron '+result.electronVersion;
  $('settings-file').textContent=result.settingsFile;
  $('reset-preferences').disabled=captureBusy||!!t.active||d.saving;
  const indicator=$('record-indicator');
  indicator.hidden=!a.active.length&&!a.live.length&&!t.active;
  indicator.textContent=[...a.active.map(r=>labels[r.source]+' RECORD · '+r.state.toUpperCase()),
    ...a.live.map(r=>labels[r.source]+' LIVE · '+r.state.toUpperCase()),...(t.active?['OFFLINE TRANSCRIPTION · '+t.active.state.toUpperCase()]:[])].join(' / ');
  $('audio-availability').textContent=a.available?'Windows recorder available. Each recording is saved locally, independently, with a 10-minute limit.':'Windows audio recorder is not built or unavailable on this device.';
  $('recording-folder').value=a.folder||'';
  $('choose-folder').disabled=!a.available||captureBusy||!!t.active;
  shareId=a.share?.id||null;
  $('share-controls').hidden=!a.share;
  $('share-indicator').textContent=a.share?(labels[a.share.source]+' WAV · '+a.share.state.toUpperCase()+
    ' · '+(s.controller?.deviceName||'Paired device')):'';
  transcriptShareId=t.share?.id||null;
  $('transcript-share-controls').hidden=!t.share;
  $('transcript-share-indicator').textContent=t.share?'Transcript · '+t.share.state.toUpperCase()+' · '+(s.controller?.deviceName||'Paired device'):'';
  $('transcription-config').hidden=!t.available;
  for(const [kind,filename] of Object.entries(t.tools))$('tool-'+kind).value=filename||'';
  for(const control of document.querySelectorAll('[data-tool]'))control.disabled=captureBusy||!!t.active;
  $('transcription-language').disabled=!!t.active;
  $('transcription-status').textContent=t.active?'Processing '+labels[t.active.source]+' · '+t.active.state:
    toolsReady?(captureBusy?'Stop capture before starting transcription.':'Ready. Approve a Transcribe request and choose a saved WAV below.'):'Select all three local files to enable transcription.';
  $('transcript-result').hidden=!t.result;
  if(t.result){
    $('transcript-result-label').textContent=(labels[t.result.source]||'Audio')+' · '+Math.round(t.result.duration||0)+' s · '+(t.result.text?'Review the transcription':'No text recognized');
    if($('transcript-text').value!==t.result.text)$('transcript-text').value=t.result.text;
    const actions=$('transcript-actions'),key=JSON.stringify({id:t.result.id,recipient:s.controller?.id,device:s.controller?.deviceName,share:t.share,active:!!t.active,captureBusy});
    if(actions.dataset.key!==key){
      actions.dataset.key=key;actions.replaceChildren(
        button('Copy text','copy-transcript',t.result.id,'secondary'));
      if(!t.active&&!captureBusy)actions.append(button('Save TXT','save-transcript',t.result.id,'secondary'));
      if(s.controller&&!t.share&&t.result.text.trim())actions.append(button('Share transcript with '+s.controller.deviceName,'offer-transcript',t.result.id,'',{controllerId:s.controller.id}));
      actions.append(button('Discard','discard-transcript',t.result.id,'secondary'));
    }
  }else{$('transcript-text').value='';$('transcript-actions').dataset.key='';$('transcript-actions').replaceChildren();}
  const files=$('recording-files');
  const items=[...a.active,...a.history];
  const key=JSON.stringify({items,recipient:s.controller?.id,device:s.controller?.deviceName,share:a.share,transcribe:s.approved.filter(transcribeSource),toolsReady,captureBusy,transcriptionActive:!!t.active});
  if(files.dataset.key!==key){
    files.dataset.key=key;files.replaceChildren();
    if(!items.length){const p=document.createElement('p');p.className='sub';p.textContent='No audio files yet.';files.append(p);}
    for(const r of items){
      const row=document.createElement('div');row.className='row';
      const title=document.createElement('strong');title.textContent=labels[r.source]+' · '+r.state;
      const detail=document.createElement('p');detail.className='sub file-path';
      detail.textContent=r.error||r.filename||'Preparing recording…';
      row.append(title,detail);
      if(r.size){const size=document.createElement('p');size.className='sub';size.textContent=(r.size/1048576).toFixed(2)+' MB';row.append(size);}
      if(r.state==='saved'&&a.available&&s.controller&&!a.share){
        const share=document.createElement('button');share.type='button';
        share.textContent='Share WAV with '+s.controller.deviceName;
        const recipient=s.controller.id;
        share.addEventListener('click',()=>perform('offer-audio',{id:r.id,controllerId:recipient}));
        const controls=document.createElement('div');controls.append(share);row.append(controls);
      }
      const scope=s.approved.find(x=>transcribeSource(x)&&x.source===r.source);
      if(r.state==='saved'&&toolsReady&&!captureBusy&&!t.active&&scope&&s.controller){
        const control=document.createElement('button');control.type='button';control.textContent='Transcribe this WAV';
        const recipient=s.controller.id;
        control.addEventListener('click',()=>perform('start-transcription',{id:scope.id,recordingId:r.id,controllerId:recipient,language:$('transcription-language').value}));
        const controls=document.createElement('div');controls.append(control);row.append(controls);
      }
      if(a.share?.recordingId===r.id){
        const p=document.createElement('p');p.className='sub';p.textContent='Share '+a.share.state+' · '+a.share.name;row.append(p);
      }
      files.append(row);
    }
  }
  $('status').textContent=s.controller?'Paired: '+s.controller.deviceName:'Ready';
  $('invite').disabled=!!(s.pairing||s.controller)||!s.hostPresent;
  $('revoke').disabled=!(s.inviteOutstanding||s.controller||s.pairing||a.active.length||a.live.length||t.active||t.share||d.active||d.share);
  if(result.result?.code)invitation=result.result.code;
  if(!s.inviteOutstanding)invitation=null;
  $('invite-box').hidden=!invitation;$('invite-code').value=invitation||'';
  $('invite-time').textContent=Math.max(0,Math.ceil(s.inviteRemainingMs/1000))+'s remaining';
  list($('pairing'),s.pairing?[s.pairing]:[],[['Approve device','approve-pair'],['Deny','deny-pair','secondary']],'No pending device.');
  list($('pending'),s.pending,[['Approve','approve-scope'],['Deny','deny-scope','secondary']],'No pending requests.');
  const approved=s.approved.map(r=>({...r,recordable:a.available&&!t.active&&!!a.folder&&audioSource(r)&&!a.active.some(x=>x.source===r.source)&&!a.live.some(x=>x.source===r.source),
    listenable:a.available&&!t.active&&!!s.controller&&listenSource(r)&&!a.active.some(x=>x.source===r.source)&&!a.live.some(x=>x.source===r.source),
    screenReady:d.available&&!d.active&&!d.saving&&!t.active&&screenSource(r)&&(r.mode==='preview'||!!d.folder),screenState:d.active?.scopeId===r.id?d.active.state:null,screenFolder:!!d.folder,screenAvailable:d.available,
    sourceBusy:!!t.active||a.active.some(x=>x.source===r.source)||a.live.some(x=>x.source===r.source),recipient:s.controller?.id,
    toolsReady,captureBusy,transcriptionState:t.active?.scopeId===r.id?t.active.state:null,recording:a.active.find(x=>x.id===r.id)?.state||null,liveState:a.live.find(x=>x.id===r.id)?.state||null}));
  list($('approved'),approved,r=>[
    ...(r.recordable?[['Start recording','start-recording']]:[]),
    ...(r.listenable?[['Enable live listening','enable-live','',{controllerId:r.recipient}]]:[]),
    ...(r.screenReady?[['Prepare '+({preview:'live preview',screenshot:'screenshot',record:'video recording'}[r.mode]),'arm-screen','',{controllerId:r.recipient}]]:[]),
    ['Stop','stop-scope','secondary']
  ],'No approved requests.',r=>r.source==='notes'?'Edit this shared notes window only':
    audioSource(r)?(r.recording||(!a.available?'Recorder unavailable':r.sourceBusy?'Source busy':!a.folder?'Choose the local save folder':'Waiting for local Start')):
    listenSource(r)?(r.liveState||(!a.available?'Live audio unavailable':r.sourceBusy?'Source busy':'Waiting for local Enable')):transcribeSource(r)?(t.active?.scopeId===r.id?t.active.state:!toolsReady?'Select local Whisper tools':captureBusy?'Stop capture first':'Select a completed WAV below'):screenSource(r)?(r.screenState||(!r.screenAvailable?'Screen capture unavailable':r.mode!=='preview'&&!r.screenFolder?'Choose the local screen folder':'Waiting for local Prepare and Start')):r.mode+' · simulation only');
  $('notes-status').textContent=s.notes?.enabled?(s.notes.visible?'Shared notes window visible.':'Shared notes window minimized.'):'Shared notes are not enabled.';
  $('feedback').textContent=result.notice||'';
}
async function perform(action,body={}){
  // Stop controls remain actionable even during asynchronous folder allocation
  // or startup. Ignore responses superseded by a newer local decision.
  if(busy&&action!=='revoke'&&action!=='stop-scope'&&action!=='revoke-audio'&&action!=='revoke-transcript'&&action!=='revoke-screen')return;
  busy=true;const current=++generation;
  if(action==='start-recording'){$('record-indicator').hidden=false;$('record-indicator').textContent='Starting audio recording…';}
  try{const r=await window.companionHost.action(action,body);if(!r.ok)throw new Error(r.error);if(current===generation)render(r);}
  catch(e){if(current===generation)$('feedback').textContent=e.message;}
  finally{if(current===generation)busy=false;}
}
$('open-setup-guide').addEventListener('click',()=>perform('open-setup-guide'));
$('copy-controller-url').addEventListener('click',()=>perform('copy-controller-url'));
$('reset-preferences').addEventListener('click',()=>perform('reset-preferences'));
$('invite').addEventListener('click',()=>perform('invite'));
$('revoke').addEventListener('click',()=>perform('revoke'));
$('revoke-audio').addEventListener('click',()=>{if(shareId)perform('revoke-audio',{id:shareId});});
$('choose-screen-folder').addEventListener('click',()=>perform('choose-screen-folder'));
$('revoke-screen').addEventListener('click',()=>{if(screenShareId)perform('revoke-screen',{id:screenShareId});});
$('choose-folder').addEventListener('click',()=>perform('choose-recording-folder'));
$('revoke-transcript').addEventListener('click',()=>{if(transcriptShareId)perform('revoke-transcript',{id:transcriptShareId});});
for(const control of document.querySelectorAll('[data-tool]'))control.addEventListener('click',()=>perform('choose-transcription-tool',{kind:control.dataset.tool}));
setInterval(async()=>{
  if(busy||polling)return;polling=true;const current=generation;
  try{const r=await window.companionHost.action('status');if(r.ok&&!busy&&current===generation)render(r);}catch{}
  finally{polling=false;}
},500);
perform('status');
