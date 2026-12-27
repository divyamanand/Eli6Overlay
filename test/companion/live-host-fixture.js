'use strict';
// A separate process represents native local approvals over IPC only.
// The production network interface cannot invoke these test host actions.
const fs=require('node:fs/promises');
const path=require('node:path');
const {spawn}=require('node:child_process');
const {PairingService}=require('../../companion/pairing');
const {LiveAudio}=require('../../companion/live-audio');
const {startCompanion}=require('../../companion/server');

(async()=>{
  const service=new PairingService({audioStatus:()=>[]}),launches=[],finished=[];
  let visible=true;
  service.hostPresence(true);
  const liveAudio=new LiveAudio({
    isAllowed:(id,source,controllerId)=>{
      const status=service.hostStatus();
      return visible&&status.controller?.id===controllerId&&status.approved.some(r=>r.id===id&&r.source===source&&r.mode==='listen');
    },
    launch:args=>{
      launches.push(args);
      return spawn(process.execPath,[path.join(__dirname,'live-worker-fixture.js'),process.env.TEST_LIVE_MODE||'normal'],{stdio:['pipe','pipe','pipe']});
    },
    onFinish:(id,reason)=>{finished.push({id,reason});service.stopScope(id);}
  });
  const controllerTls=process.env.TEST_TLS_CERT?{
    address:'127.0.0.1',cert:await fs.readFile(process.env.TEST_TLS_CERT),key:await fs.readFile(process.env.TEST_TLS_KEY)
  }:null;
  const runtime=await startCompanion({hostHttp:false,service,liveAudio,controllerTls});
  const timer=setInterval(()=>service.hostPresence(visible),250);
  process.on('message',async m=>{
    try{
      let data;
      switch(m.action){
        case 'invite':data=service.issueInvite();break;
        case 'approve-pair':data=service.approvePair(service.hostStatus().pairing.id).controller;break;
        case 'approve-scope':data=service.approveScope(m.scopeId);break;
        case 'arm':data=liveAudio.arm({id:m.scopeId,source:m.source,controllerId:m.controllerId});break;
        case 'stop-scope':service.stopScope(m.scopeId);liveAudio.stop(m.scopeId);data=true;break;
        case 'hide':visible=false;service.hostPresence(false);liveAudio.stopAll();data=true;break;
        case 'status':data={live:liveAudio.hostStatus(),launches,finished,policy:service.hostStatus()};break;
        case 'stop':clearInterval(timer);await runtime.close();process.send({id:m.id,data:true},()=>process.exit(0));return;
        default:throw new Error('Unknown test host action');
      }
      process.send({id:m.id,data});
    }catch(error){process.send({id:m.id,error:error.message});}
  });
  process.send({url:runtime.controllerUrl,hostUrl:runtime.hostUrl});
})().catch(error=>process.send({error:error.message},()=>process.exit(1)));
