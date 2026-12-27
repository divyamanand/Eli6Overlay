'use strict';
const { parseArgs } = require('node:util');
const fs = require('node:fs/promises');
const { startCompanion } = require('./server');
const { privateAddress, validPort } = require('./transport');

async function configFromArgs(args) {
  const { values } = parseArgs({ args, allowPositionals:false, strict:true, options:{
    help:{type:'boolean',short:'h'},
    'lan-ip':{type:'string'},
    'tls-cert':{type:'string'},
    'tls-key':{type:'string'},
    'controller-port':{type:'string'},
    'host-port':{type:'string'},
  }});
  if (values.help) return { help:true };
  const address=values['lan-ip'], certPath=values['tls-cert'], keyPath=values['tls-key'];
  const needsLan = [address,certPath,keyPath].some(v=>v !== undefined);
  if (needsLan && (!address || !certPath || !keyPath || !privateAddress(address))) {
    throw new Error('Supply --lan-ip (private IPv4), --tls-cert, and --tls-key together; plain HTTP stays loopback-only.');
  }
  const port = (value,fallback) => {
    if (value === undefined) return fallback;
    if (!/^\d{1,5}$/.test(value) || !validPort(Number(value))) throw new Error('Invalid port');
    return Number(value);
  };
  const hostPort=port(values['host-port'],0), controllerPort=port(values['controller-port'],needsLan?8443:0);
  const controllerTls = needsLan ? {address,cert:await fs.readFile(certPath),key:await fs.readFile(keyPath)} : null;
  return {hostPort,controllerPort,controllerTls};
}

async function main() {
  const config=await configFromArgs(process.argv.slice(2));
  if (config.help) {
    console.log('Companion demonstrator (no hardware capture)\nDefault: node companion/serve.js\nExplicit LAN HTTPS: node companion/serve.js --lan-ip PRIVATE_IP --tls-cert CERT_PEM --tls-key KEY_PEM [--controller-port 8443]\nHost controls always remain on 127.0.0.1. Use a certificate trusted by your controller.');
    return;
  }
  const runtime=await startCompanion(config);
  console.log('Companion pairing demonstrator (no hardware capture).');
  console.log('Host UI (on this computer): ' + runtime.hostUrl);
  console.log('Controller UI: ' + runtime.controllerUrl);
  console.log('Host access key (enter only in the local Host UI; not the controller): ' + runtime.hostKey);
  if(config.controllerTls) console.log('HTTPS private-network mode. Verify the certificate on the controller; do not ignore browser certificate warnings.');
  const stop=async()=>{await runtime.close();process.exit(0);};
  process.once('SIGINT',stop);process.once('SIGTERM',stop);
}

if (require.main === module) main().catch(error=>{console.error(error.message);process.exitCode=1;});
module.exports = { configFromArgs };
