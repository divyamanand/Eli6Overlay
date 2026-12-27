'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {spawnSync,execFileSync}=require('node:child_process');
const {OfflineTranscriptions,transcribeWav,validateNormalizedWav,MAX_TEXT_BYTES}=require('../../companion/transcription');
const {TranscriptShares}=require('../../companion/transcript-shares');
const {startCompanion}=require('../../companion/server');
const {openAudioFile}=require('../../companion/audio-file');
const {makeSilence}=require('./audio-export-test-utils');
const {until}=require('./live-test-utils');
const {parse}=require('../../companion/transcribe-cli');

const sample='Hello world. हिंदी <b>literal</b>';
async function wav(t){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'companion-transcript-test-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const {file,data}=await makeSilence(root);
  const opened=await openAudioFile(file);await opened.handle.close();
  return {root,file,data,recording:{id:'wav',filename:file,source:'microphone',identity:opened.identity}};
}

test('local start requires approval, matching source and recipient; result is held for review and revoked jobs cannot publish',async t=>{
  const {recording}=await wav(t);
  let allowed=false,launches=0,release;
  const finished=[];
  const manager=new OfflineTranscriptions({
    getRecording:id=>id==='wav'?recording:null,
    isAllowed:(id,source,controller)=>allowed&&id==='scope'&&source==='microphone'&&controller==='recipient',
    run:async({signal,onStage})=>{
      launches++;onStage('normalizing');onStage('transcribing');
      await new Promise(resolve=>{release=resolve;signal.addEventListener('abort',resolve,{once:true});});
      return{text:sample,duration:1,language:'en'};
    },
    onFinish:(id,error)=>finished.push({id,error}),
  });
  const start={recordingId:'wav',scopeId:'scope',controllerId:'recipient',language:'en'};
  assert.throws(()=>manager.start(start),/approved/);
  allowed=true;
  assert.throws(()=>manager.start({...start,controllerId:'another'}),/approved/);
  assert.throws(()=>manager.start({...start,recordingId:'missing'}),/finalized/);
  assert.equal(launches,0);
  const id=manager.start(start);
  assert.equal(manager.snapshot().active.state,'transcribing');
  assert.equal(manager.snapshot().result,null);
  assert.throws(()=>manager.start(start),/existing/);
  release();await until(()=>finished.length===1);
  assert.equal(manager.getResult(id).text,sample);
  assert.equal(manager.snapshot().active,null);
  const canceled=manager.start(start);allowed=false;manager.reconcile();
  await until(()=>finished.length===2);
  assert.equal(manager.getResult(canceled),null);
  assert.equal(manager.getResult(id).text,sample);
  assert.match(finished[1].error,/canceled/);
  assert.equal(manager.discard(id),true);assert.equal(manager.snapshot().result,null);
});

test('transcript share is explicit, bounded, one recipient and one receive; expiry and replacement revoke',async()=>{
  let clock=0,pair='paired',text=sample;
  const manager=new TranscriptShares({getResult:id=>id==='result'?{source:'microphone',text}:null,getControllerId:()=>pair,clock:()=>clock,readyMs:10,receivedMs:20});
  assert.equal(manager.controllerStatus(pair),null);
  assert.throws(()=>manager.offer('result','wrong'),/paired/);
  assert.throws(()=>manager.offer('unknown',pair),/nonempty/);
  text=' '.repeat(5);assert.throws(()=>manager.offer('result',pair),/nonempty/);
  text='x'.repeat(MAX_TEXT_BYTES+1);assert.throws(()=>manager.offer('result',pair),/nonempty/);
  text=sample;
  const share=manager.offer('result',pair);
  assert.deepEqual(Object.keys(manager.controllerStatus(pair)).sort(),['id','name','size','source','state'].sort());
  assert.equal(manager.controllerStatus(pair).size,Buffer.byteLength(sample));
  assert.equal(manager.controllerStatus('wrong'),null);
  assert.throws(()=>manager.receive(share.id,'wrong'),/not available/);
  assert.equal(manager.receive(share.id,pair).text,sample);
  assert.throws(()=>manager.receive(share.id,pair),/not available/);
  assert.equal(manager.hostStatus().state,'sent');clock=20;
  assert.equal(manager.hostStatus(),null);
  const second=manager.offer('result',pair);clock=30;
  assert.throws(()=>manager.receive(second.id,pair),/not available/);
  manager.offer('result',pair);pair='replacement';manager.reconcile();
  assert.equal(manager.hostStatus(),null);
  await assert.rejects(startCompanion({transcriptShares:manager}),/native local host approval/);
});

test('standalone CLI requires explicit file selections and text output',()=>{
  const args=['--input','a.wav','--output','b.txt','--ffmpeg','ffmpeg','--whisper','whisper-cli','--model','model.bin'];
  assert.equal(parse(args)['--input'],'a.wav');
  assert.throws(()=>parse([...args,'--input','other.wav']),/duplicate/);
  assert.throws(()=>parse([...args,'--remote','https://example.com']),/Invalid/);
  assert.throws(()=>parse(args.map(v=>v==='b.txt'?'a.wav':v)),/\.txt/);
});
const hasFfmpeg=process.platform!=='win32'&&spawnSync('ffmpeg',['-version'],{stdio:'ignore'}).status===0;
async function engineFixture(t,{slow=false}={}){
  const fixture=await wav(t);
  const fixtureRoot=await fs.realpath(fixture.root),model=path.join(fixtureRoot,'model.bin'),whisper=path.join(fixtureRoot,'whisper-fixture'),marker=path.join(fixtureRoot,'marker.json');
  await fs.writeFile(model,'synthetic model marker');
  // This fixture validates CLI arguments/PCM and simulates output. It is not a speech model.
  await fs.writeFile(whisper,'#!/usr/bin/env node\n'+
    'const fs=require("node:fs");const a=process.argv.slice(2);const arg=k=>a[a.indexOf(k)+1];'+
    'const b=fs.readFileSync(arg("-f"));if(b.toString("ascii",0,4)!=="RIFF"||b.readUInt16LE(22)!==1||b.readUInt32LE(24)!==16000||b.readUInt16LE(34)!==16||arg("-l")!=="en"||!a.includes("-otxt"))process.exit(4);'+
    'fs.writeFileSync('+JSON.stringify(marker)+',JSON.stringify({cwd:process.cwd(),args:a}));'+
    (slow?'setInterval(()=>{},1000);':'fs.writeFileSync(arg("-of")+".txt",'+JSON.stringify(sample+'\r\n')+');'),{mode:0o700});
  return{...fixture,marker,tools:{ffmpeg:execFileSync('which',['ffmpeg'],{encoding:'utf8'}).trim(),whisper,model}};
}
test('real FFmpeg pipeline with synthetic Whisper executable: exact text, immutable WAV and cleaned temporary files',{skip:!hasFfmpeg},async t=>{
  const f=await engineFixture(t),stages=[];
  const result=await transcribeWav({recording:f.recording,tools:f.tools,language:'en',onStage:s=>stages.push(s)});
  assert.deepEqual(stages,['normalizing','transcribing']);assert.deepEqual(result,{text:sample,duration:1,language:'en'});
  const marker=JSON.parse(await fs.readFile(f.marker,'utf8'));
  await assert.rejects(fs.stat(marker.cwd),{code:'ENOENT'});assert.deepEqual(await fs.readFile(f.file),f.data);
  await fs.rename(f.file,f.file+'.old');await fs.writeFile(f.file,f.data);
  await assert.rejects(transcribeWav({recording:f.recording,tools:f.tools,language:'en'}),/has changed/);
});
test('cancel a running local subprocess and remove temporary PCM and transcript',{skip:!hasFfmpeg,timeout:15000},async t=>{
  const f=await engineFixture(t,{slow:true}),abort=new AbortController();
  const pending=transcribeWav({recording:f.recording,tools:f.tools,language:'en',signal:abort.signal});
  // Install rejection handling before awaiting the marker.
  const rejected=assert.rejects(pending,/cancelled/);
  try{
    const marker=await until(async()=>{try{return JSON.parse(await fs.readFile(f.marker,'utf8'));}catch{return null;}});
    abort.abort(new Error('cancelled'));await rejected;
    await assert.rejects(fs.stat(marker.cwd),{code:'ENOENT'});assert.deepEqual(await fs.readFile(f.file),f.data);
  }finally{abort.abort(new Error('cancelled'));await rejected;}
});
test('normalized WAV validator rejects invalid format and bounds',async t=>{
  const f=await wav(t);
  assert.equal(await validateNormalizedWav(f.file),1);
  const bad=Buffer.from(f.data);bad.writeUInt32LE(48000,24);await fs.writeFile(f.file,bad);
  await assert.rejects(validateNormalizedWav(f.file),/16 kHz mono/);
});
