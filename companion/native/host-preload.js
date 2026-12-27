'use strict';
const { contextBridge,ipcRenderer }=require('electron');
const allowed=new Set(['status','copy-controller-url','open-setup-guide','reset-preferences','invite','approve-pair','deny-pair','approve-scope','deny-scope','stop-scope','revoke','choose-recording-folder','start-recording','offer-audio','revoke-audio','enable-live','choose-transcription-tool','start-transcription','offer-transcript','revoke-transcript','discard-transcript','copy-transcript','save-transcript','choose-screen-folder','arm-screen','offer-screen','revoke-screen']);
contextBridge.exposeInMainWorld('companionHost',Object.freeze({
  screenAction:(action,body={})=>['begin','activate','frame','complete','stop'].includes(action)?ipcRenderer.invoke('companion:screen',action,body):Promise.reject(new Error('Unknown screen action')),
  onScreenFinish:callback=>{if(typeof callback==='function')ipcRenderer.on('companion:screen-finish',(_event,id)=>callback(id));},
  onScreenStop:callback=>{if(typeof callback==='function')ipcRenderer.on('companion:screen-stop',(_event,id)=>callback(id));},
  action:(action,body={})=>allowed.has(action)?ipcRenderer.invoke('companion:host',action,body):Promise.reject(new Error('Unknown host action'))
}));
