'use strict';
// Test-only raw PCM producer, synthetic silence, never an audio device.
const {createInterface}=require('node:readline');
const mode=process.argv[2]||'normal';
let ticker=null,lease=null,started=false,done=false,writable=true;
function stop(){
  if(done)return;done=true;clearInterval(ticker);clearTimeout(lease);
  process.stdin.destroy();process.stdout.end();
}
process.stdout.on('error',stop);
process.stdout.on('drain',()=>{writable=true;});
const lines=createInterface({input:process.stdin});
lines.on('line',line=>{
  if(line!=='lease'){stop();lines.close();return;}
  clearTimeout(lease);lease=setTimeout(stop,1500);
  if(started)return;started=true;
  console.error(JSON.stringify({state:'format',sampleRate:mode==='invalid'?1:48000,channels:2,encoding:'pcm-s16le'}));
  if(mode==='invalid')return;
  const chunk=Buffer.alloc(mode==='burst'?65536:3840);
  ticker=setInterval(()=>{if(writable&&!done)writable=process.stdout.write(chunk);},mode==='burst'?1:20);
});
lines.on('close',stop);
