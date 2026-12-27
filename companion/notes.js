'use strict';

const { Buffer }=require('node:buffer');
const DEFAULT=Object.freeze({enabled:false,visible:false,text:'',x:1,y:0,width:0.65,height:0.5,opacity:1});
const RANGES=Object.freeze({x:[0,1],y:[0,1],width:[0.25,1],height:[0.25,1],opacity:[0.7,1]});
const FIELDS=new Set(['text','visible',...Object.keys(RANGES)]);

class SharedNotes {
  #state={...DEFAULT,revision:0};
  snapshot(){return {...this.#state};}
  activate(){if(this.#state.enabled)throw new Error('Shared notes are already approved');this.#state={...DEFAULT,enabled:true,visible:true,revision:this.#state.revision+1};return this.snapshot();}
  reset(){if(!this.#state.enabled&&!this.#state.text)return this.snapshot();this.#state={...DEFAULT,revision:this.#state.revision+1};return this.snapshot();}
  update(patch){
    if(!this.#state.enabled)throw new Error('Shared notes are not approved');
    if(!patch||typeof patch!=='object'||Array.isArray(patch)||Object.keys(patch).length===0||Object.keys(patch).some(k=>!FIELDS.has(k)))throw new Error('Invalid notes update');
    const next={...this.#state};
    for(const [key,value] of Object.entries(patch)){
      if(key==='text'){
        if(typeof value!=='string'||value.length>1000||Buffer.byteLength(value,'utf8')>3000||/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value))throw new Error('Shared notes text is limited to 1,000 characters and 3,000 UTF-8 bytes');
      }else if(key==='visible'){
        if(typeof value!=='boolean')throw new Error('Visibility must be a boolean');
      }else{
        const [min,max]=RANGES[key];
        if(typeof value!=='number'||!Number.isFinite(value)||value<min||value>max)throw new Error('Notes geometry or opacity is out of range');
      }
      next[key]=value;
    }
    this.#state={...next,revision:this.#state.revision+1};
    return this.snapshot();
  }
}

const MIN_W=260,MIN_H=180,GAP=12;
const right=r=>r.x+r.width,bottom=r=>r.y+r.height;
const rectangle=(x,y,width,height)=>({x,y,width,height});
function validRect(r){return r&&['x','y','width','height'].every(k=>Number.isFinite(r[k]))&&r.width>0&&r.height>0;}

/** Pick a non-overlapping area on the primary display; preserve local host controls. */
function notesBounds(workArea,hostBounds,state){
  if(!validRect(workArea)||!validRect(hostBounds))return null;
  const host=rectangle(hostBounds.x-GAP,hostBounds.y-GAP,hostBounds.width+2*GAP,hostBounds.height+2*GAP);
  let candidates;
  if(right(host)<=workArea.x||host.x>=right(workArea)||bottom(host)<=workArea.y||host.y>=bottom(workArea))candidates=[workArea];
  else candidates=[
    rectangle(workArea.x,workArea.y,Math.max(0,host.x-workArea.x),workArea.height),
    rectangle(Math.max(workArea.x,right(host)),workArea.y,Math.max(0,right(workArea)-right(host)),workArea.height),
    rectangle(workArea.x,workArea.y,workArea.width,Math.max(0,host.y-workArea.y)),
    rectangle(workArea.x,Math.max(workArea.y,bottom(host)),workArea.width,Math.max(0,bottom(workArea)-bottom(host)))
  ];
  const area=candidates.filter(r=>r.width>=MIN_W&&r.height>=MIN_H).sort((a,b)=>b.width*b.height-a.width*a.height)[0];
  if(!area)return null;
  const width=Math.min(area.width,Math.max(MIN_W,Math.round(area.width*state.width)));
  const height=Math.min(area.height,Math.max(MIN_H,Math.round(area.height*state.height)));
  return rectangle(Math.round(area.x+(area.width-width)*state.x),Math.round(area.y+(area.height-height)*state.y),Math.round(width),Math.round(height));
}
module.exports={SharedNotes,notesBounds};
