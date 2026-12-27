'use strict';
const {randomUUID}=require('node:crypto');
const {performance}=require('node:perf_hooks');
const {Readable}=require('node:stream');
const {pipeline}=require('node:stream/promises');
const {MediaFiles}=require('./media-files');

const MAX_FRAME=768*1024,MAX_VIDEO=24*1024*1024;
const MODES=new Set(['preview','screenshot','record']);
const modeLabel=mode=>({preview:'live preview',screenshot:'screenshot',record:'video recording'}[mode]);
function bytes(value,max){
  if(!(value instanceof Uint8Array)||!value.byteLength||value.byteLength>max)throw new Error('Invalid screen media size');
  return Buffer.from(value);
}
function jpeg(value){
  const data=bytes(value,MAX_FRAME);
  if(data.length<10||data[0]!==255||data[1]!==216||data.at(-2)!==255||data.at(-1)!==217)throw new Error('Invalid JPEG frame');
  return data;
}
function video(value){
  const data=bytes(value,MAX_VIDEO);
  if(data.length<32||!data.subarray(0,4).equals(Buffer.from([0x1a,0x45,0xdf,0xa3])))throw new Error('Invalid WebM recording');
  return data;
}

// Host-local screen capture lease. Controller routes only consume an existing
// preview; they cannot arm, choose a display, grant media or publish a frame.
class ScreenCapture{
  #active=null; #allowed; #clock; #change; #stop; #save; #finishRequest;
  constructor({isAllowed,save,clock=()=>performance.now(),onChange=()=>{},onStop=()=>{},onFinishRequest=()=>{}}={}){
    if(typeof isAllowed!=='function'||typeof save!=='function'||typeof clock!=='function')throw new Error('Invalid screen capture configuration');
    this.#allowed=isAllowed;this.#clock=clock;this.#change=onChange;this.#stop=onStop;this.#save=save;this.#finishRequest=onFinishRequest;
  }
  hostStatus(){
    this.reconcile();const a=this.#active;
    return a?{id:a.id,scopeId:a.scopeId,controllerId:a.controllerId,displayId:a.displayId,mode:a.mode,state:a.finishRequested?'finishing':a.state}:null;
  }
  controllerStatus(controllerId){
    this.reconcile();const a=this.#active;
    return a&&a.controllerId===controllerId?{id:a.id,scopeId:a.scopeId,mode:a.mode,state:a.finishRequested?'finishing':a.state,frameReady:a.mode==='preview'&&!!a.frame&&this.#clock()-a.frameAt<3000}:null;
  }
  arm({scopeId,controllerId,displayId,mode,root=null}){
    this.reconcile();
    if(this.#active)throw new Error('Stop the current screen action first');
    if(!MODES.has(mode)||typeof displayId!=='string'||!displayId||!this.#allowed(scopeId,mode,controllerId,displayId))throw new Error('Screen capture requires a visible local host and matching approval');
    if(mode!=='preview'&&!root)throw new Error('Choose a local screen media folder first');
    const a={id:randomUUID(),scopeId,controllerId,displayId,mode,root,state:'armed',until:this.#clock()+30000,frame:null,frameAt:-Infinity,transfer:null,finishRequested:false};
    this.#active=a;this.#change();return this.hostStatus();
  }
  #require(id,state){
    this.reconcile();const a=this.#active;
    if(!a||a.id!==id||a.state!==state)throw new Error('Screen capture is not locally enabled');
    return a;
  }
  reserve(id){const a=this.#require(id,'armed');a.state='starting';a.until=this.#clock()+15000;this.#change();return this.hostStatus();}
  activate(id){
    const a=this.#require(id,'starting');a.state='active';
    a.until=this.#clock()+(a.mode==='preview'?600000:a.mode==='record'?65000:15000);
    this.#change();return this.hostStatus();
  }
  publish(id,value){
    const a=this.#require(id,'active');
    if(a.mode!=='preview')throw new Error('This scope is not a preview');
    const now=this.#clock();if(now-a.frameAt<400)return false;
    a.frame=jpeg(value);a.frameAt=now;return true;
  }
  frame(id,controllerId){
    const a=this.#require(id,'active');
    if(a.mode!=='preview'||a.controllerId!==controllerId||!a.frame||this.#clock()-a.frameAt>=3000)throw new Error('No approved fresh screen preview');
    return a.frame;
  }
  async transferFrame(id,controllerId,res,headers){
    const data=this.frame(id,controllerId),a=this.#active;
    if(a.transfer)throw new Error('A preview frame transfer is already in progress');
    const abort=new AbortController();a.transfer=abort;
    const close=()=>{if(!res.writableFinished)abort.abort();};res.once('close',close);
    try{
      const chunks=function*(self){for(let offset=0;offset<data.length;offset+=65536){
        self.#require(id,'active');yield data.subarray(offset,offset+65536);
      }};
      res.writeHead(200,{...headers,'Content-Type':'image/jpeg','Content-Length':String(data.length)});
      await pipeline(Readable.from(chunks(this),{objectMode:false,highWaterMark:65536}),res,{signal:abort.signal});
    }catch{
      if(res.headersSent){res.destroy();return;}
      throw new Error('Screen preview ended');
    }finally{res.removeListener('close',close);if(a.transfer===abort)a.transfer=null;}
  }
  // The controller can stop an already locally started recording and ask
  // the visible host to finalize it. It cannot open or extend a capture.
  requestFinish(id,controllerId){
    const a=this.#require(id,'active');
    if(a.mode!=='record'||a.controllerId!==controllerId||a.finishRequested)throw new Error('No locally started video to finish');
    a.finishRequested=true;a.until=Math.min(a.until,this.#clock()+5000);
    this.#finishRequest(a.id);this.#change();return true;
  }
  async complete(id,value){
    const a=this.#require(id,'active');
    if(a.mode==='preview')throw new Error('Preview is not a recording');
    const format=a.mode==='screenshot'?'jpg':'webm',data=format==='jpg'?jpeg(value):video(value);
    // Stop screen access before any disk operation. Only bytes from the local
    // completed action are persisted; cancellation never publishes partial video.
    this.stop(a.scopeId,'Screen capture completed.');
    return await this.#save({format,data,root:a.root});
  }
  reconcile(){
    const a=this.#active;
    if(a&&(this.#clock()>=a.until||!this.#allowed(a.scopeId,a.mode,a.controllerId,a.displayId)))this.stop(a.scopeId,'Screen capture approval ended.');
  }
  stop(scopeId=null,reason='Screen capture stopped.'){
    const a=this.#active;
    if(!a||(scopeId!==null&&a.scopeId!==scopeId))return false;
    this.#active=null;a.frame=null;a.transfer?.abort();this.#stop({id:a.id,scopeId:a.scopeId,reason});this.#change();return true;
  }
}

// A bounded saved result plus a single, explicit recipient-bound export.
// The bytes sent are the exact captured bytes successfully saved, not arbitrary
// file-path reads. A replacement on disk cannot change what is shared.
class ScreenFiles{
  #saved=null; #offer=null; #saving=false; #controller; #clock; #change; #save;
  constructor({getControllerId,clock=()=>performance.now(),onChange=()=>{},save=(root,format,data)=>new MediaFiles(root).save({source:'screen',format,data})}={}){
    if(typeof getControllerId!=='function'||typeof clock!=='function'||typeof save!=='function')throw new Error('Invalid local screen file configuration');
    this.#controller=getControllerId;this.#clock=clock;this.#change=onChange;this.#save=save;
  }
  snapshot(){const r=this.#saved;return{saving:this.#saving,saved:r?{id:r.id,filename:r.filename,format:r.format,size:r.size}:null,share:this.hostStatus()};}
  async save({root,format,data}){
    if(this.#saving)throw new Error('Wait for the previous screen file to finish saving');
    if(format!=='jpg'&&format!=='webm')throw new Error('Unsupported screen format');
    data=format==='jpg'?jpeg(data):video(data);
    this.#saving=true;this.#change();
    try{
      const result=await this.#save(root,format,data);
      this.#saved={id:randomUUID(),filename:result.filename,format,size:data.length,data};
      return this.snapshot().saved;
    }finally{this.#saving=false;this.#change();}
  }
  #public(o){return{id:o.id,format:o.format,name:o.name,size:o.size,state:o.state};}
  offer(recordingId,controllerId){
    this.reconcile();const r=this.#saved;
    if(!r||r.id!==recordingId||!controllerId||controllerId!==this.#controller()||this.#offer)throw new Error('Select the saved screen file for the current visible paired device; revoke any previous share first');
    const id=randomUUID();
    this.#offer={id,recordingId,controllerId,format:r.format,name:'screen-'+id+'.'+r.format,size:r.size,data:r.data,state:'ready',until:this.#clock()+120000,abort:null};
    this.#change();return this.hostStatus();
  }
  hostStatus(){this.reconcile();const o=this.#offer;return o?{...this.#public(o),recordingId:o.recordingId,controllerId:o.controllerId}:null;}
  controllerStatus(controllerId){this.reconcile();const o=this.#offer;return o&&o.controllerId===controllerId?this.#public(o):null;}
  reconcile(){const o=this.#offer;if(o&&(this.#clock()>=o.until||this.#controller()!==o.controllerId))this.revoke(o.id);}
  revoke(id=null){const o=this.#offer;if(!o||(id!==null&&o.id!==id))return false;this.#offer=null;o.abort?.abort();o.data=null;this.#change();return true;}
  async transfer(id,controllerId,res,headers){
    this.reconcile();const o=this.#offer;
    if(!o||o.id!==id||o.controllerId!==controllerId||o.state!=='ready')throw new Error('Screen file share is not available');
    o.state='transferring';o.until=this.#clock()+300000;o.abort=new AbortController();this.#change();
    const close=()=>{if(!res.writableFinished)o.abort?.abort();};res.once('close',close);
    try{
      const chunks=function*(self){for(let pos=0;pos<o.size;pos+=65536){self.reconcile();if(self.#offer!==o||o.abort.signal.aborted)throw new Error('Screen file share revoked');yield o.data.subarray(pos,pos+65536);}};
      res.writeHead(200,{...headers,'Content-Type':o.format==='jpg'?'image/jpeg':'video/webm','Content-Length':String(o.size),'Content-Disposition':'attachment; filename="'+o.name+'"','Accept-Ranges':'none'});
      await pipeline(Readable.from(chunks(this),{objectMode:false,highWaterMark:65536}),res,{signal:o.abort.signal});
      if(this.#offer===o){o.state='sent';o.data=null;o.abort=null;this.#change();}
    }catch{
      if(this.#offer===o)this.revoke(o.id);
      if(res.headersSent){res.destroy();return;}
      throw new Error('Screen file transfer was not completed');
    }finally{res.removeListener('close',close);}
  }
}
module.exports={ScreenCapture,ScreenFiles,MAX_FRAME,MAX_VIDEO,modeLabel};
