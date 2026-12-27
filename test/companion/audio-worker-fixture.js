'use strict';
// Process-level recorder double: synthetic silence only, no audio devices.
const {createInterface}=require('node:readline');
const {writeFileSync}=require('node:fs');
const output=process.argv[2],mode=process.argv[3]||'success';
let started=false,finished=false,deadline=null;
function finish(){
  if(finished)return;finished=true;clearTimeout(deadline);
  if(started&&mode==='success'){
    const wav=Buffer.alloc(44+320);
    wav.write('RIFF',0);wav.writeUInt32LE(wav.length-8,4);wav.write('WAVEfmt ',8);
    wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);
    wav.writeUInt32LE(16000,24);wav.writeUInt32LE(32000,28);wav.writeUInt16LE(2,32);
    wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(320,40);
    writeFileSync(output,wav,{flag:'wx'});
    console.log(JSON.stringify({state:'finished'}));
    process.exitCode=0;
  }else{console.log(JSON.stringify({state:'error',message:'Synthetic recorder failure'}));process.exitCode=1;}
  lines.close();process.stdin.destroy();
}
const lines=createInterface({input:process.stdin});
lines.on('line',line=>{
  if(line!=='lease'){finish();return;}
  if(!started){started=true;console.log(JSON.stringify({state:'recording'}));}
  clearTimeout(deadline);deadline=setTimeout(finish,1500);
});
lines.on('close',finish);
