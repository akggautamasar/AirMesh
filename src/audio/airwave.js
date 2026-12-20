// Experimental audible binary chirp modem. Hamming(7,4), interleaving, CRC32.
export const RATE=8000;
export const MAX_PACKET=128;
const PREAMBLE=[1,0,1,1,0,0,1,0,0,1];
function profiles(){return {fast:320,balanced:480,range:640};}

function templates(n){return [0,1].map(bit=>{const s=new Float32Array(n),c=new Float32Array(n);for(let i=0;i<n;i++){const t=i/RATE,p=2*Math.PI*((bit?900:2900)*t+(bit?1:-1)*2000*t*t/(2*n/RATE)),w=Math.min(1,i/16,(n-1-i)/16);s[i]=Math.sin(p)*w;c[i]=Math.cos(p)*w;}return {s,c};});}

function crc32(bytes){let c=0xffffffff;for(const b of bytes){c^=b;for(let j=0;j<8;j++)c=(c>>>1)^((c&1)?0xedb88320:0);}return (c^0xffffffff)>>>0;}

function hamming(n){const a=(n>>3)&1,b=(n>>2)&1,c=(n>>1)&1,d=n&1;return [a^b^d,a^c^d,a,b^c^d,b,c,d];}

function unhamming(bits){const x=bits.slice(),p=(x[0]^x[2]^x[4]^x[6])+2*(x[1]^x[2]^x[5]^x[6])+4*(x[3]^x[4]^x[5]^x[6]);if(p)x[p-1]^=1;return (x[2]<<3)|(x[4]<<2)|(x[5]<<1)|x[6];}

function byteBits(b){const a=hamming(b>>4),c=hamming(b&15);return a.flatMap((v,i)=>[v,c[i]]);}

function readByte(bits){return (unhamming(bits.filter((_,i)=>i%2===0))<<4)|unhamming(bits.filter((_,i)=>i%2===1));}

function encodeWave(packet,mode="range"){if(packet.length<1||packet.length>MAX_PACKET)throw Error("Packet must contain 1–128 bytes");const n=profiles()[mode];if(!n)throw Error("Unknown profile");const crc=crc32(packet),bytes=[packet.length,packet.length^255,...packet,crc>>>24,(crc>>>16)&255,(crc>>>8)&255,crc&255],bits=[...PREAMBLE,...bytes.flatMap(byteBits)],t=templates(n),out=new Float32Array(RATE/4+bits.length*n+RATE/4);bits.forEach((b,i)=>{const s=t[b].s;for(let j=0;j<n;j++)out[RATE/4+i*n+j]=s[j]*0.22;});return out;}

function score(buffer,at,t,n){let e=1e-12,a=0,b=0,c=0,d=0;for(let i=0;i<n;i++){const v=buffer[at+i];e+=v*v;a+=v*t[0].s[i];b+=v*t[0].c[i];c+=v*t[1].s[i];d+=v*t[1].c[i];}const x=(a*a+b*b)/(e*n/2),y=(c*c+d*d)/(e*n/2);return {bit:y>x?1:0,strength:Math.max(x,y),margin:Math.abs(x-y)};}

class ChirpDecoder{
constructor(mode="range",onPacket=()=>{},onSignal=()=>{}){this.n=profiles()[mode];if(!this.n)throw Error("Unknown profile");this.t=templates(this.n);this.onPacket=onPacket;this.onSignal=onSignal;this.buffer=new Float32Array(0);this.pos=0;this.locked=false;this.bits=[];this.bytes=[];this.needed=0;}
reset(){this.locked=false;this.bits=[];this.bytes=[];this.needed=0;this.onSignal(false);}
push(chunk){const joined=new Float32Array(this.buffer.length+chunk.length);joined.set(this.buffer);joined.set(chunk,this.buffer.length);this.buffer=joined;const n=this.n;
while(true){if(!this.locked){if(this.pos+PREAMBLE.length*n+4>this.buffer.length)break;const first=score(this.buffer,this.pos,this.t,n);if(first.bit!==PREAMBLE[0]||first.strength<0.28||first.margin<0.15){this.pos+=2;continue;}let best=-1,bestAt=this.pos;for(let delta=-2;delta<=3;delta++){const at=this.pos+delta;if(at<0)continue;let sum=0,ok=true;for(let j=0;j<PREAMBLE.length;j++){const s=score(this.buffer,at+j*n,this.t,n);if(s.bit!==PREAMBLE[j]||s.strength<0.24||s.margin<0.10){ok=false;break;}sum+=s.strength;}if(ok&&sum>best){best=sum;bestAt=at;}}if(best<0){this.pos+=2;continue;}this.pos=bestAt+PREAMBLE.length*n;this.locked=true;this.onSignal(true);continue;}
if(this.pos+n+2>this.buffer.length)break;let best=score(this.buffer,this.pos,this.t,n),shift=0;for(const d of [-1,1]){if(this.pos+d<0)continue;const s=score(this.buffer,this.pos+d,this.t,n);if(s.strength>best.strength+0.025){best=s;shift=d;}}this.pos+=n+shift;this.bits.push(best.bit);if(this.bits.length!==14)continue;this.bytes.push(readByte(this.bits));this.bits=[];if(this.bytes.length===2){const [len,check]=this.bytes;if(len<1||len>MAX_PACKET||(len^255)!==check){this.reset();continue;}this.needed=len+6;}if(this.needed&&this.bytes.length===this.needed){const p=Uint8Array.from(this.bytes.slice(2,-4)),v=this.bytes.slice(-4),expected=((v[0]<<24)|(v[1]<<16)|(v[2]<<8)|v[3])>>>0;const good=crc32(p)===expected;this.reset();if(good)this.onPacket(p);}}
const drop=Math.max(0,this.pos-4);if(drop){this.buffer=this.buffer.slice(drop);this.pos-=drop;}}
}

function resampler(sourceRate){if(sourceRate<RATE)throw Error("Unsupported microphone sample rate");let phase=0,sum=0,count=0;return input=>{const out=[];for(const v of input){sum+=v;count++;phase+=RATE;if(phase>=sourceRate){out.push(sum/count);phase-=sourceRate;sum=0;count=0;}}return Float32Array.from(out);};}
export { profiles, encodeWave, ChirpDecoder, resampler, crc32 };
