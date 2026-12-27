'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { PairingService } = require('../../companion/pairing');

function setup(overrides={}) {
  let now=0;
  const service=new PairingService({clock:()=>now,...overrides});
  return { service, advance:ms=>{now+=ms;}, pair:()=>{
    service.hostPresence(true);
    const {code}=service.issueInvite();
    const {token}=service.claimInvite(code,'Test laptop');
    service.approvePair(service.hostStatus().pairing.id);
    return token;
  } };
}

test('invite requires host presence, is single-use and cannot self-approve',()=>{
  const {service}=setup();
  assert.throws(()=>service.issueInvite(),/host approval interface/);
  service.hostPresence(true);
  const invite=service.issueInvite();
  assert.match(invite.code,/^[A-Za-z0-9_-]{43}$/);
  assert.throws(()=>service.claimInvite('wrong','Laptop'),/Invalid or expired/);
  const {token}=service.claimInvite(invite.code,'Laptop');
  assert.throws(()=>service.claimInvite(invite.code,'Other'),/Invalid or expired/);
  assert.equal(service.controllerStatus(token).state,'pending');
  assert.throws(()=>service.requestScope(token,'microphone','record'),/not approved/);
  assert.equal(service.hostStatus().controller,null);
  assert.equal(service.hostStatus().approved.length,0);
  service.approvePair(service.hostStatus().pairing.id);
  assert.equal(service.controllerStatus(token).state,'paired');
  assert.equal(service.controllerStatus(token).hardwareEnabled,false);
});

test('pending and active privileges revoke on denial, cancellation, and stop all',()=>{
  const {service,pair}=setup();
  let token=pair();
  const mic=service.requestScope(token,'microphone','record');
  const transcript=service.requestScope(token,'microphone','transcribe');
  service.approveScope(mic.id);
  assert.deepEqual(service.controllerStatus(token).approved.map(r=>r.mode),['record']);
  assert.equal(service.denyScope(transcript.id),true);
  assert.equal(service.cancelScope(token,mic.id),true);
  assert.deepEqual(service.controllerStatus(token).approved,[]);
  const screen=service.requestScope(token,'screen','preview');
  service.approveScope(screen.id);
  service.revoke();
  assert.deepEqual(service.hostStatus().approved,[]);
  assert.throws(()=>service.controllerStatus(token),/not approved/);
  const old=token;
  token=pair();
  assert.notEqual(token,old);
  assert.throws(()=>service.controllerStatus(old),/not approved/);
  service.leave(token);
  assert.equal(service.hostStatus().controller,null);
});

test('invitation rotation, expiry and pending expiry reject old grants',()=>{
  const {service,advance}=setup({invitationMs:50,pendingMs:50,hostPresenceMs:500});
  service.hostPresence(true);
  const previous=service.issueInvite().code;
  const current=service.issueInvite().code;
  assert.throws(()=>service.claimInvite(previous,'Laptop'),/Invalid or expired/);
  advance(50);
  assert.throws(()=>service.claimInvite(current,'Laptop'),/Invalid or expired/);
  const {token}=service.claimInvite(service.issueInvite().code,'Laptop');
  const id=service.hostStatus().pairing.id;
  advance(50);
  assert.throws(()=>service.approvePair(id),/no longer pending/);
  assert.throws(()=>service.controllerStatus(token),/not approved/);
});

test('visibility lease expiry and explicit host hiding revoke approvals',()=>{
  const {service,advance,pair}=setup({hostPresenceMs:50,controllerIdleMs:100});
  const token=pair();
  const request=service.requestScope(token,'screen','record');
  service.approveScope(request.id);
  advance(50);
  assert.equal(service.hostStatus().hostPresent,false);
  assert.deepEqual(service.hostStatus().approved,[]);
  assert.throws(()=>service.controllerStatus(token),/host approval interface/);
  const fresh=pair();
  service.hostPresence(false);
  assert.throws(()=>service.controllerStatus(fresh),/host approval interface/);
  assert.equal(service.hostStatus().controller,null);
});

test('controller idle timeout and maximum session lifetime are independent',()=>{
  const {service,advance,pair}=setup({hostPresenceMs:1000,controllerIdleMs:40,maxSessionMs:100});
  const token=pair();
  advance(40);
  assert.throws(()=>service.controllerStatus(token),/not approved/);
  const fresh=pair();
  for(let n=0;n<3;n++){advance(30);assert.equal(service.controllerStatus(fresh).state,'paired');}
  advance(10);
  assert.throws(()=>service.controllerStatus(fresh),/not approved/);
});

test('stale host decisions, bad device names and duplicate requests are rejected',()=>{
  const {service}=setup();
  service.hostPresence(true);
  const {code}=service.issueInvite();
  assert.throws(()=>service.claimInvite(code,'\nLaptop'),/device name/);
  assert.throws(()=>service.claimInvite(code,'x'.repeat(81)),/device name/);
  // Invalid labels do not consume an invitation.
  const {token}=service.claimInvite(code,'Laptop');
  assert.throws(()=>service.approvePair('stale'),/no longer pending/);
  const id=service.hostStatus().pairing.id;
  service.denyPair(id);
  assert.throws(()=>service.controllerStatus(token),/not approved/);
});
