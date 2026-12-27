'use strict';
// Synthetic recognition output only; the real model has its own CI smoke test.
const fs=require('node:fs/promises');
const {setTimeout:delay}=require('node:timers/promises');
const {PairingService}=require('../../companion/pairing');
const {OfflineTranscriptions}=require('../../companion/transcription');
const {TranscriptShares}=require('../../companion/transcript-shares');
const {openAudioFile}=require('../../companion/audio-file');
const {startCompanion}=require('../../companion/server');

(async()=>{
  const filename=process.env.TEST_WAV;
  const file=await openAudioFile(filename);await file.handle.close();
  const record={id:'fixture-recording',source:'microphone',filename,identity:file.identity};
  const service=new PairingService({audioStatus:()=>[]});
  let visible=true,launches=0;service.hostPresence(true);
  const manager=new OfflineTranscriptions({
    getRecording:id=>id===record.id?record:null,
    isAllowed:(id,source,recipient)=>{
      const s=service.hostStatus();
      return visible&&s.controller?.id===recipient&&s.approved.some(r=>r.id===id&&r.source===source&&r.mode==='transcribe');
    },
    run:async({signal,onStage})=>{
      launches++;onStage('normalizing');await delay(50,null,{signal});onStage('transcribing');await delay(50,null,{signal});
      return{text:'Hello world. हिंदी <b>literal</b>',duration:1,language:'en'};
    },
    onFinish:id=>service.stopScope(id)
  });
  const shares=new TranscriptShares({getResult:id=>manager.getResult(id),getControllerId:()=>visible?service.hostStatus().controller?.id??null:null});
  const controllerTls=process.env.TEST_TLS_CERT?{
    address:'127.0.0.1',cert:await fs.readFile(process.env.TEST_TLS_CERT),key:await fs.readFile(process.env.TEST_TLS_KEY)
  }:null;
  const runtime=await startCompanion({hostHttp:false,service,transcriptShares:shares,controllerTls});
  const timer=setInterval(()=>{service.hostPresence(visible);manager.reconcile();},100);
  process.on('message',async m=>{
    try{
      let data;
      switch(m.action){
        case 'invite':data=service.issueInvite();break;
        case 'approve-pair':data=service.approvePair(service.hostStatus().pairing.id).controller;break;
        case 'approve-scope':data=service.approveScope(m.scopeId);break;
        case 'start':data=manager.start({recordingId:record.id,scopeId:m.scopeId,controllerId:m.controllerId});break;
        case 'offer':data=shares.offer(m.resultId,m.controllerId);break;
        case 'revoke':data=shares.revoke();break;
        case 'hide':visible=false;service.hostPresence(false);manager.stop();shares.revoke();data=true;break;
        case 'show':visible=true;service.hostPresence(true);data=true;break;
        case 'status':data={...manager.snapshot(),policy:service.hostStatus(),launches,share:shares.hostStatus()};break;
        case 'stop':clearInterval(timer);await manager.stopAll();await runtime.close();process.send({id:m.id,data:true},()=>process.exit(0));return;
        default:throw new Error('Unknown test host action');
      }
      process.send({id:m.id,data});
    }catch(error){process.send({id:m.id,error:error.message});}
  });
  process.send({url:runtime.controllerUrl,hostUrl:runtime.hostUrl});
})().catch(error=>process.send({error:error.message},()=>process.exit(1)));
