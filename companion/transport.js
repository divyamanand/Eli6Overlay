'use strict';

const { isIPv4 } = require('node:net');
const { X509Certificate, createPrivateKey } = require('node:crypto');

const LOOPBACK = '127.0.0.1';

function privateAddress(address) {
  if (typeof address !== 'string' || !isIPv4(address)) return false;
  const [a,b] = address.split('.').map(Number);
  return address === LOOPBACK || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

function validPort(port) {
  return Number.isInteger(port) && port >= 0 && port <= 65535;
}

function controllerTransport(config = null) {
  if (config === null) return { address: LOOPBACK, scheme: 'http', tlsOptions: null };
  if (!config || typeof config !== 'object' || !privateAddress(config.address)) {
    throw new Error('HTTPS controller requires an explicit private IPv4 interface (not a wildcard or public address)');
  }
  if (!config.cert || !config.key) throw new Error('A certificate and its private key are required for HTTPS');
  const cert = new X509Certificate(config.cert);
  const now = Date.now();
  if (Date.parse(cert.validFrom) > now || Date.parse(cert.validTo) <= now) throw new Error('TLS certificate is expired or not yet valid');
  if (!cert.checkIP(config.address)) throw new Error('TLS certificate must include the controller bind IP in its subject alternative names');
  if (!cert.checkPrivateKey(createPrivateKey(config.key))) throw new Error('TLS certificate and private key do not match');
  return { address: config.address, scheme: 'https',
    tlsOptions: { cert: config.cert, key: config.key, minVersion: 'TLSv1.2', handshakeTimeout: 5000 } };
}

function endpoint(scheme, address, port) {
  return new URL(scheme + '://' + address + ':' + port).origin;
}

module.exports = { LOOPBACK, privateAddress, validPort, controllerTransport, endpoint };
