'use strict';
// Run with a real, independently installed whisper.cpp and verified model.
// The fixture is the upstream public-domain JFK address, not captured user audio.
const fs=require('node:fs/promises');
const assert=require('node:assert/strict');
const {transcribeWav}=require('../../companion/transcription');
const {openAudioFile}=require('../../companion/audio-file');

(async()=>{
  const [ffmpeg,whisper,model,input]=process.argv.slice(2);
  const filename=await fs.realpath(input);
  const original=await fs.readFile(filename);
  const opened=await openAudioFile(filename);await opened.handle.close();
  const stages=[];
  const result=await transcribeWav({recording:{filename,identity:opened.identity},tools:{ffmpeg,whisper,model},language:'en',
    timeoutMs:180000,onStage:s=>stages.push(s)});
  assert.deepEqual(stages,['normalizing','transcribing']);
  assert.match(result.text,/\bask\b/i);assert.match(result.text,/\bcountry\b/i);
  assert.ok(result.duration>5&&result.duration<20);
  assert.equal(result.language,'en');
  assert.deepEqual(await fs.readFile(filename),original);
  console.log('Real whisper.cpp inference passed: expected words recognized, input unchanged.');
})().catch(error=>{console.error(error.message);process.exitCode=1;});
