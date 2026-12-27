'use strict';
// This script executes only in the trusted visible host renderer. A direct
// local click requests display media; the main process independently checks
// the single-use, recipient-bound approval and exact display identity.
(()=>{
  const $=id=>document.getElementById(id);
  const labels={preview:'live screen preview',screenshot:'one screenshot',record:'video recording'};
  const maxVideo=24*1024*1024,maxFrame=768*1024;
  let approved=null,current=null;
  const call=async(action,body)=>{
    const result=await window.companionHost.screenAction(action,body);
    if(!result.ok)throw new Error(result.error);
    return result.data;
  };
  function cleanup(item){
    if(!item)return;
    item.canceled=true;clearTimeout(item.timer);clearTimeout(item.deadline);
    if(item.recorder&&item.recorder.state!=='inactive')try{item.recorder.stop();}catch{}
    item.chunks=[];item.stream?.getTracks().forEach(t=>t.stop());item.video.srcObject=null;
    if(current===item)current=null;
    $('screen-start').disabled=false;$('screen-finish').hidden=true;
  }
  async function cancel(item,error){
    cleanup(item);
    const reason=error?String(error.name||'Error')+': '+String(error.message||'Screen capture failed'):'Screen capture stopped.';
    if(error)console.warn('Companion screen capture: '+reason);
    try{await call('stop',{id:item.id,reason:reason.slice(0,240)});}catch{}
    if(error)$('feedback').textContent=reason;
  }
  function waitFrame(video){
    return new Promise((resolve,reject)=>{
      const timeout=setTimeout(()=>reject(new Error('No complete display frame was available')),5000);
      if(video.readyState>=2&&video.videoWidth&&video.videoHeight){clearTimeout(timeout);resolve();}
      else video.addEventListener('loadeddata',()=>{clearTimeout(timeout);resolve();},{once:true});
    });
  }
  async function frame(item){
    if(current!==item||item.canceled||!item.video.videoWidth||!item.video.videoHeight)throw new Error('Screen media ended');
    const video=item.video,canvas=item.canvas,scale=Math.min(1,1280/video.videoWidth,720/video.videoHeight);
    canvas.width=Math.max(1,Math.floor(video.videoWidth*scale));canvas.height=Math.max(1,Math.floor(video.videoHeight*scale));
    canvas.getContext('2d',{alpha:false}).drawImage(video,0,0,canvas.width,canvas.height);
    const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',.72));
    if(!blob||blob.size>maxFrame)throw new Error('Screen frame exceeded the local size limit');
    return new Uint8Array(await blob.arrayBuffer());
  }
  async function preview(item){
    if(current!==item||item.canceled)return;
    try{
      const data=await frame(item);
      if(current!==item||item.canceled)return;
      await call('frame',{id:item.id,data});
      if(current===item&&!item.canceled)item.timer=setTimeout(()=>preview(item),500);
    }catch(error){if(current===item)await cancel(item,error);}
  }
  async function finish(item){
    if(current!==item||!item.recorder||item.recorder.state!=='recording'||item.canceled)return;
    clearTimeout(item.deadline);$('screen-finish').hidden=true;
    item.recorder.stop();
  }
  function record(item){
    const type='video/webm;codecs=vp8';
    if(!MediaRecorder.isTypeSupported(type))throw new Error('Local WebM encoder unavailable');
    item.chunks=[];item.size=0;
    const recorder=new MediaRecorder(item.stream,{mimeType:type,videoBitsPerSecond:1800000});
    item.recorder=recorder;
    recorder.addEventListener('error',()=>cancel(item,new Error('Video encoder failed')),{once:true});
    recorder.addEventListener('dataavailable',event=>{
      if(current!==item||item.canceled||!event.data.size)return;
      item.size+=event.data.size;
      if(item.size>maxVideo){cancel(item,new Error('Video exceeded the 24 MiB limit'));return;}
      item.chunks.push(event.data);
    });
    recorder.addEventListener('stop',async()=>{
      if(current!==item||item.canceled)return;
      // Freeze capture before any asynchronous file save.
      item.stream.getTracks().forEach(track=>track.stop());
      const blob=new Blob(item.chunks,{type:'video/webm'});item.chunks=[];
      try{
        if(!blob.size||blob.size>maxVideo)throw new Error('No complete video available');
        const data=new Uint8Array(await blob.arrayBuffer());
        if(current!==item||item.canceled)return;
        await call('complete',{id:item.id,data});
      }catch(error){if(current===item)await cancel(item,error);}
      finally{cleanup(item);}
    },{once:true});
    recorder.start(1000);$('screen-finish').hidden=false;
    item.deadline=setTimeout(()=>finish(item),55000);
    if(item.finishRequested)finish(item);
  }
  async function start(event){
    if(!event.isTrusted||!navigator.userActivation.isActive)return;
    if(!approved||approved.state!=='armed'||current)return;
    const item={...approved,video:document.createElement('video'),canvas:document.createElement('canvas'),chunks:[],canceled:false};
    current=item;$('screen-start').disabled=true;
    try{
      // Must happen on the explicit local user gesture, not a poll or IPC
      // event. The main process never grants audio in this handler.
      await call('begin',{id:item.id});
      if(current!==item||item.canceled)return;
      if(!navigator.userActivation.isActive)throw new Error('The local Start gesture expired; prepare again');
      const stream=await navigator.mediaDevices.getDisplayMedia({video:true,audio:false});
      if(current!==item||item.canceled){stream.getTracks().forEach(t=>t.stop());return;}
      item.stream=stream;
      const track=stream.getVideoTracks()[0];
      if(stream.getAudioTracks().length||stream.getVideoTracks().length!==1||!track)throw new Error('Unexpected screen media tracks');
      // Some Windows capture drivers reject display-media constraints at
      // acquisition. Apply the bounds only after the approved source exists.
      if(item.mode==='record')await track.applyConstraints({width:{max:1280},height:{max:720},frameRate:{max:15}});
      if(current!==item||item.canceled)return;
      track.addEventListener('ended',()=>cancel(item,new Error('Display capture ended')),{once:true});
      track.addEventListener('mute',()=>cancel(item,new Error('Display capture interrupted')),{once:true});
      item.video.muted=true;item.video.srcObject=stream;await item.video.play();await waitFrame(item.video);
      if(current!==item||item.canceled)return;
      await call('activate',{id:item.id});
      if(current!==item||item.canceled)return;
      if(item.mode==='preview')preview(item);
      else if(item.mode==='record')record(item);
      else{
        const data=await frame(item);
        item.stream.getTracks().forEach(t=>t.stop());
        if(current===item&&!item.canceled)await call('complete',{id:item.id,data});
        cleanup(item);
      }
    }catch(error){if(current===item)await cancel(item,error);}
  }
  $('screen-start').addEventListener('click',start);
  $('screen-finish').addEventListener('click',()=>{if(current)finish(current);});
  window.companionHost.onScreenFinish(id=>{if(current?.id===id){current.finishRequested=true;finish(current);}});
  window.companionHost.onScreenStop(id=>{if(current?.id===id)cleanup(current);});
  window.addEventListener('pagehide',()=>cleanup(current));
  window.renderScreenHost=function(state,controller){
    const active=state.active;
    if(current&&current.id!==active?.id)cleanup(current);
    approved=active;
    $('screen-live-controls').hidden=!active;
    $('screen-live-label').textContent=active?'SCREEN · '+labels[active.mode].toUpperCase()+' · '+active.state.toUpperCase()+' · '+(controller?.deviceName||''):'';
    $('screen-start').hidden=active?.state!=='armed';
    $('screen-start').disabled=!!current;
    if(!current||active?.mode!=='record')$('screen-finish').hidden=true;
  };
})();
