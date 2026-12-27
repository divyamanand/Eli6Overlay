'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {fork}=require('node:child_process');
const {once}=require('node:events');
const assert=require('node:assert/strict');

async function makeSilence(directory,bytes=32000){
  const file=path.join(await fs.realpath(directory),'synthetic.wav');
  const data=Buffer.alloc(44+bytes);
  data.write('RIFF',0);data.writeUInt32LE(data.length-8,4);data.write('WAVEfmt ',8);
  data.writeUInt32LE(16,16);data.writeUInt16LE(1,20);data.writeUInt16LE(1,22);
  data.writeUInt32LE(16000,24);data.writeUInt32LE(32000,28);data.writeUInt16LE(2,32);
  data.writeUInt16LE(16,34);data.write('data',36);data.writeUInt32LE(bytes,40);
  await fs.writeFile(file,data,{flag:'wx'});
  return{file,data};
}

async function exportFixture(t,{bytes=32000,env={},fixtureName='audio-export-fixture.js'}={}){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'companion-export-'));
  const wav=await makeSilence(root,bytes);
  const child=fork(path.join(__dirname,fixtureName),[],{env:{...process.env,TEST_WAV:wav.file,...env},stdio:['ignore','ignore','ignore','ipc']});
  let next=0;
  async function local(action,params={}){
    const id=++next;
    return new Promise((resolve,reject)=>{
      const deadline=setTimeout(()=>finish(new Error('Test host IPC timeout')),5000);
      const onMessage=msg=>{if(msg.id===id)finish(msg.error?new Error(msg.error):null,msg.data);};
      const onExit=()=>finish(new Error('Test host exited'));
      function finish(err,data){clearTimeout(deadline);child.off('message',onMessage);child.off('exit',onExit);err?reject(err):resolve(data);}
      child.on('message',onMessage);child.once('exit',onExit);
      child.send({id,action,...params},err=>{if(err)finish(err);});
    });
  }
  t.after(async()=>{
    if(child.exitCode===null&&child.signalCode===null){
      const exited=once(child,'exit');
      try{await local('stop');}catch{child.kill();}
      await exited;
    }
    await fs.rm(root,{recursive:true,force:true});
  });
  const [runtime]=await once(child,'message');
  assert.ifError(runtime.error);assert.equal(runtime.hostUrl,null);
  const url=runtime.url;
  const api=(route,body={},token=null,headers={})=>fetch(url+'/api/controller/'+route,{
    method:'POST',headers:{Origin:url,'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{}),...headers},body:JSON.stringify(body)
  });
  async function pair(deviceName='Test Mac controller'){
    const {code}=await local('invite');
    const response=await api('claim',{code,deviceName});
    assert.equal(response.status,200);
    const {data:{token}}=await response.json();
    const controller=await local('approve-pair');
    return{token,controller};
  }
  return{url,api,local,pair,...wav};
}
module.exports={makeSilence,exportFixture};
