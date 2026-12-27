'use strict';

const { randomUUID } = require('node:crypto');

const SOURCES = Object.freeze(['system-audio', 'microphone', 'screen', 'notes']);
const MODES = Object.freeze(['listen', 'record', 'transcribe', 'preview', 'screenshot', 'edit']);
const VALID_MODES = Object.freeze({
  'system-audio': ['listen', 'record', 'transcribe'],
  microphone: ['listen', 'record', 'transcribe'],
  screen: ['preview', 'record', 'screenshot'],
  notes: ['edit'],
});

function validPair(source, mode) {
  return SOURCES.includes(source) && MODES.includes(mode) && VALID_MODES[source].includes(mode);
}

// In-process policy only. The host UI must own this object; remote requests
// must never be mapped to approve(), stop(), or indicator readiness.
class SharingSession {
  #controller = null;
  #requests = new Map();
  #active = new Map();

  connect(controller) {
    if (typeof controller !== 'string' || !controller.trim() || controller.length > 100) throw new Error('Invalid controller');
    if (this.#controller !== null) throw new Error('Session already connected');
    this.#controller = controller;
    return this.snapshot();
  }

  request(controller, source, mode) {
    this.#assertController(controller);
    if (!validPair(source, mode)) throw new Error('Invalid capture mode');
    if ([...this.#requests.values(), ...this.#active.values()].some(r => r.source === source && r.mode === mode)) {
      throw new Error('Duplicate capture request');
    }
    const request = Object.freeze({ id: randomUUID(), source, mode });
    this.#requests.set(request.id, request);
    return { ...request };
  }

  approve(id, { indicatorVisible = false } = {}) {
    const request = this.#requests.get(id);
    if (!request) throw new Error('Unknown request');
    if (indicatorVisible !== true) throw new Error('Host sharing indicator required');
    this.#requests.delete(id);
    this.#active.set(id, request);
    return { ...request };
  }

  deny(id) {
    return this.#requests.delete(id);
  }

  stop(id) {
    return this.#active.delete(id);
  }

  requestStop(controller, id) {
    this.#assertController(controller);
    return this.#requests.delete(id) || this.#active.delete(id);
  }

  stopAll() {
    this.#requests.clear();
    this.#active.clear();
    this.#controller = null;
    return this.snapshot();
  }

  disconnect(controller) {
    this.#assertController(controller);
    return this.stopAll();
  }

  snapshot() {
    return { connected: this.#controller !== null, controller: this.#controller,
      pending: Array.from(this.#requests.values(), r => ({ ...r })),
      active: Array.from(this.#active.values(), r => ({ ...r })) };
  }

  #assertController(controller) {
    if (this.#controller === null || this.#controller !== controller) throw new Error('Controller is not paired');
  }
}

module.exports = { SharingSession };
