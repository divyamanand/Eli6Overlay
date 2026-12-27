'use strict';

// Tiny PCM scheduler. The receiver retains less than one 20 ms input block
// and at most 300 ms of scheduled audio; nothing is written to storage.
class LivePcmPlayer {
  constructor(context,sampleRate,channels){
    if(!Number.isSafeInteger(sampleRate)||sampleRate<8000||sampleRate>96000||![1,2].includes(channels))throw new Error('Unsupported live audio format');
    this.context=context;this.rate=sampleRate;this.channels=channels;
    this.frames=Math.round(sampleRate*0.02);
    this.pending=new Uint8Array(this.frames*channels*2);this.used=0;
    this.nodes=new Set();this.next=0;this.closed=false;
  }
  push(chunk){
    if(this.closed)return;
    if(!(chunk instanceof Uint8Array)||chunk.byteLength>1024*1024)throw new Error('Invalid live PCM chunk');
    if(this.context.state!=='running')throw new Error('Audio playback is not running');
    for(let pos=0;pos<chunk.length;){
      const count=Math.min(this.pending.length-this.used,chunk.length-pos);
      this.pending.set(chunk.subarray(pos,pos+count),this.used);this.used+=count;pos+=count;
      if(this.used===this.pending.length){this.schedule();this.used=0;}
    }
  }
  schedule(){
    const context=this.context,now=context.currentTime;
    // Skip obsolete scheduled audio if bursts or clock drift exceed the
    // latency budget. Never accumulate an unbounded playback backlog.
    if(this.next>now+0.28||this.nodes.size>=16){this.discard();this.next=0;}
    if(this.next<now+0.015)this.next=now+0.06;
    const buffer=context.createBuffer(this.channels,this.frames,this.rate);
    const view=new DataView(this.pending.buffer);
    for(let ch=0;ch<this.channels;ch++){
      const output=buffer.getChannelData(ch);
      for(let i=0;i<this.frames;i++)output[i]=view.getInt16((i*this.channels+ch)*2,true)/32768;
    }
    const node=context.createBufferSource();node.buffer=buffer;node.connect(context.destination);
    node.onended=()=>{this.nodes.delete(node);try{node.disconnect();}catch{}};
    this.nodes.add(node);
    node.start(this.next);this.next+=this.frames/this.rate;
  }
  discard(){
    for(const node of this.nodes){node.onended=null;try{node.stop();node.disconnect();}catch{}}
    this.nodes.clear();
  }
  close(){this.closed=true;this.used=0;this.discard();}
}
if(typeof module!=='undefined')module.exports={LivePcmPlayer};
