'use strict';
const {fork}=require('node:child_process');
const {once}=require('node:events');
const path=require('node:path');
const assert=require('node:assert/strict');
async function until(check,timeout=6000){
  const deadline=Date.now()+timeout;
  while(Date.now()<deadline){const result=await check();if(result)return result;await new Promise(r=>setTimeout(r,40));}
  throw new Error('Live test state did not converge');
}
async function liveFixture(t,{mode='normal',env={}}={}){
  const child=fork(path.join(__dirname,'live-host-fixture.js'),[],{
    stdio:['ignore','ignore','ignore','ipc'],env:{...process.env,TEST_LIVE_MODE:mode,...env}
  });
  let next=0;
  const local=(action,params={})=>new Promise((resolve,reject)=>{
    const id=++next,deadline=setTimeout(()=>finish(new Error('Test host IPC timeout')),8000);
    const onMessage=m=>{if(m.id===id)finish(m.error?new Error(m.error):null,m.data);};
    const onExit=()=>finish(new Error('Test host exited'));
    function finish(error,data){clearTimeout(deadline);child.off('message',onMessage);child.off('exit',onExit);error?reject(error):resolve(data);}
    child.on('message',onMessage);child.once('exit',onExit);
    child.send({id,action,...params},error=>{if(error)finish(error);});
  });
  t.after(async()=>{
    if(child.exitCode===null&&child.signalCode===null){
      const exited=once(child,'exit');try{await local('stop');}catch{child.kill();}await exited;
    }
  });
  const [runtime]=await once(child,'message');assert.ifError(runtime.error);assert.equal(runtime.hostUrl,null);
  const url=runtime.url;
  const api=(route,body={},token=null,headers={},signal=undefined)=>fetch(url+'/api/controller/'+route,{
    method:'POST',headers:{Origin:url,'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{}),...headers},
    body:JSON.stringify(body),signal
  });
  async function pair(){
    const {code}=await local('invite');
    const response=await api('claim',{code,deviceName:'Live test controller'});
    assert.equal(response.status,200);
    const {data:{token}}=await response.json();
    return{token,controller:await local('approve-pair')};
  }
  async function requestScope(source,token,controller){
    const response=await api('request',{source,mode:'listen'},token);
    assert.equal(response.status,200);
    const {data:scope}=await response.json();
    await local('approve-scope',{scopeId:scope.id});
    return {scope,enable:()=>local('arm',{scopeId:scope.id,source,controllerId:controller.id})};
  }
  return{url,local,api,pair,requestScope};
}
module.exports={liveFixture,until};
