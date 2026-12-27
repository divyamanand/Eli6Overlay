'use strict';

const fs=require('node:fs/promises');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {spawn}=require('node:child_process');
const {createInterface}=require('node:readline');

const SOURCES=new Map([['microphone','Microphone'],['system-audio','System']]);
const helperPath=path.join(__dirname,'audio-recorder','bin','Release','net8.0-windows','Companion.AudioRecorder.exe');

async function recordingPath(root,source){
  if(typeof root!=='string'||!path.isAbsolute(root)||!SOURCES.has(source))throw new Error('Choose a local recording folder and audio source');
  let directory=await fs.realpath(root);
  if(!(await fs.stat(directory)).isDirectory())throw new Error('Recording folder is not a directory');
  for(const part of ['Audio',SOURCES.get(source)]){
    directory=path.join(directory,part);
    try{await fs.mkdir(directory);}catch(e){if(e.code!=='EEXIST')throw e;}
    const stat=await fs.lstat(directory);
    if(!stat.isDirectory()||stat.isSymbolicLink())throw new Error('Unsafe recording folder');
  }
  return path.join(directory,new Date().toISOString().replace(/[:.]/g,'-')+'-'+randomUUID()+'.wav');
}

class AudioRecordings {
  #active=new Map(); #history=[]; #launch; #allowed; #changed; #finished; #clock;
  constructor({launch=(args)=>spawn(helperPath,args,{shell:false,stdio:['pipe','pipe','pipe'],windowsHide:true}),
    isAllowed,onChange=()=>{},onFinish=()=>{},clock=()=>Date.now()}={}){
    if(typeof isAllowed!=='function')throw new Error('A local authorization check is required');
    this.#launch=launch;this.#allowed=isAllowed;this.#changed=onChange;this.#finished=onFinish;this.#clock=clock;
  }
  snapshot(){
    return {active:[...this.#active.values()].map(({id,source,state,filename})=>({id,source,state,filename})),
      history:this.#history.map(r=>({...r}))};
  }
  // Only called by the native host after a separate local Start action.
  async start({id,source,root}){
    if(typeof id!=='string'||!SOURCES.has(source)||!this.#allowed(id,source))throw new Error('Recording requires a visible host and approved audio scope');
    if(this.#active.has(id)||[...this.#active.values()].some(r=>r.source===source)||this.#history.some(r=>r.id===id))throw new Error('Recording already started for this source or request');
    const r={id,source,state:'starting',filename:null,child:null,timeout:null,deadline:this.#clock()+600_000,
      canceled:false,finished:false,reportedFinished:false,error:null};
    r.done=new Promise(resolve=>{r.resolve=resolve;});
    this.#active.set(id,r);this.#changed();
    try{
      r.filename=await recordingPath(root,source);
      if(r.canceled||!this.#allowed(id,source))throw new Error('Recording approval ended before capture started');
      const child=this.#launch(['--source',source,'--output',r.filename]);r.child=child;
      child.stdin.on('error',()=>this.stop(id));
      child.stderr.resume();
      const lines=createInterface({input:child.stdout,crlfDelay:Infinity});
      lines.on('line',line=>{
        if(line.length>2000)return;
        try{
          const report=JSON.parse(line);
          if(report.state==='recording'&&!r.canceled){r.state='recording';this.#changed();}
          else if(report.state==='finished')r.reportedFinished=true;
          else if(report.state==='error'){r.error=String(report.message||'Audio capture failed').slice(0,500);this.stop(id);}
        }catch{}
      });
      child.once('error',error=>{r.error=error.message;this.stop(id);});
      child.once('close',async(code)=>{
        lines.close();
        let file=null;
        if(code===0&&r.reportedFinished&&!r.error){
          try{
            const stat=await fs.lstat(r.filename);
            if(stat.isFile()&&!stat.isSymbolicLink()&&stat.size>=44){
              const handle=await fs.open(r.filename,'r');
              try{
                const header=Buffer.alloc(12);
                const {bytesRead}=await handle.read(header,0,12,0);
                if(bytesRead===12&&header.toString('ascii',0,4)==='RIFF'&&header.toString('ascii',8,12)==='WAVE')
                  file={filename:r.filename,size:stat.size};
              }finally{await handle.close();}
            }
          }catch{}
        }
        this.#complete(r,file,r.error||(file?null:'Recording not finalized; no WAV was published.'));
      });
      this.reconcile();
    }catch(error){
      this.#complete(r,null,error.message);
      throw error;
    }
  }
  reconcile(){
    for(const r of this.#active.values()){
      if(r.canceled)continue;
      if(this.#clock()>=r.deadline||!this.#allowed(r.id,r.source)){this.stop(r.id);continue;}
      if(r.child&&r.child.stdin.writable){
        // The helper independently stops if these short leases cease.
        if(r.child.stdin.writableLength<128)r.child.stdin.write('lease\n');
      }
    }
  }
  stop(id){
    const r=this.#active.get(id);
    if(!r||r.canceled)return;
    r.canceled=true;r.state='stopping';this.#changed();
    if(r.child){
      if(r.child.stdin.writable)r.child.stdin.end('stop\n');
      r.timeout=setTimeout(()=>{try{r.child.kill();}catch{}},5000);
      r.timeout.unref?.();
    }
  }
  stopAll(){
    const work=[...this.#active.values()];
    for(const r of work)this.stop(r.id);
    return Promise.all(work.map(r=>r.done));
  }
  #complete(r,file,error){
    if(r.finished)return;
    r.finished=true;
    if(r.timeout)clearTimeout(r.timeout);
    this.#active.delete(r.id);
    this.#history.unshift({id:r.id,source:r.source,state:file?'saved':'error',...(file||{error})});
    this.#history=this.#history.slice(0,20);
    r.resolve();
    this.#finished(r.id);this.#changed();
  }
}
module.exports={AudioRecordings,recordingPath,helperPath};
