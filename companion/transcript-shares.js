'use strict';
const {randomUUID}=require('node:crypto');
const {performance}=require('node:perf_hooks');
const {MAX_TEXT_BYTES}=require('./transcription');

class TranscriptShares {
  #offer=null; #result; #controller; #clock; #readyMs; #receivedMs; #change;
  constructor({getResult,getControllerId,clock=()=>performance.now(),readyMs=120000,receivedMs=300000,onChange=()=>{}}={}){
    if(typeof getResult!=='function'||typeof getControllerId!=='function'||typeof clock!=='function'||
       [readyMs,receivedMs].some(n=>!Number.isFinite(n)||n<=0))throw new Error('Invalid transcript sharing configuration');
    this.#result=getResult;this.#controller=getControllerId;this.#clock=clock;
    this.#readyMs=readyMs;this.#receivedMs=receivedMs;this.#change=onChange;
  }
  #public(o){return{id:o.id,source:o.source,name:o.name,size:o.size,state:o.state};}
  offer(resultId,controllerId){
    this.reconcile();
    if(typeof controllerId!=='string'||this.#controller()!==controllerId)throw new Error('Select the currently paired visible recipient');
    if(this.#offer)throw new Error('Revoke the current transcript share first');
    const result=this.#result(resultId);
    if(!result||!['microphone','system-audio'].includes(result.source)||typeof result.text!=='string'||!result.text.trim()||
       Buffer.byteLength(result.text)>MAX_TEXT_BYTES)throw new Error('Select a completed nonempty transcript');
    const id=randomUUID();
    this.#offer={id,resultId,controllerId,source:result.source,name:'transcript-'+id+'.txt',text:result.text,
      size:Buffer.byteLength(result.text),state:'ready',until:this.#clock()+this.#readyMs};
    this.#change();return this.hostStatus();
  }
  reconcile(){
    const o=this.#offer;
    if(o&&(this.#clock()>=o.until||this.#controller()!==o.controllerId))this.revoke(o.id);
  }
  hostStatus(){
    this.reconcile();const o=this.#offer;
    return o?{...this.#public(o),resultId:o.resultId,controllerId:o.controllerId}:null;
  }
  controllerStatus(controllerId){
    this.reconcile();const o=this.#offer;
    return o&&o.controllerId===controllerId?this.#public(o):null;
  }
  // Text is delivered only on one explicitly authorized receive, not in polls.
  receive(id,controllerId){
    this.reconcile();const o=this.#offer;
    if(!o||o.id!==id||o.controllerId!==controllerId||o.state!=='ready')throw new Error('Transcript share is not available');
    const text=o.text;o.text=null;o.state='sent';o.until=this.#clock()+this.#receivedMs;
    this.#change();return{...this.#public(o),text};
  }
  revoke(id=null){
    const o=this.#offer;
    if(!o||(id!==null&&id!==o.id))return false;
    this.#offer=null;this.#change();return true;
  }
}
module.exports={TranscriptShares};
