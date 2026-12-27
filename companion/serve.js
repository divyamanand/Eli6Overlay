'use strict';
const { startCompanion } = require('./server');
startCompanion().then(runtime => {
  console.log('Local Companion pairing demonstrator (no hardware capture).');
  console.log('Host UI: ' + runtime.hostUrl);
  console.log('Controller UI: ' + runtime.controllerUrl);
  console.log('Host access key (enter only in the local Host UI; not the controller): ' + runtime.hostKey);
  const stop = async () => { await runtime.close(); process.exit(0); };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}).catch(error => { console.error(error.message); process.exitCode = 1; });
