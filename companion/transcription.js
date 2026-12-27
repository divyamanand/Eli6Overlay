'use strict';

const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {randomUUID}=require('node:crypto');
const {spawn}=require('node:child_process');
const {Readable}=require('node:stream');
const {pipeline}=require('node:stream/promises');
const {openAudioFile,assertUnchanged}=require('./audio-file');

const MAX_TEXT_BYTES=64*1024;
const MAX_NORMALIZED_BYTES=2*16000*601;
const MAX_JOB_MS=30*60*1000;
const SOURCES=new Set(['microphone','system-audio']);
const validLanguage=language=>language==='auto'||typeof language==='string'&&/^[a-z]{2,3}$/.test(language);

async function localFile(value,label,extension=null){
  if(typeof value!=='string'||!path.isAbsolute(value))throw new Error('Select the local '+label+' file');
  try{
    const resolved=await fs.realpath(value),stat=await fs.stat(resolved);
    if(!stat.isFile()||!stat.size||extension&&path.extname(resolved).toLowerCase()!==extension)throw new Error();
    return resolved;
  }catch{throw new Error('The local '+label+' file is unavailable or invalid');}
}
async function resolveTools({ffmpeg,whisper,model}={}){
  return {ffmpeg:await localFile(ffmpeg,'FFmpeg'),whisper:await localFile(whisper,'whisper-cli'),model:await localFile(model,'Whisper model','.bin')};
}

// Fixed local executables/arguments; never a shell, network service, remote
// command, or user-supplied executable flag. No subprocess logs are exposed.
async function runLocal(executable,args,{cwd,input=null,signal,label}){
  signal.throwIfAborted();
  const child=spawn(executable,args,{cwd,shell:false,stdio:[input?'pipe':'ignore','ignore','ignore'],windowsHide:true});
  let failure=null,killTimer=null;
  const closed=new Promise(resolve=>{
    child.once('error',()=>{failure=new Error(label+' could not start');});
    child.once('close',(code,killSignal)=>resolve({code,killSignal}));
  });
  const terminate=()=>{
    try{child.kill();}catch{}
    if(!killTimer){killTimer=setTimeout(()=>{try{child.kill('SIGKILL');}catch{}},2000);killTimer.unref?.();}
    child.stdin?.destroy();
  };
  const abort=()=>terminate();
  signal.addEventListener('abort',abort,{once:true});
  if(signal.aborted)terminate();
  const feeding=input?pipeline(Readable.from(input,{objectMode:false,highWaterMark:65536}),child.stdin,{signal}).catch(()=>{
    failure ||= new Error(label+' could not read the completed WAV');terminate();
  }):Promise.resolve();
  try{
    const [{code}]=await Promise.all([closed,feeding]);
    signal.throwIfAborted();
    if(failure)throw failure;
    if(code!==0)throw new Error(label+' failed. Check the local executable and model.');
  }finally{signal.removeEventListener('abort',abort);clearTimeout(killTimer);}
}

async function* verifiedChunks(file,signal){
  for(let offset=0;offset<file.size;){
    signal.throwIfAborted();
    await assertUnchanged(file.handle,file.identity);
    const chunk=Buffer.allocUnsafe(Math.min(65536,file.size-offset));
    const {bytesRead}=await file.handle.read(chunk,0,chunk.length,offset);
    await assertUnchanged(file.handle,file.identity);
    if(bytesRead!==chunk.length)throw new Error('The completed WAV changed');
    offset+=bytesRead;signal.throwIfAborted();yield chunk;
  }
}

// FFmpeg writes a normal RIFF/WAV. Reject truncated/overlong normalization or
// a wrong format before invoking Whisper, rather than silently losing audio.
async function validateNormalizedWav(filename){
  const handle=await fs.open(filename,'r');
  try{
    const stat=await handle.stat();
    if(!stat.isFile()||stat.size<44||stat.size>MAX_NORMALIZED_BYTES+65536)throw new Error('Unsupported normalized WAV size');
    const header=Buffer.alloc(Math.min(65536,stat.size));
    const {bytesRead}=await handle.read(header,0,header.length,0);
    if(bytesRead!==header.length||header.toString('ascii',0,4)!=='RIFF'||header.toString('ascii',8,12)!=='WAVE'||
      header.readUInt32LE(4)+8!==stat.size)throw new Error('Invalid normalized WAV');
    let validFormat=false,dataBytes=0;
    for(let pos=12;pos+8<=header.length;){
      const tag=header.toString('ascii',pos,pos+4),size=header.readUInt32LE(pos+4),start=pos+8;
      if(start+size>stat.size)throw new Error('Truncated normalized WAV');
      if(tag==='fmt '&&size>=16&&start+16<=header.length){
        validFormat=header.readUInt16LE(start)===1&&header.readUInt16LE(start+2)===1&&header.readUInt32LE(start+4)===16000&&
          header.readUInt32LE(start+8)===32000&&header.readUInt16LE(start+12)===2&&header.readUInt16LE(start+14)===16;
      }
      if(tag==='data'){dataBytes=size;break;}
      pos=start+size+(size%2);
    }
    if(!validFormat||!dataBytes||dataBytes%2||dataBytes>MAX_NORMALIZED_BYTES)throw new Error('Expected a complete 16 kHz mono PCM recording of at most ten minutes');
    return dataBytes/32000;
  }finally{await handle.close();}
}

async function readTranscript(filename){
  const stat=await fs.lstat(filename);
  if(!stat.isFile()||stat.isSymbolicLink()||stat.size>MAX_TEXT_BYTES)throw new Error('Transcript exceeded the local text limit');
  const data=await fs.readFile(filename);
  if(data.length>MAX_TEXT_BYTES)throw new Error('Transcript exceeded the local text limit');
  const text=new TextDecoder('utf-8',{fatal:true}).decode(data).replace(/\r\n?/g,'\n').trim();
  if(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text))throw new Error('Unexpected control characters in the transcript');
  return text;
}

// Works with a finalized native recording or an explicitly selected local WAV
// in the standalone controller CLI. No inference request leaves the device.
async function transcribeWav({recording,tools,language='auto',signal,onStage=()=>{},timeoutMs=MAX_JOB_MS}={}){
  if(!recording||typeof recording.filename!=='string'||!validLanguage(language)||
     !Number.isFinite(timeoutMs)||timeoutMs<=0||timeoutMs>MAX_JOB_MS)throw new Error('Invalid local transcription selection');
  const timeout=AbortSignal.timeout(timeoutMs);
  const active=signal?AbortSignal.any([signal,timeout]):timeout;
  active.throwIfAborted();
  const installed=await resolveTools(tools);
  const temp=await fs.mkdtemp(path.join(os.tmpdir(),'companion-transcribe-'));
  let file;
  try{
    active.throwIfAborted();
    file=await openAudioFile(recording.filename,recording.identity||null);
    const normalized=path.join(temp,'normalized.wav'),base=path.join(temp,'transcript');
    onStage('normalizing');
    await runLocal(installed.ffmpeg,['-nostdin','-hide_banner','-loglevel','error','-xerror',
      '-protocol_whitelist','pipe,file','-f','wav','-i','pipe:0','-map','0:a:0','-vn','-sn','-dn',
      '-t','602','-ac','1','-ar','16000','-c:a','pcm_s16le','-f','wav','-n',normalized],
      {cwd:temp,input:verifiedChunks(file,active),signal:active,label:'Audio normalization'});
    await assertUnchanged(file.handle,file.identity);await file.handle.close();file=null;
    const duration=await validateNormalizedWav(normalized);
    active.throwIfAborted();onStage('transcribing');
    await runLocal(installed.whisper,['-m',installed.model,'-f',normalized,'-l',language,'-t',
      String(Math.max(1,Math.min(8,os.availableParallelism()))),'-otxt','-of',base,'-nt','-np'],
      {cwd:temp,signal:active,label:'Offline transcription'});
    active.throwIfAborted();
    const text=await readTranscript(base+'.txt');
    active.throwIfAborted();
    return {text,duration,language};
  }finally{
    if(file)await file.handle.close().catch(()=>{});
    await fs.rm(temp,{recursive:true,force:true});
  }
}

class OfflineTranscriptions {
  #job=null; #result=null; #get; #allowed; #run; #change; #finish;
  constructor({getRecording,isAllowed,run=transcribeWav,onChange=()=>{},onFinish=()=>{}}={}){
    if(typeof getRecording!=='function'||typeof isAllowed!=='function'||typeof run!=='function')throw new Error('Invalid local transcription configuration');
    this.#get=getRecording;this.#allowed=isAllowed;this.#run=run;this.#change=onChange;this.#finish=onFinish;
  }
  snapshot(){
    const job=this.#job;
    return {active:job?{id:job.id,scopeId:job.scopeId,recordingId:job.recordingId,source:job.source,state:job.state}:null,
      result:this.#result?{...this.#result}:null};
  }
  getResult(id){return this.#result?.id===id?{...this.#result}:null;}
  start({recordingId,scopeId,controllerId,tools,language='auto'}){
    const recording=this.#get(recordingId);
    if(this.#job)throw new Error('Stop the existing transcription first');
    if(!recording||!recording.identity||!SOURCES.has(recording.source)||
       !this.#allowed(scopeId,recording.source,controllerId)||!validLanguage(language))throw new Error('Select a finalized WAV for the approved transcription request');
    const job={id:randomUUID(),scopeId,controllerId,recordingId,source:recording.source,state:'preparing',cancel:new AbortController(),done:null};
    this.#job=job;this.#change();
    job.done=this.#work(job,recording,tools,language);
    return job.id;
  }
  async #work(job,recording,tools,language){
    let error=null;
    try{
      const result=await this.#run({recording,tools,language,signal:job.cancel.signal,onStage:state=>{
        job.cancel.signal.throwIfAborted();
        if(!this.#allowed(job.scopeId,job.source,job.controllerId))throw new Error('Transcription approval ended');
        job.state=state;this.#change();
      }});
      job.cancel.signal.throwIfAborted();
      if(!this.#allowed(job.scopeId,job.source,job.controllerId))throw new Error('Transcription approval ended');
      if(typeof result.text!=='string'||Buffer.byteLength(result.text)>MAX_TEXT_BYTES)throw new Error('Invalid transcript output');
      this.#result={id:job.id,recordingId:job.recordingId,source:job.source,text:result.text,language:result.language,duration:result.duration};
    }catch(e){error=job.cancel.signal.aborted?'Transcription canceled.':e.message;}
    finally{
      this.#job=null;this.#finish(job.scopeId,error);this.#change();
    }
  }
  reconcile(){
    const job=this.#job;
    if(job&&!this.#allowed(job.scopeId,job.source,job.controllerId))this.stop(job.scopeId);
  }
  stop(scopeId=null){
    const job=this.#job;
    if(!job||(scopeId!==null&&job.scopeId!==scopeId)||job.cancel.signal.aborted)return;
    job.state='stopping';job.cancel.abort(new Error('Transcription canceled'));this.#change();
  }
  async stopAll(){const job=this.#job;this.stop();await job?.done;}
  discard(id){
    if(this.#result?.id!==id)return false;
    this.#result=null;this.#change();return true;
  }
}
module.exports={OfflineTranscriptions,transcribeWav,resolveTools,validateNormalizedWav,MAX_TEXT_BYTES,validLanguage};
