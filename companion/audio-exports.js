'use strict';
const {randomUUID}=require('node:crypto');
const {performance}=require('node:perf_hooks');
const {Readable}=require('node:stream');
const {pipeline}=require('node:stream/promises');
const {openAudioFile,assertUnchanged,MAX_AUDIO_FILE_BYTES}=require('./audio-file');

const SOURCES=new Set(['microphone','system-audio']);
const CHUNK=64*1024;
class AudioExports {
  #offer=null; #record; #controller; #clock; #readyMs; #transferMs; #change;
  constructor({getRecording,getControllerId,clock=()=>performance.now(),readyMs=120000,transferMs=300000,onChange=()=>{}}={}){
    if(typeof getRecording!=='function'||typeof getControllerId!=='function'||typeof clock!=='function'||
       !Number.isFinite(readyMs)||readyMs<=0||!Number.isFinite(transferMs)||transferMs<=0)throw new Error('Invalid local export configuration');
    this.#record=getRecording;this.#controller=getControllerId;this.#clock=clock;
    this.#readyMs=readyMs;this.#transferMs=transferMs;this.#change=onChange;
  }
  // Host-only explicit file selection, plus the pairing ID shown to the local user.
  offer(recordingId,controllerId){
    this.reconcile();
    if(typeof controllerId!=='string'||this.#controller()!==controllerId)throw new Error('Select a recording for the current visible paired session');
    if(this.#offer)throw new Error('Revoke the existing audio share first');
    const r=this.#record(recordingId);
    if(!r||!SOURCES.has(r.source)||!r.identity||!Number.isSafeInteger(r.size)||r.size<44||r.size>MAX_AUDIO_FILE_BYTES)throw new Error('Select a finalized audio recording');
    const id=randomUUID();
    this.#offer={id,controllerId,recordingId:r.id,source:r.source,name:r.source+'-'+id+'.wav',
      size:r.size,filename:r.filename,identity:{...r.identity},state:'ready',until:this.#clock()+this.#readyMs,abort:null};
    this.#change();
    return this.hostStatus();
  }
  #public(o){return{id:o.id,source:o.source,name:o.name,size:o.size,state:o.state};}
  hostStatus(){
    this.reconcile();
    const o=this.#offer;
    return o?{...this.#public(o),recordingId:o.recordingId,controllerId:o.controllerId}:null;
  }
  controllerStatus(controllerId){
    this.reconcile();
    const o=this.#offer;
    return o&&o.controllerId===controllerId?this.#public(o):null;
  }
  revoke(id=null){
    const o=this.#offer;
    if(!o||(id!==null&&id!==o.id))return false;
    this.#offer=null;
    o.abort?.abort(new Error('Audio share revoked'));
    this.#change();
    return true;
  }
  reconcile(){
    const o=this.#offer;
    if(o&&(this.#clock()>=o.until||this.#controller()!==o.controllerId))this.revoke(o.id);
  }
  #require(o){
    this.reconcile();
    if(this.#offer!==o||o.abort?.signal.aborted)throw new Error('Audio share is no longer approved');
  }
  // One read per locally approved offer, consumed before any asynchronous I/O.
  // The response is bounded by the finalized size and rechecks authorization
  // and the pinned file identity around every read. No path is client supplied.
  async transfer(id,controllerId,res,headers={}){
    this.reconcile();
    const o=this.#offer;
    if(!o||o.id!==id||o.controllerId!==controllerId||o.state!=='ready')throw new Error('Audio share is not available');
    o.state='transferring';o.until=this.#clock()+this.#transferMs;o.abort=new AbortController();
    this.#change();
    let handle;
    const disconnected=()=>{if(!res.writableFinished)o.abort.abort(new Error('Controller disconnected'));};
    res.once('close',disconnected);
    try{
      const file=await openAudioFile(o.filename,o.identity);
      handle=file.handle;
      this.#require(o);
      if(file.size!==o.size)throw new Error('The finalized WAV has changed');
      const chunks=async function*(self){
        for(let pos=0;pos<o.size;){
          self.#require(o);
          await assertUnchanged(handle,o.identity);
          const data=Buffer.allocUnsafe(Math.min(CHUNK,o.size-pos));
          const {bytesRead}=await handle.read(data,0,data.length,pos);
          await assertUnchanged(handle,o.identity);
          self.#require(o);
          if(bytesRead!==data.length)throw new Error('The finalized WAV has changed');
          pos+=bytesRead;
          yield data;
        }
      };
      res.writeHead(200,{...headers,'Content-Type':'audio/wav','Content-Length':String(o.size),
        'Content-Disposition':'attachment; filename="'+o.name+'"','Accept-Ranges':'none'});
      // Backpressure is handled by pipeline. A separate reconcile timer
      // cancels stalled sockets even when the generator is not being polled.
      await pipeline(Readable.from(chunks(this),{objectMode:false,highWaterMark:CHUNK}),res,{signal:o.abort.signal});
      if(this.#offer===o){o.state='sent';o.abort=null;this.#change();}
    }catch(error){
      if(this.#offer===o)this.revoke(o.id);
      if(res.headersSent){res.destroy();return;}
      // Keep filesystem information out of the controller error.
      throw new Error(error.message==='The finalized WAV is unavailable or has changed'?'The shared recording is unavailable or has changed':'Audio transfer was not completed');
    }finally{
      res.removeListener('close',disconnected);
      if(handle)await handle.close().catch(()=>{});
    }
  }
}
module.exports={AudioExports};
