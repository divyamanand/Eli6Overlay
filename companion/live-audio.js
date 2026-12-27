'use strict';
const {spawn}=require('node:child_process');
const {createInterface}=require('node:readline');
const {performance}=require('node:perf_hooks');
const {helperPath}=require('./audio');

const SOURCES=new Set(['microphone','system-audio']);
const validFormat=f=>f?.state==='format'&&f.encoding==='pcm-s16le'&&Number.isSafeInteger(f.sampleRate)&&
  f.sampleRate>=8000&&f.sampleRate<=96000&&[1,2].includes(f.channels);

class LiveAudio {
  #entries=new Map(); #launch; #allowed; #clock; #change; #finish; #readyMs; #startupMs; #liveMs;
  constructor({launch=args=>spawn(helperPath,args,{shell:false,stdio:['pipe','pipe','pipe'],windowsHide:true}),
    isAllowed,clock=()=>performance.now(),onChange=()=>{},onFinish=()=>{},readyMs=120000,startupMs=10000,liveMs=600000}={}){
    if(typeof isAllowed!=='function'||typeof launch!=='function'||typeof clock!=='function'||
       [readyMs,startupMs,liveMs].some(n=>!Number.isFinite(n)||n<=0))throw new Error('Invalid live audio configuration');
    this.#launch=launch;this.#allowed=isAllowed;this.#clock=clock;this.#change=onChange;this.#finish=onFinish;
    this.#readyMs=readyMs;this.#startupMs=startupMs;this.#liveMs=liveMs;
  }
  #public(r){return{id:r.id,source:r.source,state:r.state};}
  hostStatus(){return [...this.#entries.values()].map(r=>this.#public(r));}
  controllerStatus(controllerId){this.reconcile();return [...this.#entries.values()].filter(r=>r.controllerId===controllerId).map(r=>this.#public(r));}
  hasSource(source){return [...this.#entries.values()].some(r=>r.source===source);}
  // Only the local visible native host can arm an individually approved listen
  // scope. No device is opened until the matching controller subscribes.
  arm({id,source,controllerId}){
    this.reconcile();
    if(typeof id!=='string'||typeof controllerId!=='string'||!SOURCES.has(source)||!this.#allowed(id,source,controllerId))
      throw new Error('Live audio requires separate visible local approval');
    if(this.#entries.has(id)||this.hasSource(source))throw new Error('This audio source is already enabled for listening');
    const r={id,source,controllerId,state:'ready',until:this.#clock()+this.#readyMs,child:null,res:null,
      timeout:null,drainTimeout:null,done:null,complete:null,resolve:null,reject:null,reason:null};
    r.done=new Promise(resolve=>{r.complete=resolve;});
    this.#entries.set(id,r);this.#change();
    return this.#public(r);
  }
  #valid(r){return this.#entries.get(r.id)===r&&r.state!=='stopping'&&this.#clock()<r.until&&this.#allowed(r.id,r.source,r.controllerId);}
  async subscribe(id,controllerId,res,headers={}){
    this.reconcile();
    const r=this.#entries.get(id);
    if(!r||r.controllerId!==controllerId||r.state!=='ready'||!this.#valid(r))throw new Error('Live audio is not locally enabled');
    r.state='connecting';r.until=this.#clock()+this.#startupMs;r.res=res;
    const result=new Promise((resolve,reject)=>{r.resolve=resolve;r.reject=reject;});
    this.#change();
    res.once('close',()=>{if(!res.writableFinished)this.stop(id);});
    try{
      if(res.destroyed)throw new Error('Listener disconnected');
      const child=this.#launch(['--live',r.source]);r.child=child;
      child.stdout.pause(); // wait for format metadata on the separate pipe
      child.stdin.on('error',()=>this.stop(id,'Live audio helper connection ended'));
      const lines=createInterface({input:child.stderr,crlfDelay:Infinity});
      child.once('error',()=>this.stop(id,'Live audio helper could not start'));
      child.once('close',code=>{
        lines.close();
        if(code!==0&&!r.reason&&r.state!=='stopping')r.reason='Live audio helper ended unexpectedly';
        this.#complete(r);
      });
      lines.on('line',line=>{
        if(r.state==='stopping')return;
        if(line.length>2000){this.stop(id,'Invalid live audio helper response');return;}
        let f;try{f=JSON.parse(line);}catch{this.stop(id,'Invalid live audio helper response');return;}
        if(f?.state==='error'){this.stop(id,'Live audio device or helper error');return;}
        if(r.state!=='connecting'||!validFormat(f)||!this.#valid(r)){this.stop(id,'Invalid live audio format or approval');return;}
        try{
          r.state='live';r.until=this.#clock()+this.#liveMs;
          res.writeHead(200,{...headers,'Content-Type':'application/octet-stream',
            'X-Audio-Encoding':'pcm-s16le','X-Audio-Sample-Rate':String(f.sampleRate),
            'X-Audio-Channels':String(f.channels),'Accept-Ranges':'none'});
          res.flushHeaders();this.#change();
          child.stdout.resume();
        }catch{this.stop(id,'Live audio listener disconnected');}
      });
      child.stdout.on('data',chunk=>{
        if(r.state==='stopping')return;
        if(r.state!=='live'||!this.#valid(r)){this.stop(id);return;}
        try{
          if(!res.write(chunk)){
            child.stdout.pause();
            // A slow listener must not turn live capture into an unbounded queue.
            r.drainTimeout=setTimeout(()=>this.stop(id,'Live listener is too slow'),1000);
            r.drainTimeout.unref?.();
            res.once('drain',()=>{
              clearTimeout(r.drainTimeout);r.drainTimeout=null;
              if(this.#valid(r))child.stdout.resume();else this.stop(id);
            });
          }
        }catch{this.stop(id,'Live listener disconnected');}
      });
      this.reconcile();
    }catch{this.stop(id,'Live audio helper could not start');}
    return result;
  }
  reconcile(){
    for(const r of this.#entries.values()){
      if(r.state==='stopping')continue;
      if(!this.#valid(r)){this.stop(r.id);continue;}
      if(r.child&&r.child.stdin.writable&&r.child.stdin.writableLength<128)r.child.stdin.write('lease\n');
    }
  }
  stop(id,reason=null){
    const r=this.#entries.get(id);
    if(!r||r.state==='stopping')return;
    r.reason=reason;r.state='stopping';this.#change();
    clearTimeout(r.drainTimeout);
    // Close the network stream first; the local helper then loses its lease.
    if(r.res?.headersSent&&!r.res.destroyed)r.res.destroy();
    if(r.child){
      if(r.child.stdin.writable)r.child.stdin.end('stop\n');
      r.child.stdout.resume(); // discard any in-flight bytes during shutdown
      r.timeout=setTimeout(()=>{try{r.child.kill();}catch{}},5000);r.timeout.unref?.();
    }else this.#complete(r);
  }
  stopAll(){
    const entries=[...this.#entries.values()];
    for(const r of entries)this.stop(r.id);
    return Promise.all(entries.map(r=>r.done));
  }
  #complete(r){
    if(this.#entries.get(r.id)!==r)return;
    clearTimeout(r.timeout);clearTimeout(r.drainTimeout);
    this.#entries.delete(r.id);
    if(r.res){
      if(r.res.headersSent){
        if(!r.res.destroyed){if(r.reason||r.state==='stopping')r.res.destroy();else r.res.end();}
        r.resolve();
      }else r.reject(new Error(r.reason||'Live audio stopped before playback'));
    }
    r.complete();this.#finish(r.id,r.reason);this.#change();
  }
}
module.exports={LiveAudio,validFormat};
