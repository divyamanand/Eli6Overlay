'use strict';
// Test harness only. The real servers are used; no capture or device access.
const { startCompanion } = require('../../companion/server');
const fs=require('node:fs/promises');
async function start() {
  const controllerTls=process.env.TEST_TLS_CERT ? {
    address:'127.0.0.1',cert:await fs.readFile(process.env.TEST_TLS_CERT),key:await fs.readFile(process.env.TEST_TLS_KEY)
  } : null;
  return startCompanion({controllerTls});
}
start().then(runtime=>{
  process.send({hostUrl:runtime.hostUrl,controllerUrl:runtime.controllerUrl,hostKey:runtime.hostKey});
  process.on('message',async message=>{
    if(message==='stop'){await runtime.close();process.exit(0);}
  });
  process.on('disconnect',async ()=>{await runtime.close();process.exit(0);});
}).catch(error=>{process.send({error:error.message});process.exit(1);});
