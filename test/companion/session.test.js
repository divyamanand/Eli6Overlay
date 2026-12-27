'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { SharingSession } = require('../../companion/session');

test('no unpaired requests; connection alone cannot activate media', () => {
  const s = new SharingSession();
  assert.throws(() => s.request('a', 'microphone', 'record'), /not paired/);
  s.connect('a');
  const r = s.request('a', 'microphone', 'record');
  assert.deepEqual(s.snapshot().active, []);
  assert.throws(() => s.approve(r.id), /indicator/);
  assert.deepEqual(s.snapshot().active, []);
  assert.throws(() => s.request('b', 'screen', 'preview'), /not paired/);
});
test('independent audio, transcription and preview scopes', () => {
  const s = new SharingSession(); s.connect('a');
  const audio = s.request('a', 'system-audio', 'record');
  const transcription = s.request('a', 'system-audio', 'transcribe');
  const preview = s.request('a', 'screen', 'preview');
  s.approve(audio.id, { indicatorVisible: true });
  s.approve(preview.id, { indicatorVisible: true });
  assert.deepEqual(s.snapshot().active.map(x => x.mode), ['record','preview']);
  assert.equal(s.deny(transcription.id), true);
  s.stop(audio.id);
  assert.equal(s.snapshot().active[0].mode, 'preview');
});
test('disconnect clears every approval and pending request', () => {
  const s = new SharingSession(); s.connect('a');
  const r = s.request('a', 'microphone', 'listen');
  s.approve(r.id, { indicatorVisible: true });
  const pending = s.request('a', 'screen', 'screenshot');
  s.disconnect('a');
  assert.deepEqual(s.snapshot(), { connected:false, controller:null, pending:[], active:[] });
  s.connect('a');
  assert.throws(() => s.approve(pending.id, { indicatorVisible: true }), /Unknown/);
});
test('invalid, duplicate and stale requests fail closed', () => {
  const s = new SharingSession(); s.connect('a');
  assert.throws(() => s.connect('b'), /already connected/);
  assert.throws(() => s.request('a','screen','transcribe'), /Invalid/);
  assert.throws(() => s.request('a','__proto__','record'), /Invalid/);
  const r = s.request('a','screen','record');
  assert.throws(() => s.request('a','screen','record'), /Duplicate/);
  s.approve(r.id, { indicatorVisible: true });
  assert.throws(() => s.approve(r.id, { indicatorVisible: true }), /Unknown/);
  assert.throws(() => s.request('a','screen','record'), /Duplicate/);
  s.stopAll();
  assert.deepEqual(s.snapshot().active, []);
});

test('paired controller can cancel or stop only its own requests', () => {
  const s = new SharingSession(); s.connect('a');
  const pending = s.request('a', 'microphone', 'record');
  assert.throws(() => s.requestStop('b', pending.id), /not paired/);
  assert.equal(s.requestStop('a', pending.id), true);
  assert.throws(() => s.approve(pending.id, { indicatorVisible: true }), /Unknown/);
  const r = s.request('a','screen','preview');
  s.approve(r.id, { indicatorVisible:true });
  assert.equal(s.requestStop('a',r.id),true);
  assert.equal(s.requestStop('a',r.id),false);
  assert.deepEqual(s.snapshot().active,[]);
});
