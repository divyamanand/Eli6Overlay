'use strict';
// Only the separate Companion Host uses this pin. The upstream app is not
// packaged or loaded by it. Bump this value and exercise every native test
// before changing the runtime.
const ELECTRON_VERSION='45.8.2';
function assertRuntime(version){
  if(version!==ELECTRON_VERSION)throw new Error('Companion Host requires Electron '+ELECTRON_VERSION+'. Use the current Companion installer or documented development dependency.');
}
module.exports={ELECTRON_VERSION,assertRuntime};
