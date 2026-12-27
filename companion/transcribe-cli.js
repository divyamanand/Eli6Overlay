'use strict';
// Optional portable local utility for an already downloaded WAV. No host
// connection, capture, background listener, or network request is involved.
const fs=require('node:fs/promises');
const path=require('node:path');
const {transcribeWav}=require('./transcription');

function parse(args){
  const accepted=new Set(['--input','--output','--ffmpeg','--whisper','--model','--language']);
  const values={};
  if(args.length%2)throw new Error('Expected option/value pairs');
  for(let i=0;i<args.length;i+=2){
    const [key,value]=args.slice(i,i+2);
    if(!accepted.has(key)||Object.hasOwn(values,key)||!value)throw new Error('Invalid or duplicate option');
    values[key]=value;
  }
  for(const key of ['--input','--output','--ffmpeg','--whisper','--model'])if(!values[key])throw new Error('Missing '+key);
  if(path.extname(values['--output']).toLowerCase()!=='.txt')throw new Error('Choose a .txt output filename');
  return values;
}
async function main(args){
  if(args.length===1&&args[0]==='--help'){
    console.log('node companion/transcribe-cli.js --input recording.wav --output transcript.txt --ffmpeg /path/to/ffmpeg --whisper /path/to/whisper-cli --model /path/to/ggml-base.bin [--language auto]');
    return;
  }
  const values=parse(args),abort=new AbortController();
  const stop=()=>abort.abort(new Error('Transcription canceled'));
  process.once('SIGINT',stop);process.once('SIGTERM',stop);
  try{
    const filename=await fs.realpath(path.resolve(values['--input']));
    const output=path.resolve(values['--output']);
    try{await fs.lstat(output);throw new Error('Output already exists; choose another filename');}catch(e){if(e.code!=='ENOENT')throw e;}
    const result=await transcribeWav({recording:{filename},tools:{ffmpeg:path.resolve(values['--ffmpeg']),
      whisper:path.resolve(values['--whisper']),model:path.resolve(values['--model'])},language:values['--language']||'auto',
      signal:abort.signal,onStage:stage=>console.error(stage)});
    abort.signal.throwIfAborted();
    await fs.writeFile(output,result.text+'\n',{flag:'wx',mode:0o600});
    console.log('Saved transcript: '+output);
  }finally{process.removeListener('SIGINT',stop);process.removeListener('SIGTERM',stop);}
}
if(require.main===module)main(process.argv.slice(2)).catch(error=>{console.error(error.message);process.exitCode=1;});
module.exports={parse,main};
