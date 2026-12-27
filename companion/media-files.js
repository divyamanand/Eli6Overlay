'use strict';

const path = require('node:path');
const fs = require('node:fs/promises');
const { randomUUID } = require('node:crypto');

const FORMATS = Object.freeze({
  'system-audio': Object.freeze({ wav: 'Audio/System', mp3: 'Audio/System', opus: 'Audio/System' }),
  microphone: Object.freeze({ wav: 'Audio/Microphone', mp3: 'Audio/Microphone', opus: 'Audio/Microphone' }),
  combined: Object.freeze({ wav: 'Audio/Combined', mp3: 'Audio/Combined', opus: 'Audio/Combined' }),
  screen: Object.freeze({ png: 'Screenshots', jpg: 'Screenshots', mp4: 'Videos', webm: 'Videos' }),
});

class MediaFiles {
  #root;
  constructor(root) {
    if (typeof root !== 'string' || !path.isAbsolute(root)) throw new Error('Choose an absolute local storage folder');
    this.#root = path.resolve(root);
  }

  // Files are allocated only by the local file owner. Untrusted peers may
  // not choose file names, paths, or extensions.
  async save({ source, format, data }) {
    if (!Object.hasOwn(FORMATS, source) || !Object.hasOwn(FORMATS[source], format)) throw new Error('Unsupported media format');
    if (!Buffer.isBuffer(data) || data.length === 0 || data.length > 64 * 1024 * 1024) throw new Error('Invalid media buffer');
    await fs.mkdir(this.#root, { recursive: true });
    const root = await fs.realpath(this.#root);
    const parts = FORMATS[source][format].split('/');
    let directory = root;
    for (const part of parts) {
      directory = path.join(directory, part);
      try { await fs.mkdir(directory); } catch (err) { if (err.code !== 'EEXIST') throw err; }
      const stat = await fs.lstat(directory);
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Unsafe storage directory');
    }
    const name = new Date().toISOString().replace(/[:.]/g, '-') + '-' + randomUUID() + '.' + format;
    const filename = path.join(directory, name);
    await fs.writeFile(filename, data, { flag: 'wx', mode: 0o600 });
    return { filename, source, format, size: data.length };
  }
}

module.exports = { MediaFiles };
