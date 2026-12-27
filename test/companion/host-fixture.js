'use strict';
// TEST FIXTURE ONLY: private child-process IPC, no network or capture devices.
const { SharingSession } = require('../../companion/session');
const session = new SharingSession();
process.on('message', ({ operation, id, source, mode }) => {
  try {
    let result;
    if (operation === 'connect') result = session.connect('fixture-controller');
    else if (operation === 'request') result = session.request('fixture-controller', source, mode);
    else if (operation === 'fixture-local-approve') result = session.approve(id, { indicatorVisible: true });
    else if (operation === 'fixture-local-stop-all') result = session.stopAll();
    else if (operation === 'snapshot') result = session.snapshot();
    else throw new Error('Unknown fixture operation');
    process.send({ ok: true, result });
  } catch (e) { process.send({ ok: false, error: e.message }); }
});
