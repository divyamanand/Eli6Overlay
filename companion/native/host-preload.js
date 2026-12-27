'use strict';
const { contextBridge,ipcRenderer }=require('electron');
const allowed=new Set(['status','invite','approve-pair','deny-pair','approve-scope','deny-scope','stop-scope','revoke','choose-recording-folder','start-recording','offer-audio','revoke-audio','enable-live']);
contextBridge.exposeInMainWorld('companionHost',Object.freeze({
  action:(action,body={})=>allowed.has(action)?ipcRenderer.invoke('companion:host',action,body):Promise.reject(new Error('Unknown host action'))
}));
