'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { privateAddress, controllerTransport, validPort, endpoint } = require('../../companion/transport');
const { RequestLimiter } = require('../../companion/rate-limit');
const { configFromArgs } = require('../../companion/serve');
const { PairingService } = require('../../companion/pairing');

test('only explicitly private IPv4 addresses and exact loopback are eligible',()=>{
  for(const address of ['127.0.0.1','10.0.0.1','172.16.0.1','172.31.255.254','192.168.1.4']) assert.equal(privateAddress(address),true,address);
  for(const address of ['0.0.0.0','127.0.0.2','8.8.8.8','172.15.0.1','172.32.0.1','192.169.0.2','::','::1','localhost','10.1.2','10.1.2.999','169.254.1.1']) {
    assert.equal(privateAddress(address),false,address);
    assert.throws(()=>controllerTransport({address}),/private IPv4/);
  }
  assert.deepEqual(controllerTransport(),{address:'127.0.0.1',scheme:'http',tlsOptions:null});
  assert.throws(()=>controllerTransport({address:'192.168.1.4'}),/certificate/);
  assert.equal(validPort(65536),false);
  assert.equal(validPort(0),true);
  assert.equal(validPort('443'),false);
  assert.equal(endpoint('https','192.168.1.4',443),'https://192.168.1.4');
});

test('CLI refuses partial or insecure LAN configuration',async()=>{
  assert.deepEqual(await configFromArgs([]), {hostPort:0,controllerPort:0,controllerTls:null});
  assert.equal((await configFromArgs(['--help'])).help,true);
  await assert.rejects(configFromArgs(['--lan-ip','192.168.1.2']),/together/);
  await assert.rejects(configFromArgs(['--lan-ip','0.0.0.0','--tls-cert','test','--tls-key','test']),/private IPv4/);
  await assert.rejects(configFromArgs(['--controller-port','65536']),/Invalid port/);
  await assert.rejects(configFromArgs(['--insecure']),/Unknown option/);
});

test('bounded rate limit enforces peer, aggregate, map size and reset',()=>{
  let now=0;
  const limit=new RequestLimiter({perPeer:2,total:4,maxPeers:3,windowMs:50,clock:()=>now});
  assert.equal(limit.allow('a'),true); assert.equal(limit.allow('a'),true); assert.equal(limit.allow('a'),false);
  assert.equal(limit.allow('b'),true); assert.equal(limit.allow('c'),true); assert.equal(limit.allow('c'),false);
  assert.equal(limit.allow('d'),false);
  now=50; assert.equal(limit.allow('a'),true); assert.equal(limit.allow('d'),true);
  const mapLimit=new RequestLimiter({perPeer:2,total:10,maxPeers:1,clock:()=>0});
  assert.equal(mapLimit.allow('a'),true); assert.equal(mapLimit.allow('b'),false); assert.equal(mapLimit.allow('a'),true);
});

test('pairing token is scoped to the actual peer address, not a device name',()=>{
  const s=new PairingService();
  s.hostPresence(true);
  const {code}=s.issueInvite();
  const {token}=s.claimInvite(code,'Controller','192.168.1.10');
  assert.equal(s.hostStatus().pairing.peerAddress,'192.168.1.10');
  assert.equal(s.controllerStatus(token,'192.168.1.10').state,'pending');
  assert.throws(()=>s.controllerStatus(token,'192.168.1.11'),/not approved/);
  s.approvePair(s.hostStatus().pairing.id);
  assert.equal(s.hostStatus().controller.peerAddress,'192.168.1.10');
  assert.equal(s.controllerStatus(token,'192.168.1.10').state,'paired');
  assert.throws(()=>s.requestScope(token,'microphone','record','192.168.1.11'),/not approved/);
  assert.throws(()=>s.leave(token,'192.168.1.11'),/Unknown session/);
  assert.throws(()=>s.controllerStatus(token),/not approved/);
  const r=s.requestScope(token,'screen','preview','192.168.1.10');
  assert.throws(()=>s.cancelScope(token,r.id,'192.168.1.11'),/not approved/);
  assert.equal(s.cancelScope(token,r.id,'192.168.1.10'),true);
  s.revoke();
  assert.throws(()=>s.controllerStatus(token,'192.168.1.10'),/not approved/);
});
