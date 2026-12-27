'use strict';
const {performance}=require('node:perf_hooks');

// Electron 45 distinguishes display-capture from camera/microphone media.
// Only video-only display requests with an explicit one-use permit may pass.
// This preflight is NOT a source grant. Only the trusted
// host renderer's explicit second Start action may open a short one-use
// preflight; actual source selection still requires Chromium's userGesture,
// video-only request, exact approved display and the live capture lease.
class DisplayPermission {
  #permit=null;#clock;#duration;
  constructor({clock=()=>performance.now(),duration=3500}={}){
    this.#clock=clock;this.#duration=duration;
  }
  begin(id){
    if(typeof id!=='string'||!id)throw new Error('Invalid display approval');
    if(this.#permit?.id===id)throw new Error('Start has already been requested');
    this.#permit={id,until:this.#clock()+this.#duration,requested:false};
  }
  #active(id){
    const p=this.#permit;
    return !!p&&p.id===id&&this.#clock()<p.until;
  }
  request(id,permission,details){
    if(!this.#active(id)||this.#permit.requested||permission!=='display-capture'||!Array.isArray(details?.mediaTypes)||details.mediaTypes.length!==1||details.mediaTypes[0]!=='video')return false;
    this.#permit.requested=true;
    return true;
  }
  take(id){
    if(!this.#active(id)||!this.#permit.requested)return false;
    this.#permit=null;return true;
  }
  revoke(id=null){
    if(id===null||this.#permit?.id===id)this.#permit=null;
  }
}
module.exports={DisplayPermission};
