'use strict';
const fs=require('node:fs/promises');
const {constants}=require('node:fs');
const path=require('node:path');

const MAX_AUDIO_FILE_BYTES=256*1024*1024+65536;
const comparable=name=>process.platform==='win32'?path.resolve(name).toLowerCase():path.resolve(name);
const fingerprint=stat=>Object.freeze(Object.fromEntries(['dev','ino','size','mtimeNs','ctimeNs'].map(key=>[key,String(stat[key])])));
const sameFile=(a,b)=>!!a&&!!b&&['dev','ino','size','mtimeNs','ctimeNs'].every(key=>a[key]===b[key]);

function validStat(stat){
  return stat.isFile()&&!stat.isSymbolicLink()&&stat.size>=44n&&stat.size<=BigInt(MAX_AUDIO_FILE_BYTES);
}

// Only receives paths originating from locally finalized recorder records.
// Compare the opened handle to the original identity, not just the pathname.
async function openAudioFile(filename,expected=null){
  let handle;
  try{
    if(typeof filename!=='string'||!path.isAbsolute(filename)||path.extname(filename).toLowerCase()!=='.wav')throw new Error();
    const before=await fs.lstat(filename,{bigint:true});
    if(!validStat(before)||comparable(await fs.realpath(filename))!==comparable(filename))throw new Error();
    const identity=fingerprint(before);
    if(expected&&!sameFile(identity,expected))throw new Error();
    handle=await fs.open(filename,constants.O_RDONLY|(constants.O_NOFOLLOW||0));
    const stat=await handle.stat({bigint:true});
    if(!validStat(stat)||!sameFile(identity,fingerprint(stat)))throw new Error();
    const header=Buffer.alloc(12);
    const {bytesRead}=await handle.read(header,0,header.length,0);
    if(bytesRead!==12||header.toString('ascii',0,4)!=='RIFF'||header.toString('ascii',8,12)!=='WAVE'||
       header.readUInt32LE(4)+8!==Number(stat.size)||!sameFile(identity,fingerprint(await handle.stat({bigint:true}))))throw new Error();
    return {handle,identity,size:Number(stat.size)};
  }catch{
    if(handle)await handle.close().catch(()=>{});
    throw new Error('The finalized WAV is unavailable or has changed');
  }
}

async function assertUnchanged(handle,identity){
  const stat=await handle.stat({bigint:true});
  if(!validStat(stat)||!sameFile(identity,fingerprint(stat)))throw new Error('The finalized WAV has changed');
}
module.exports={openAudioFile,assertUnchanged,MAX_AUDIO_FILE_BYTES};
