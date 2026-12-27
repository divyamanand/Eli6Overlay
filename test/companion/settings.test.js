'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {SettingsStore,empty,localPath}=require('../../companion/native/settings');
const {resolveHelperPath}=require('../../companion/audio');
const {nativeArgs}=require('../../companion/native/args');

test('preferences round trip only local paths, no pairing, credentials or approvals',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'companion-settings-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const store=new SettingsStore(path.join(dir,'profile'));
  assert.deepEqual(await store.load(),{settings:empty(),warning:''});
  const file=path.join(dir,'model.bin');
  await fs.writeFile(file,'synthetic model');
  const prefs={version:1,audioFolder:dir,screenFolder:dir,transcriptionTools:{ffmpeg:file,whisper:file,model:file}};
  await store.save({...prefs,controllerToken:'secret',approved:['screen'],tlsKey:'private',transcriptionTools:{...prefs.transcriptionTools,token:'secret'}});
  assert.deepEqual((await new SettingsStore(path.join(dir,'profile')).load()).settings,prefs);
  const json=await fs.readFile(store.filename,'utf8');
  assert.equal(json.includes('secret'),false);
  assert.equal(json.includes('approved'),false);
  assert.equal(json.includes('tlsKey'),false);
  await fs.unlink(file);
  const loaded=await store.load();
  assert.equal(loaded.settings.transcriptionTools.model,null);
  assert.match(loaded.warning,/missing/);
  await store.save(empty());
  assert.deepEqual((await store.load()).settings,empty());
  assert.equal((await fs.stat(dir)).isDirectory(),true);
});
test('corrupt, oversized, unsupported and non-local values never restore sharing',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'companion-settings-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const store=new SettingsStore(dir);
  for(const raw of ['{','{"version":99}',' '.repeat(16385)]){
    await fs.writeFile(store.filename,raw);
    const {settings,warning}=await store.load();
    assert.deepEqual(settings,empty());assert.ok(warning);
  }
  await store.save({...empty(),audioFolder:'relative',screenFolder:dir+'\x00bad',transcriptionTools:{ffmpeg:'relative'}});
  assert.deepEqual((await store.load()).settings,empty());
  assert.equal(localPath('https://example.com/file'),null);
  if(process.platform==='win32')assert.equal(localPath('\\\\localhost\\share\\file'),null);
});
test('serialized settings writes retain the latest explicit choice',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'companion-settings-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const store=new SettingsStore(path.join(dir,'profile'));
  await Promise.all([store.save({...empty(),audioFolder:dir}),store.save(empty())]);
  assert.deepEqual((await store.load()).settings,empty());
  assert.deepEqual(await fs.readdir(path.dirname(store.filename)),['preferences-v1.json']);
});
test('packaged helper resolves only to bundled resources; dev helper remains separate',()=>{
  const dir=path.resolve(os.tmpdir(),'resources');
  assert.equal(resolveHelperPath({electron:true,defaultApp:false,resourcesPath:dir}),
    path.join(dir,'companion-audio-recorder','Companion.AudioRecorder.exe'));
  assert.equal(resolveHelperPath({electron:true,defaultApp:true,dirname:dir}),
    path.join(dir,'audio-recorder','bin','Release','net8.0-windows','Companion.AudioRecorder.exe'));
  assert.throws(()=>resolveHelperPath({electron:true,defaultApp:false,resourcesPath:'relative'}),/packaged/);
  assert.deepEqual(nativeArgs(['CompanionHost.exe','--inspect=0','--remote-debugging-port=0','--controller-port','8443'],dir,true),['--controller-port','8443']);
  assert.deepEqual(nativeArgs(['CompanionHost.exe','--unexpected'],dir,true),['--unexpected']);
});
