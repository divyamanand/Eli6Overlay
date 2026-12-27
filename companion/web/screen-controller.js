'use strict';
// The remote controller may view a host-started preview or receive a
// host-offered file. There is no remote capture/start/source-selection route.
(()=>{
  const $=id=>document.getElementById(id),labels={preview:'Live preview',screenshot:'Screenshot',record:'Video recording'};
  let capture=null,share=null,auth=null,viewer=null,receiving=null,received=null;
  const maxFrame=768*1024,maxVideo=24*1024*1024;
  function showError(error){$('feedback').textContent=error.message||'Screen action unavailable';}
  async function post(route,id,token,signal){
    return fetch('/api/controller/'+route,{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify({id}),cache:'no-store',signal});
  }
  async function receiveBytes(response,max,type,size=null){
    const length=Number(response.headers.get('content-length'));
    if(!response.ok||response.headers.get('content-type')!==type||!Number.isSafeInteger(length)||length<=0||length>max||(size!==null&&length!==size))throw new Error('Screen data is unavailable or invalid');
    const reader=response.body.getReader(),chunks=[];let total=0;
    try{
      for(;;){const {done,value}=await reader.read();if(done)break;total+=value.length;if(total>max||total>length)throw new Error('Screen data exceeded its size limit');chunks.push(value);}
      if(total!==length)throw new Error('Incomplete screen data');
      return new Blob(chunks,{type});
    }finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
  }
  function closeViewer(){
    const item=viewer;viewer=null;
    if(item){clearTimeout(item.timer);item.abort?.abort();if(item.url)URL.revokeObjectURL(item.url);}
    $('screen-preview').removeAttribute('src');$('screen-preview').hidden=true;
    $('screen-stop-view').hidden=true;
  }
  async function stopViewer(cancelScope){
    const item=viewer;
    closeViewer();
    if(cancelScope&&item?.scopeId&&item.token)try{await post('cancel',item.scopeId,item.token);}catch{}
    update();
  }
  async function frame(item){
    if(viewer!==item||document.visibilityState!=='visible')return stopViewer(true);
    item.abort=new AbortController();
    // Do not retain a stale view if the network or host stops.
    const deadline=setTimeout(()=>item.abort.abort(),3000);
    try{
      const response=await post('screen-frame',item.id,item.token,item.abort.signal);
      const blob=await receiveBytes(response,maxFrame,'image/jpeg');
      if(viewer!==item||capture?.id!==item.id||auth!==item.token)return;
      const url=URL.createObjectURL(blob),old=item.url;item.url=url;
      $('screen-preview').src=url;$('screen-preview').hidden=false;if(old)URL.revokeObjectURL(old);
      item.timer=setTimeout(()=>frame(item),650);
    }catch(error){
      if(viewer===item){await stopViewer(true);showError(new Error('Screen preview stopped or no longer approved.'));}
    }finally{clearTimeout(deadline);}
  }
  function startViewer(){
    if(viewer||!auth||capture?.mode!=='preview'||capture.state!=='active'||!capture.frameReady)return;
    const item={id:capture.id,scopeId:capture.scopeId,token:auth,url:null,abort:null,timer:null};
    viewer=item;update();frame(item);
  }
  function clearFile(){
    if(receiving){receiving.abort.abort();receiving=null;}
    if(received){URL.revokeObjectURL(received.url);received=null;}
    $('screen-image').removeAttribute('src');$('screen-image').hidden=true;
    const video=$('screen-video');video.pause();video.removeAttribute('src');video.load();video.hidden=true;
    $('screen-download').removeAttribute('href');$('screen-download').removeAttribute('download');
    $('screen-received').hidden=true;
  }
  async function receiveFile(){
    if(receiving||received||!auth||share?.state!=='ready')return;
    const item={id:share.id,token:auth,format:share.format,size:share.size,name:share.name,abort:new AbortController()};
    if(!['jpg','webm'].includes(item.format)||typeof item.name!=='string'||!/^screen-[0-9a-f-]+\.(jpg|webm)$/.test(item.name))return;
    receiving=item;update();
    const deadline=setTimeout(()=>item.abort.abort(),60000);
    try{
      const response=await post('screen-download',item.id,item.token,item.abort.signal);
      const blob=await receiveBytes(response,item.format==='jpg'?maxFrame:maxVideo,item.format==='jpg'?'image/jpeg':'video/webm',item.size);
      if(receiving!==item||share?.id!==item.id||auth!==item.token)return;
      const url=URL.createObjectURL(blob);received={id:item.id,url};
      const media=$(item.format==='jpg'?'screen-image':'screen-video');media.src=url;media.hidden=false;
      $('screen-download').href=url;$('screen-download').download=item.name;
      $('screen-received').hidden=false;
    }catch(error){if(receiving===item)showError(error);}
    finally{clearTimeout(deadline);if(receiving===item)receiving=null;update();}
  }
  function update(){
    $('screen-preview-status').textContent=capture?labels[capture.mode]+' · '+(viewer?'Viewing live':capture.state==='active'&&capture.mode==='preview'?'Host sharing; select View':capture.state==='active'?'Host capturing locally':capture.state):'No screen action enabled by the host.';
    $('screen-view').hidden=!!viewer||capture?.mode!=='preview'||capture.state!=='active'||!capture.frameReady;
    $('screen-stop-view').hidden=!viewer;
    $('screen-finish-video').hidden=capture?.mode!=='record'||capture.state!=='active';
    $('screen-file-status').textContent=share?(share.format==='jpg'?'Screenshot':'WebM video')+' · '+(received?'Received':receiving?'Receiving':share.state):'No screen file shared by the host.';
    $('screen-receive').hidden=!!received||!!receiving||share?.state!=='ready';
    $('screen-received').hidden=!received;
  }
  window.screenController={
    render(available,nextCapture,nextShare,token){
      if(viewer&&(nextCapture?.id!==viewer.id||nextCapture.state!=='active'||nextCapture.mode!=='preview'||token!==viewer.token))closeViewer();
      if(share?.id!==nextShare?.id||auth!==token)clearFile();
      auth=token;capture=nextCapture||null;share=nextShare||null;
      $('screen-panel').hidden=!available;update();
    },
    reset(){closeViewer();clearFile();capture=null;share=null;auth=null;update();}
  };
  $('screen-finish-video').addEventListener('click',async()=>{
    const item=capture,token=auth;
    if(!item||item.mode!=='record'||item.state!=='active'||!token)return;
    $('screen-finish-video').disabled=true;
    try{
      const response=await post('screen-finish',item.id,token);
      if(!response.ok)throw new Error('No locally started video to finish');
      if(capture?.id===item.id&&auth===token){capture={...capture,state:'finishing'};update();}
    }catch(error){showError(error);}finally{$('screen-finish-video').disabled=false;}
  });
  $('screen-view').addEventListener('click',startViewer);$('screen-stop-view').addEventListener('click',()=>stopViewer(true));$('screen-receive').addEventListener('click',receiveFile);
  document.addEventListener('visibilitychange',()=>{if(document.visibilityState!=='visible'&&viewer)stopViewer(true);});
  window.addEventListener('pagehide',()=>{if(viewer)stopViewer(true);window.screenController.reset();});
})();
