'use strict';
// Use disposable loopback TLS material and a synthetic controller process.
// The test does not install a CA in system trust or capture any media.
const { _electron }=require('playwright');
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const {X509Certificate}=require('node:crypto');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const https=require('node:https');

function request(base,route,{cert,body,token}={}){
  return new Promise((resolve,reject)=>{
    const r=https.request(base+route,{method:body?'POST':'GET',...(cert?{ca:cert}:{}),headers:{...(body?{Origin:base,'Content-Type':'application/json'}:{}),...(token?{Authorization:'Bearer '+token}:{})}},res=>{
      const parts=[];res.on('data',c=>parts.push(c));res.on('error',reject);res.on('end',()=>{
        const text=Buffer.concat(parts).toString();
        let json;try{json=JSON.parse(text);}catch{}
        resolve({status:res.statusCode,text,json});
      });
    });
    r.setTimeout(5000,()=>r.destroy(new Error('HTTPS timeout')));
    r.on('error',reject);r.end(body?JSON.stringify(body):undefined);
  });
}
(async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'companion-native-tls-'));
  let desktop;
  try{
    const certFile=path.join(dir,'cert.pem'),keyFile=path.join(dir,'key.pem');
    execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=Companion CI loopback','-addext','subjectAltName=IP:127.0.0.1','-keyout',keyFile,'-out',certFile],{stdio:'ignore',timeout:15000});
    const cert=await fs.readFile(certFile),fingerprint=new X509Certificate(cert).fingerprint256;
    const exe=process.env.COMPANION_TEST_EXE;
    desktop=await _electron.launch({executablePath:exe||require('electron'),args:[...(exe?[]:[path.resolve(__dirname,'../../companion/native')]),'--lan-ip','127.0.0.1','--tls-cert',certFile,'--tls-key',keyFile,'--controller-port','0']});
    const host=await desktop.firstWindow();await host.getByText('Ready',{exact:true}).waitFor();
    const base=await host.getByLabel('Controller address').inputValue();
    assert.match(base,/^https:\/\/127\.0\.0\.1:/);
    assert.match(await host.locator('#connection-mode').textContent(),/Private HTTPS/);
    assert.ok((await host.locator('#certificate-details').textContent()).includes(fingerprint));
    await assert.rejects(request(base,'/'),/certificate|self.signed/i);
    const page=await request(base,'/',{cert});assert.equal(page.status,200);
    await host.getByRole('button',{name:'Create invitation'}).click();
    const code=await host.getByLabel('One-time pairing invitation').inputValue();
    const claimed=await request(base,'/api/controller/claim',{cert,body:{code,deviceName:'TLS smoke controller'}});
    assert.equal(claimed.status,200);
    const token=claimed.json.data.token;
    assert.equal(claimed.json.data.state,'pending');
    await host.getByRole('button',{name:'Approve device'}).click();
    await host.getByText('Paired: TLS smoke controller',{exact:true}).waitFor();
    const status=await request(base,'/api/controller/status',{cert,token,body:{}});
    assert.equal(status.json.data.state,'paired');
    assert.equal(status.text.includes(fingerprint),false);
    assert.equal(Object.hasOwn(status.json.data,'connection'),false);
    const denied=await request(base,'/api/host/status',{cert,token,body:{}});
    assert.equal(denied.status,404);
    await host.getByRole('button',{name:'Stop all & disconnect'}).click();
    await host.getByText('Ready',{exact:true}).waitFor();
    const revoked=await request(base,'/api/controller/status',{cert,token,body:{}});
    assert.equal(revoked.status,400);
    console.log('Native HTTPS smoke passed: valid certificate, untrusted rejection, local-only diagnostic, visible approval and revocation.');
  }finally{
    if(desktop)await desktop.close();
    await fs.rm(dir,{recursive:true,force:true});
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
