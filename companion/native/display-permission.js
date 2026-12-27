'use strict';
const {performance}=require('node:perf_hooks');

// Electron 32's display-media request passes through a generic "media"
// permission callback (with an empty mediaTypes array) before the separate
// display handler. This preflight is NOT a source grant. Only the trusted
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
    if(!this.#active(id)||this.#permit.requested||permission!=='media'||!Array.isArray(details?.mediaTypes)||details.mediaTypes.length!==0)return false;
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
