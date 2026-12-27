'use strict';
// Windows CI: actual .NET executable, but only synthetic silence and no-lease
// rejection. No physical microphone or render endpoint required.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {spawnSync}=require('node:child_process');
const helperPath=process.env.COMPANION_TEST_HELPER||require('../../companion/audio').helperPath;
const folder=fs.mkdtempSync(path.join(os.tmpdir(),'companion-helper-'));
try{
  const fixture=path.join(folder,'silence.wav');
  const run=(args)=>spawnSync(helperPath,args,{input:'',encoding:'utf8',timeout:15000,windowsHide:true});
  const result=run(['--self-test',fixture]);
  assert.equal(result.status,0,result.stderr+' '+result.stdout);
  assert.match(result.stdout,/"state":"finished"/);
  const wav=fs.readFileSync(fixture);
  assert.equal(wav.subarray(0,4).toString(),'RIFF');
  assert.equal(wav.subarray(8,12).toString(),'WAVE');
  assert.equal(wav.readUInt32LE(4),wav.length-8);
  const data=wav.indexOf(Buffer.from('data'),12);
  assert.ok(data>=12);assert.equal(wav.readUInt32LE(data+4),32000);
  assert.ok(wav.subarray(data+8).every(byte=>byte===0));
  const duplicate=run(['--self-test',fixture]);
  assert.notEqual(duplicate.status,0);
  assert.deepEqual(fs.readFileSync(fixture),wav);
  for(const source of ['microphone','system-audio']){
    const output=path.join(folder,source+'.wav');
    const denied=run(['--source',source,'--output',output]);
    assert.equal(denied.status,1,denied.stderr+' '+denied.stdout);
    assert.equal(fs.existsSync(output),false);
    assert.equal(fs.existsSync(output+'.partial'),false);
  }
  const binary=args=>spawnSync(helperPath,args,{input:Buffer.alloc(0),timeout:15000,windowsHide:true});
  const live=binary(['--live-self-test']);
  assert.equal(live.status,0,live.stderr.toString());
  assert.deepEqual(live.stdout,Buffer.from([0,128,255,127,0,0,0,64]));
  const format=JSON.parse(live.stderr.toString().trim());
  assert.deepEqual(format,{state:'format',sampleRate:48000,channels:2,encoding:'pcm-s16le'});
  for(const source of ['microphone','system-audio']){
    const denied=binary(['--live',source]);
    assert.equal(denied.status,1,denied.stderr.toString());
    assert.equal(denied.stdout.length,0);
  }
  console.log('Windows helper smoke passed: WAV writer, PCM conversion, exclusive creation and recording/listening rejected without a local lease.');
}finally{fs.rmSync(folder,{force:true,recursive:true});}
