'use strict';
const os=require('node:os');
const {X509Certificate}=require('node:crypto');
const {privateAddress,LOOPBACK}=require('../transport');

// Local diagnostics only. No network probing, discovery packets, trust
// changes or certificate downloads; do not place this in controller status.
function privateInterfaces(interfaces){
  const found=new Set();
  for(const entries of Object.values(interfaces||{})){
    if(!Array.isArray(entries))continue;
    for(const entry of entries){
      if(entry&&!entry.internal&&(entry.family==='IPv4'||entry.family===4)&&privateAddress(entry.address)&&entry.address!==LOOPBACK)
        found.add(entry.address);
    }
  }
  return [...found].sort();
}
function connectionDetails(url,tls,interfaces){
  const address=new URL(url);
  // The runtime has already validated transport, cert SAN and key.
  if(address.protocol==='http:'&&address.hostname===LOOPBACK&&!tls)
    return {mode:'local',addresses:privateInterfaces(interfaces),certificate:null};
  if(address.protocol!=='https:'||!tls||address.hostname!==tls.address||!privateAddress(tls.address))throw new Error('Unexpected controller transport');
  const cert=new X509Certificate(tls.cert);
  return {mode:'https',addresses:privateInterfaces(interfaces),certificate:{expiresAt:cert.validTo,sha256:cert.fingerprint256}};
}
function currentPrivateInterfaces(){
  try{return os.networkInterfaces();}catch{return {};}
}
module.exports={connectionDetails,privateInterfaces,currentPrivateInterfaces};
