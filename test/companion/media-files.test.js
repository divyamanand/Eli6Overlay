'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { MediaFiles } = require('../../companion/media-files');

test('local allocation preserves distinct files, bytes and known location', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'capture-'));
  t.after(() => fs.rm(root,{recursive:true,force:true}));
  const files = new MediaFiles(root);
  const data = Buffer.from('synthetic fixture only');
  const a = await files.save({source:'system-audio',format:'wav',data});
  const b = await files.save({source:'system-audio',format:'wav',data});
  assert.notEqual(a.filename,b.filename);
  assert.equal(path.dirname(a.filename),path.join(await fs.realpath(root),'Audio','System'));
  assert.deepEqual(await fs.readFile(a.filename),data);
  assert.equal(a.size,data.length);
  const image = await files.save({source:'screen',format:'png',data});
  assert.equal(path.basename(path.dirname(image.filename)), 'Screenshots');
  const video = await files.save({source:'screen',format:'mp4',data});
  assert.equal(path.basename(path.dirname(video.filename)), 'Videos');
});
test('invalid formats, traversal and empty data are rejected', async t => {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'capture-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const files=new MediaFiles(root);
  for (const [source,format] of [['../other','wav'],['screen','../x'],['__proto__','wav'],['screen','wav']]) {
    await assert.rejects(files.save({source,format,data:Buffer.from('x')}),/Unsupported/);
  }
  await assert.rejects(files.save({source:'screen',format:'png',data:Buffer.alloc(0)}),/Invalid/);
  assert.throws(()=>new MediaFiles('relative'),/absolute/);
});
test('symlink directory cannot redirect allocation', async t => {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'capture-'));
  const outside=await fs.mkdtemp(path.join(os.tmpdir(),'outside-'));
  t.after(()=>Promise.all([fs.rm(root,{recursive:true,force:true}),fs.rm(outside,{recursive:true,force:true})]));
  try { await fs.symlink(outside,path.join(root,'Audio'),'junction'); } catch(e) {
    if(e.code==='EPERM') return t.skip('no symlink privilege'); throw e;
  }
  await assert.rejects(new MediaFiles(root).save({source:'microphone',format:'wav',data:Buffer.from('x')}),/Unsafe/);
  assert.deepEqual(await fs.readdir(outside),[]);
});
