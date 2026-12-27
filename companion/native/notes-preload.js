'use strict';
const { contextBridge,ipcRenderer }=require('electron');
contextBridge.exposeInMainWorld('sharedNotes',Object.freeze({
  onContent:callback=>{
    if(typeof callback!=='function')return;
    ipcRenderer.on('companion:note-content',(_event,value)=>callback(value));
  }
}));
