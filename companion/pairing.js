'use strict';

const { createHash, randomBytes, randomUUID, timingSafeEqual } = require('node:crypto');
const { performance } = require('node:perf_hooks');
const { SharingSession } = require('./session');
const { privateAddress } = require('./transport');
const { SharedNotes } = require('./notes');

const secret = () => randomBytes(32).toString('base64url');
const digest = value => createHash('sha256').update(value).digest();
const matches = (value, expected) => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value) &&
  expected !== null && timingSafeEqual(digest(value), expected);
const cleanLabel = label => {
  if (typeof label !== 'string' || !label.trim() || label.trim().length > 80 || /[\x00-\x1f\x7f]/.test(label)) {
    throw new Error('Choose a device name between 1 and 80 characters');
  }
  return label.trim();
};

/**
 * Media scopes are requests only. Native audio status, when available,
 * exposes only the active source state, not any captured data. SharedNotes is
 * owned by the visible native host, and cannot control other applications.
 */
class PairingService {
  #clock; #limits;
  #hostSeen = null;
  #invite = null;
  #pending = null;
  #paired = null;
  #session = new SharingSession();
  #notes = null;
  #audioStatus = null;

  constructor({ clock = () => performance.now(), invitationMs = 120_000,
    pendingMs = 90_000, maxSessionMs = 30 * 60_000, controllerIdleMs = 30_000,
    hostPresenceMs = 12_000, notes = null, audioStatus = null } = {}) {
    if (typeof clock !== 'function') throw new Error('Invalid clock');
    const limits = { invitationMs, pendingMs, maxSessionMs, controllerIdleMs, hostPresenceMs };
    if (Object.values(limits).some(v => !Number.isFinite(v) || v <= 0)) throw new Error('Invalid pairing limits');
    if(notes !== null && !(notes instanceof SharedNotes))throw new Error('Invalid shared notes model');
    if(audioStatus!==null&&typeof audioStatus!=='function')throw new Error('Invalid audio status provider');
    this.#notes=notes;this.#audioStatus=audioStatus;
    this.#clock = clock;
    this.#limits = limits;
  }

  #reset() {
    this.#invite = null; this.#pending = null; this.#paired = null;
    this.#session.stopAll();
    this.#notes?.reset();
  }

  expire() {
    const now = this.#clock();
    if (this.#hostSeen !== null && now - this.#hostSeen >= this.#limits.hostPresenceMs) {
      this.#reset(); this.#hostSeen = null; return;
    }
    if (this.#invite && now >= this.#invite.until) this.#invite = null;
    if (this.#pending && now >= this.#pending.until) this.#pending = null;
    if (this.#paired && (now >= this.#paired.until ||
      now - this.#paired.seen >= this.#limits.controllerIdleMs)) this.#reset();
  }

  hostPresence(visible) {
    this.expire();
    if (visible !== true) {
      this.#reset(); this.#hostSeen = null;
    } else {
      this.#hostSeen = this.#clock();
    }
    return this.hostStatus();
  }

  #requireHostPresence() {
    this.expire();
    if (this.#hostSeen === null) throw new Error('Keep the host approval interface open and visible');
  }

  issueInvite() {
    this.#requireHostPresence();
    if (this.#pending || this.#paired) throw new Error('Finish or revoke the current pairing first');
    const code = secret();
    this.#invite = { digest: digest(code), until: this.#clock() + this.#limits.invitationMs };
    return { code, expiresInMs: this.#limits.invitationMs };
  }

  claimInvite(code, deviceName, peer = null) {
    this.#requireHostPresence();
    if (!this.#invite || !matches(code, this.#invite.digest)) throw new Error('Invalid or expired invitation');
    if (this.#pending || this.#paired) throw new Error('An invitation has already been claimed');
    const label = cleanLabel(deviceName);
    if (peer !== null && !privateAddress(peer)) throw new Error('Invalid peer address');
    const token = secret();
    const id = randomUUID();
    this.#invite = null;
    this.#pending = { id, label, peer, digest: digest(token), until: this.#clock() + this.#limits.pendingMs };
    return { token, state: 'pending', expiresInMs: this.#limits.pendingMs };
  }

  approvePair(id) {
    this.#requireHostPresence();
    if (!this.#pending || this.#pending.id !== id) throw new Error('Pairing request is no longer pending');
    const now = this.#clock();
    this.#session.connect(this.#pending.id);
    this.#paired = { ...this.#pending, until: now + this.#limits.maxSessionMs, seen: now };
    this.#pending = null;
    return this.hostStatus();
  }

  denyPair(id) {
    this.expire();
    if (!this.#pending || this.#pending.id !== id) throw new Error('Pairing request is no longer pending');
    this.#reset();
    return this.hostStatus();
  }

  revoke() {
    this.#reset();
    return this.hostStatus();
  }

  #active(token, peer) {
    this.#requireHostPresence();
    if (!this.#paired || this.#paired.peer !== peer || !matches(token, this.#paired.digest)) throw new Error('Controller is not approved');
    this.#paired.seen = this.#clock();
    return this.#paired;
  }

  // Internal use by transport adapters. Never expose this ID as a credential
  // or use it in lieu of the peer-bound bearer authorization.
  controllerId(token,peer=null){return this.#active(token,peer).id;}

  controllerStatus(token, peer = null) {
    this.expire();
    if (this.#pending && this.#pending.peer === peer && matches(token, this.#pending.digest)) {
      return { state: 'pending', deviceName: this.#pending.label,
        remainingMs: Math.max(0, this.#pending.until - this.#clock()),
        hardwareEnabled: false, localAudioAvailable:false, audioRecordings:[], notesAvailable: this.#notes!==null, notes:null, pending: [], approved: [] };
    }
    const paired = this.#active(token, peer);
    const state = this.#session.snapshot();
    return { state: 'paired', deviceName: paired.label,
      remainingMs: Math.max(0, paired.until - this.#clock()),
      hardwareEnabled: false, localAudioAvailable:this.#audioStatus!==null,
      audioRecordings:this.#audioStatus?this.#audioStatus().filter(r=>state.active.some(a=>a.id===r.id&&a.source===r.source&&a.mode==='record')).map(({id,source,state})=>({id,source,state})):[],
      notesAvailable: this.#notes!==null, notes:this.#approvedNotes()?this.#notes.snapshot():null, pending: state.pending, approved: state.active };
  }

  requestScope(token, source, mode, peer = null) {
    const paired = this.#active(token, peer);
    if(source==='notes'&&!this.#notes)throw new Error('Shared notes require the native host');
    return this.#session.request(paired.id, source, mode);
  }

  cancelScope(token, id, peer = null) {
    const paired = this.#active(token, peer);
    const stopped=this.#session.requestStop(paired.id, id);
    this.#clearUnapprovedNotes();
    return stopped;
  }

  leave(token, peer = null) {
    this.expire();
    if ((this.#pending && this.#pending.peer === peer && matches(token, this.#pending.digest)) ||
      (this.#paired && this.#paired.peer === peer && matches(token, this.#paired.digest))) {
      this.#reset();
      return true;
    }
    throw new Error('Unknown session');
  }

  approveScope(id) {
    this.#requireHostPresence();
    if (!this.#paired) throw new Error('No approved controller');
    // Only the native host can provide the real shared-notes adapter.
    // Media approval alone never opens any hardware endpoint.
    const result=this.#session.approve(id, { indicatorVisible: true });
    if(result.source==='notes'){
      try{this.#notes.activate();}catch(error){this.#session.stop(id);throw error;}
    }
    return result;
  }

  denyScope(id) { this.expire(); return this.#session.deny(id); }
  stopScope(id) {
    this.expire();
    const stopped=this.#session.stop(id);
    this.#clearUnapprovedNotes();
    return stopped;
  }

  #approvedNotes(){
    return this.#notes!==null&&this.#session.snapshot().active.some(s=>s.source==='notes'&&s.mode==='edit');
  }

  #clearUnapprovedNotes(){if(!this.#approvedNotes())this.#notes?.reset();}

  revokeNotes(){
    this.expire();
    const state=this.#session.snapshot();
    for(const r of state.active.filter(r=>r.source==='notes'))this.#session.stop(r.id);
    for(const r of state.pending.filter(r=>r.source==='notes'))this.#session.deny(r.id);
    this.#notes?.reset();
  }

  updateNotes(token,patch,peer=null){
    this.#active(token,peer);
    if(!this.#approvedNotes())throw new Error('Shared notes are not approved');
    return this.#notes.update(patch);
  }

  hostStatus() {
    this.expire();
    const now = this.#clock(), state = this.#session.snapshot();
    return { hostPresent: this.#hostSeen !== null, inviteOutstanding: this.#invite !== null,
      inviteRemainingMs: this.#invite ? Math.max(0, this.#invite.until - now) : 0,
      pairing: this.#pending ? { id: this.#pending.id, deviceName: this.#pending.label, peerAddress: this.#pending.peer } : null,
      controller: this.#paired ? { id: this.#paired.id, deviceName: this.#paired.label, peerAddress: this.#paired.peer,
        remainingMs: Math.max(0, this.#paired.until - now) } : null,
      pending: state.pending, approved: state.active, hardwareEnabled: false, notesAvailable:this.#notes!==null, notes:this.#notes?.snapshot()??null };
  }
}

module.exports = { PairingService };
