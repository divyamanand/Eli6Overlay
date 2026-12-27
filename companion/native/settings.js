'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const MAX_BYTES=16384;
const empty=()=>({version:1,audioFolder:null,screenFolder:null,transcriptionTools:{ffmpeg:null,whisper:null,model:null}});
function localPath(value){
  return typeof value==='string'&&value.length<=2048&&path.isAbsolute(value)&&!/[\x00-\x1f\x7f]/.test(value)&&
    (process.platform!=='win32'||/^[A-Za-z]:[\\/]/.test(value))?value:null;
}
function normalize(raw){
  if(!raw||raw.version!==1||typeof raw!=='object'||Array.isArray(raw))throw new Error('Unsupported preferences format');
  const out=empty();
  for(const key of ['audioFolder','screenFolder'])out[key]=localPath(raw[key]);
  for(const key of Object.keys(out.transcriptionTools))out.transcriptionTools[key]=localPath(raw.transcriptionTools?.[key]);
  return out;
}
async function existing(file,directory){
  if(!file)return null;
  try{const stat=await fs.stat(file);return (directory?stat.isDirectory():stat.isFile())?file:null;}catch{return null;}
}
class SettingsStore{
  #file;#queue=Promise.resolve();
  constructor(directory){if(!path.isAbsolute(directory))throw new Error('Preferences directory must be absolute');this.#file=path.join(directory,'preferences-v1.json');}
  get filename(){return this.#file;}
  async load(){
    try{
      const handle=await fs.open(this.#file,'r');
      let raw;
      try{
        const buffer=Buffer.alloc(MAX_BYTES+1);const {bytesRead}=await handle.read(buffer,0,buffer.length,0);
        if(bytesRead>MAX_BYTES)throw new Error('Preferences too large');
        raw=JSON.parse(buffer.subarray(0,bytesRead).toString('utf8'));
      }finally{await handle.close();}
      const out=normalize(raw);
      for(const key of ['audioFolder','screenFolder'])out[key]=await existing(out[key],true);
      for(const key of Object.keys(out.transcriptionTools))out.transcriptionTools[key]=await existing(out.transcriptionTools[key],false);
      return {settings:out,warning:JSON.stringify(out)!==JSON.stringify(normalize(raw))?'Some saved paths are missing; choose them again.':''};
    }catch(error){return {settings:empty(),warning:error.code==='ENOENT'?'':'Preferences could not be read; choose your local paths again.'};}
  }
  save(raw){
    const settings=normalize(raw),data=JSON.stringify(settings,null,2)+'\n';
    if(Buffer.byteLength(data)>MAX_BYTES)return Promise.reject(new Error('Preferences too large'));
    const write=async()=>{
      await fs.mkdir(path.dirname(this.#file),{recursive:true,mode:0o700});
      const temp=this.#file+'.'+randomUUID()+'.tmp';
      try{
        await fs.writeFile(temp,data,{flag:'wx',mode:0o600});
        await fs.rename(temp,this.#file);
      }finally{await fs.rm(temp,{force:true}).catch(()=>{});}
    };
    const pending=this.#queue.then(write);
    this.#queue=pending.catch(()=>{});
    return pending;
  }
}
module.exports={SettingsStore,empty,normalize,localPath};
