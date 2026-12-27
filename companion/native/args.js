'use strict';
const path=require('node:path');

/**
 * Electron's executable arguments (including Playwright's debugging flags)
 * precede the app entry. Only arguments AFTER the application path are ours.
 * Packaged executables have no separate app entry argument.
 */
function nativeArgs(argv,appPath,isPackaged=false){
  if(!Array.isArray(argv)||typeof appPath!=='string')throw new Error('Invalid native arguments');
  if(isPackaged){
    // Packaged Playwright launches prepend two ephemeral, loopback debug
    // switches. Never discard unknown switches or arbitrary positional input.
    const args=argv.slice(1);
    if(args[0]==='--inspect=0')args.shift();
    if(args[0]==='--remote-debugging-port=0')args.shift();
    return args;
  }
  const normalize=p=>{
    const absolute=path.resolve(p);
    return process.platform==='win32'?absolute.toLowerCase():absolute;
  };
  const targets=new Set([normalize(appPath),normalize(path.join(appPath,'main.js'))]);
  const index=argv.findIndex((arg,i)=>i>0&&typeof arg==='string'&&!arg.startsWith('-')&&targets.has(normalize(arg)));
  if(index<0)throw new Error('Unable to locate the Electron application entry');
  return argv.slice(index+1);
}
module.exports={nativeArgs};
