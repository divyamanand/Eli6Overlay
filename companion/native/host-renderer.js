'use strict';
const $=id=>document.getElementById(id);
const labels={'system-audio':'System audio',microphone:'Microphone',screen:'Screen',notes:'Shared notes'};
let busy=false,polling=false,invitation=null,generation=0;
function button(label,action,id,style=''){
  const b=document.createElement('button');b.type='button';b.textContent=label;b.className=style;
  b.addEventListener('click',()=>perform(action,{id}));return b;
}
function list(target,rows,actions,empty){
  const key=JSON.stringify(rows);if(target.dataset.key===key)return;target.dataset.key=key;target.replaceChildren();
  if(!rows.length){const p=document.createElement('p');p.textContent=empty;p.className='sub';target.append(p);return;}
  for(const r of rows){
    const item=document.createElement('div');item.className='row';
    const title=document.createElement('strong');title.textContent=r.deviceName||labels[r.source]||r.source;
    const detail=document.createElement('p');detail.className='sub';detail.textContent=r.deviceName?(r.peerAddress||'Local peer'):(r.source==='notes'?'Edit this shared notes window only':r.mode+' · simulation only');
    const controls=document.createElement('div');for(const a of actions)controls.append(button(a[0],a[1],r.id,a[2]));
    item.append(title,detail,controls);target.append(item);
  }
}
function render(result){
  const s=result.state;$('controller-url').value=result.controllerUrl;
  $('status').textContent=s.controller?'Paired: '+s.controller.deviceName:'Ready';
  $('invite').disabled=!!(s.pairing||s.controller)||!s.hostPresent;
  $('revoke').disabled=!(s.inviteOutstanding||s.controller||s.pairing);
  if(result.result?.code)invitation=result.result.code;
  if(!s.inviteOutstanding)invitation=null;
  $('invite-box').hidden=!invitation;$('invite-code').value=invitation||'';
  $('invite-time').textContent=Math.max(0,Math.ceil(s.inviteRemainingMs/1000))+'s remaining';
  list($('pairing'),s.pairing?[s.pairing]:[],[['Approve device','approve-pair'],['Deny','deny-pair','secondary']],'No pending device.');
  list($('pending'),s.pending,[['Approve','approve-scope'],['Deny','deny-scope','secondary']],'No pending requests.');
  list($('approved'),s.approved,[['Stop','stop-scope','secondary']],'No approved requests.');
  $('notes-status').textContent=s.notes?.enabled?(s.notes.visible?'Shared notes window visible.':'Shared notes window minimized.'):'Shared notes are not enabled.';
  $('feedback').textContent=result.notice||'';
}
async function perform(action,body={}){
  if(busy)return;busy=true;generation++;
  try{const r=await window.companionHost.action(action,body);if(!r.ok)throw new Error(r.error);render(r);}
  catch(e){$('feedback').textContent=e.message;}
  finally{busy=false;}
}
$('invite').addEventListener('click',()=>perform('invite'));
$('revoke').addEventListener('click',()=>perform('revoke'));
setInterval(async()=>{
  if(busy||polling)return;polling=true;const current=generation;
  try{const r=await window.companionHost.action('status');if(r.ok&&!busy&&current===generation)render(r);}catch{}
  finally{polling=false;}
},500);
perform('status');
