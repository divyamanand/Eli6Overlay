'use strict';

const { performance } = require('node:perf_hooks');

/** Bounded, fixed-window process-local limiter. No unbounded peer map. */
class RequestLimiter {
  #peers = new Map();
  #count = 0;
  #until = 0;
  #clock; #perPeer; #total; #maxPeers; #windowMs;

  constructor({ perPeer, total, maxPeers = 128, windowMs = 60_000, clock = () => performance.now() }) {
    if (![perPeer,total,maxPeers,windowMs].every(n=>Number.isSafeInteger(n)&&n>0) || typeof clock !== 'function') {
      throw new Error('Invalid rate limit configuration');
    }
    this.#perPeer = perPeer; this.#total = total; this.#maxPeers = maxPeers;
    this.#windowMs = windowMs; this.#clock = clock;
  }

  allow(peer) {
    const now = this.#clock();
    if (now >= this.#until) {
      this.#peers.clear();this.#count=0;this.#until=now+this.#windowMs;
    }
    if (typeof peer !== 'string' || !peer || this.#count >= this.#total) return false;
    const count = this.#peers.get(peer) ?? 0;
    if (count >= this.#perPeer || (!this.#peers.has(peer) && this.#peers.size >= this.#maxPeers)) return false;
    this.#peers.set(peer,count+1);this.#count++;
    return true;
  }
}

module.exports = { RequestLimiter };
