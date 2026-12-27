'use strict';
// Test supervisor's IPC stands in for the local native controls. Bytes are
// generated synthetic images/videos, never a real desktop or microphone.
const fs=require('node:fs/promises');
const path=require('node:path');
const {PairingService}=require('../../companion/pairing');
const {ScreenCapture,ScreenFiles}=require('../../companion/screen-capture');
const {startCompanion}=require('../../companion/server');
const {JPEG,WEBM}=require('./screen-test-media');
(async()=>{
  const root=path.dirname(process.env.TEST_WAV),service=new PairingService();
  let visible=true,display='fixture-display',finishRequests=0;
  service.hostPresence(true);
  const files=new ScreenFiles({getControllerId:()=>visible?service.hostStatus().controller?.id??null:null});
  const capture=new ScreenCapture({
    isAllowed:(scopeId,mode,recipient,id)=>{const s=service.hostStatus();return visible&&id===display&&s.controller?.id===recipient&&s.approved.some(r=>r.id===scopeId&&r.source==='screen'&&r.mode===mode);},
    save:selection=>files.save(selection),onStop:({scopeId})=>service.stopScope(scopeId),
    onFinishRequest:id=>{finishRequests++;capture.complete(id,WEBM).catch(()=>{});}
  });
  const controllerTls=process.env.TEST_TLS_CERT?{address:'127.0.0.1',cert:await fs.readFile(process.env.TEST_TLS_CERT),key:await fs.readFile(process.env.TEST_TLS_KEY)}:null;
  const runtime=await startCompanion({hostHttp:false,service,screenCapture:capture,screenFiles:files,controllerTls});
  const timer=setInterval(()=>{
    service.hostPresence(visible);capture.reconcile();files.reconcile();
    const state=capture.hostStatus();if(state?.mode==='preview'&&state.state==='active')capture.publish(state.id,JPEG);
  },500);
  process.on('message',async m=>{
    try{
      let data;
      switch(m.action){
        case 'invite':data=service.issueInvite();break;
        case 'approve-pair':data=service.approvePair(service.hostStatus().pairing.id).controller;break;
        case 'approve-scope':data=service.approveScope(m.scopeId);break;
        case 'arm':data=capture.arm({scopeId:m.scopeId,controllerId:m.controllerId,mode:m.mode,displayId:display,root});break;
        case 'start':capture.reserve(m.captureId);data=capture.activate(m.captureId);if(data.mode==='preview')capture.publish(data.id,JPEG);break;
        case 'complete':data=await capture.complete(m.captureId,m.format==='jpg'?JPEG:WEBM);break;
        case 'offer':data=files.offer(m.recordingId,m.controllerId);break;
        case 'revoke':data=files.revoke();break;
        case 'stop-scope':data=capture.stop(m.scopeId);break;
        case 'move':display='other-display';capture.reconcile();data=true;break;
        case 'hide':visible=false;service.hostPresence(false);capture.reconcile();files.reconcile();data=true;break;
        case 'show':visible=true;service.hostPresence(true);data=true;break;
        case 'status':data={capture:capture.hostStatus(),files:files.snapshot(),policy:service.hostStatus(),finishRequests};break;
        case 'stop':clearInterval(timer);await runtime.close();process.send({id:m.id,data:true},()=>process.exit(0));return;
        default:throw new Error('Unknown test supervisor action');
      }
      process.send({id:m.id,data});
    }catch(error){process.send({id:m.id,error:error.message});}
  });
  process.send({url:runtime.controllerUrl,hostUrl:runtime.hostUrl});
})().catch(error=>process.send({error:error.message},()=>process.exit(1)));
