'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {assertRuntime,ELECTRON_VERSION}=require('../../companion/runtime');
const {connectionDetails,privateInterfaces}=require('../../companion/native/connection-details');
test('only the explicitly tested Electron runtime may launch Companion Host',()=>{
  assert.equal(ELECTRON_VERSION,'45.8.2');
  assert.doesNotThrow(()=>assertRuntime(ELECTRON_VERSION));
  for(const version of [undefined,'32.2.7','45.8.1','46.0.0-beta.8','45.8.2-extra'])
    assert.throws(()=>assertRuntime(version),/requires Electron/);
});
test('connection diagnostics display only private IPv4 candidates, not interface names or credentials',()=>{
  const interfaces={
    ethernet:[{family:'IPv4',internal:false,address:'192.168.1.2'},{family:'IPv4',internal:false,address:'8.8.8.8'}],
    wifi:[{family:4,internal:false,address:'10.0.0.4'},{family:'IPv4',internal:false,address:'192.168.1.2'}],
    lo:[{family:'IPv4',internal:true,address:'127.0.0.1'}],
    misc:[{family:'IPv6',internal:false,address:'fd00::1'},{family:'IPv4',internal:false,address:'169.254.1.2'},{family:'IPv4',internal:false,address:'172.32.1.1'}],
  };
  assert.deepEqual(privateInterfaces(interfaces),['10.0.0.4','192.168.1.2']);
  assert.deepEqual(connectionDetails('http://127.0.0.1:1234',null,interfaces),{mode:'local',addresses:['10.0.0.4','192.168.1.2'],certificate:null});
  assert.throws(()=>connectionDetails('http://192.168.1.2:1234',null,interfaces),/Unexpected controller transport/);
  assert.throws(()=>connectionDetails('https://127.0.0.1:1234',null,interfaces),/Unexpected controller transport/);
  assert.throws(()=>connectionDetails('https://127.0.0.1:1234',{address:'192.168.1.2'},interfaces),/Unexpected controller transport/);
});
