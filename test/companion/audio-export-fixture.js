'use strict';
// Synthetic WAV only. The test supervisor represents the visible local host
// through a private child-process IPC channel, never a network admin route.
const fs=require('node:fs/promises');
const {PairingService}=require('../../companion/pairing');
const {AudioExports}=require('../../companion/audio-exports');
const {openAudioFile}=require('../../companion/audio-file');
const {startCompanion}=require('../../companion/server');

(async()=>{
  const filename=process.env.TEST_WAV;
  const file=await openAudioFile(filename);
  await file.handle.close();
  const record={id:'fixture-recording',source:'microphone',filename,size:file.size,identity:file.identity};
  const service=new PairingService({audioStatus:()=>[]});
  let visible=true;
  service.hostPresence(true);
  const exports=new AudioExports({
    getRecording:id=>id===record.id?record:null,
    getControllerId:()=>visible?service.hostStatus().controller?.id??null:null,
  });
  const controllerTls=process.env.TEST_TLS_CERT?{
    address:'127.0.0.1',cert:await fs.readFile(process.env.TEST_TLS_CERT),key:await fs.readFile(process.env.TEST_TLS_KEY)
  }:null;
  const runtime=await startCompanion({hostHttp:false,service,audioExports:exports,controllerTls});
  const timer=setInterval(()=>service.hostPresence(visible),250);
  process.on('message',async message=>{
    try{
      let data;
      switch(message.action){
        case 'invite':data=service.issueInvite();break;
        case 'approve-pair':data=service.approvePair(service.hostStatus().pairing.id).controller;break;
        case 'offer':data=exports.offer(message.recordingId||record.id,message.controllerId);break;
        case 'revoke':data=exports.revoke();break;
        case 'hide':visible=false;service.hostPresence(false);exports.revoke();data=true;break;
        case 'show':visible=true;service.hostPresence(true);data=true;break;
        case 'status':data=exports.hostStatus();break;
        case 'stop':clearInterval(timer);await runtime.close();process.send({id:message.id,data:true},()=>process.exit(0));return;
        default:throw new Error('Unknown test host action');
      }
      process.send({id:message.id,data});
    }catch(error){process.send({id:message.id,error:error.message});}
  });
  process.send({url:runtime.controllerUrl,hostUrl:runtime.hostUrl});
})().catch(error=>{process.send({error:error.message},()=>process.exit(1));});
