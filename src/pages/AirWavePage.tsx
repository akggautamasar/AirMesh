import React, { useEffect, useRef, useState } from 'react';
import { ArrowLeft, Radio, Mic, Send, Shield, Download, Square, Repeat } from 'lucide-react';
import { RATE, MAX_PACKET, profiles, encodeWave, ChirpDecoder, resampler } from '../audio/airwave.js';
import { encryptBytes, decryptBytes } from '../utils/crypto';
import { float32ToWav } from '../audio/wavExport';
import { downloadBlob } from '../utils/download';

type Mode = 'fast' | 'balanced' | 'range';
type Decoder = { push: (data: Float32Array) => void };
const DecoderClass = ChirpDecoder as unknown as new (mode: Mode, receive: (packet: Uint8Array) => void, signal: (locked: boolean) => void) => Decoder;
const labels: Record<Mode, string> = {fast:'Fast · 40 ms', balanced:'Balanced · 60 ms', range:'Long range · 80 ms'};
const HEADER = 11; // version, encryption flag, remaining relays, random 64-bit ID
const idOf = (p: Uint8Array) => Array.from(p.subarray(3,11), x => x.toString(16).padStart(2,'0')).join('');
const valid = (p: Uint8Array) => p.length > HEADER && p.length <= MAX_PACKET && p[0] === 1 && p[1] <= 1 && p[2] <= 8 && (!p[1] || p.length >= HEADER + 44);
const duration = (bytes: number, mode: Mode) => Math.ceil(0.5+(10+14*(bytes+6))*profiles()[mode]/RATE);

export function AirWavePage({onBack}: {onBack: () => void}) {
  const [mode,setMode] = useState<Mode>('range');
  const [message,setMessage] = useState('');
  const [encrypted,setEncrypted] = useState(true);
  const [password,setPassword] = useState('');
  const [ttl,setTtl] = useState(3);
  const [busy,setBusy] = useState<'idle'|'listening'|'sending'>('idle');
  const [status,setStatus] = useState('Ready. Select the same profile on both phones.');
  const [packet,setPacket] = useState<Uint8Array|null>(null);
  const [received,setReceived] = useState<Uint8Array|null>(null);
  const [plain,setPlain] = useState('');
  const [receivePassword,setReceivePassword] = useState('');
  const [error,setError] = useState('');
  const [level,setLevel] = useState(0);
  const ctx = useRef<AudioContext|null>(null);
  const stream = useRef<MediaStream|null>(null);
  const processor = useRef<ScriptProcessorNode|null>(null);
  const player = useRef<AudioBufferSourceNode|null>(null);
  const generation = useRef(0);
  const seen = useRef(new Set<string>());
  const locked = useRef(false);
  const stop = () => {
    generation.current++;
    if(processor.current){processor.current.onaudioprocess=null;processor.current.disconnect();processor.current=null;}
    stream.current?.getTracks().forEach(t=>t.stop());stream.current=null;
    if(player.current){player.current.onended=null;try{player.current.stop();}catch{}player.current=null;}
    if(ctx.current){void ctx.current.close().catch(()=>{});ctx.current=null;}
    locked.current=false;
  };
  useEffect(()=>()=>stop(),[]);
  const cancel = () => {stop();setBusy('idle');setLevel(0);setStatus('Stopped.');};
  const failed = (e: unknown) => {stop();setBusy('idle');setError(e instanceof Error?e.message:String(e));};
  const start = async () => {
    stop(); const token=generation.current;setBusy('listening');setError('');setLevel(0);setStatus('Waiting for chirp preamble…');
    try{
      if(!navigator.mediaDevices?.getUserMedia)throw Error('Microphone requires HTTPS or localhost.');
      const ac=new AudioContext({sampleRate:48000});ctx.current=ac;await ac.resume();
      if(token!==generation.current)return;
      const mic=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:false,noiseSuppression:false,autoGainControl:false,channelCount:1}});
      if(token!==generation.current){mic.getTracks().forEach(t=>t.stop());return;}
      stream.current=mic;
      const down=resampler(ac.sampleRate);
      const decoder=new DecoderClass(mode,(p)=>{
        if(token!==generation.current||!valid(p))return;
        const id=idOf(p);
        if(seen.current.has(id)){setStatus('Duplicate packet ignored; listening…');return;}
        if(seen.current.size>=256)seen.current.delete(seen.current.values().next().value!);
        seen.current.add(id);setReceived(p);setPlain(p[1]?'':new TextDecoder().decode(p.subarray(HEADER)));setReceivePassword('');
        stop();setBusy('idle');setLevel(0);setStatus('Packet received · CRC verified.'); 
      },(sync)=>{locked.current=sync;setStatus(sync?'Signal locked · decoding…':'Waiting for valid packet…');});
      const input=ac.createMediaStreamSource(mic),node=ac.createScriptProcessor(2048,1,1),mute=ac.createGain();
      mute.gain.value=0;processor.current=node;
      let last=0;
      node.onaudioprocess=e=>{
        if(token!==generation.current)return;
        const samples=e.inputBuffer.getChannelData(0);
        if(performance.now()-last>150){let sum=0;for(const x of samples)sum+=x*x;setLevel(Math.min(100,Math.round(Math.sqrt(sum/samples.length)*500)));last=performance.now();}
        try{decoder.push(down(samples));}catch(e){failed(e);}
      };
      input.connect(node);node.connect(mute);mute.connect(ac.destination);
    }catch(e){if(token===generation.current)failed(e);}
  };
  const send = async (forward?: Uint8Array) => {
    stop();const token=generation.current;setBusy('sending');setError('');setStatus('Preparing acoustic packet…');
    try{
      const ac=new AudioContext();ctx.current=ac;await ac.resume();
      if(token!==generation.current)return;
      let p: Uint8Array;
      if(forward){p=forward.slice();if(!valid(p)||p[2]===0)throw Error('Relay limit reached');p[2]--;}
      else{
        let data=new TextEncoder().encode(message.trim());
        if(!data.length)throw Error('Enter a message.');
        if(encrypted&&!password)throw Error('Set a shared password or explicitly turn encryption off.');
        if(data.length>MAX_PACKET-HEADER-(encrypted?44:0))throw Error('Message exceeds the UTF-8 byte limit.');
        if(encrypted)data=await encryptBytes(data,password);
        p=new Uint8Array(HEADER+data.length);p.set([1,encrypted?1:0,ttl]);p.set(crypto.getRandomValues(new Uint8Array(8)),3);p.set(data,HEADER);
      }
      if(token!==generation.current)return;
      const wave=encodeWave(p,mode),buffer=ac.createBuffer(1,wave.length,RATE);buffer.copyToChannel(wave,0);
      const source=ac.createBufferSource();player.current=source;source.buffer=buffer;source.connect(ac.destination);
      setPacket(p);setStatus('Transmitting · approximately '+duration(p.length,mode)+' seconds. Keep devices still.');
      source.onended=()=>{if(token!==generation.current)return;stop();setBusy('idle');setStatus('Playback complete. Delivery is not confirmed.');};
      source.start();
    }catch(e){if(token===generation.current)failed(e);}
  };
  const decrypt = async () => {
    if(!received||!received[1]||!receivePassword)return;
    try{setError('');const result=await decryptBytes(received.subarray(HEADER),receivePassword);setPlain(new TextDecoder().decode(result));}
    catch(e){setError(e instanceof Error?e.message:String(e));}
  };
  const n=new TextEncoder().encode(message.trim()).length;
  const max=MAX_PACKET-HEADER-(encrypted?44:0);
  const field='w-full rounded-xl border border-white/10 bg-white/5 p-3 text-white';
  const btn='flex items-center justify-center gap-2 rounded-xl border border-white/10 bg-white/10 px-4 py-3 font-semibold disabled:opacity-40';
  return <div className="min-h-[100dvh] bg-[#020408] text-slate-200 px-4 py-6">
    <div className="mx-auto max-w-xl space-y-5">
      <header className="flex items-center gap-3"><button onClick={()=>{stop();onBack();}} className={btn} aria-label="Back"><ArrowLeft size={18}/></button><Radio className="text-cyan-400"/><div><h1 className="text-2xl font-black">AirWave <span className="text-cyan-400">Lab</span></h1><p className="text-xs text-slate-400">Experimental long-range acoustic modem</p></div></header>
      <p className="text-sm text-slate-400">Offline after loading · audible 900–2900 Hz chirps · error correction · no measured range guarantee. Use a comfortable volume, away from ears and animals.</p>
      <section className="rounded-2xl border border-white/10 bg-white/5 p-4 space-y-3">
        <label className="block text-sm font-semibold">Transmission profile (must match on both devices)</label>
        <select className={field} disabled={busy!=='idle'} value={mode} onChange={e=>setMode(e.target.value as Mode)}>{Object.entries(labels).map(([k,v])=><option key={k} value={k} className="bg-slate-900">{v}</option>)}</select>
        <p className="text-xs text-slate-400">Longer chirps trade speed for more signal integration. This is not a silent mode.</p>
        <div role="status" className="text-sm text-cyan-300">{status}</div>
        {busy==='listening'&&<div className="h-2 rounded-full bg-slate-800"><div className="h-full rounded-full bg-cyan-400" style={{width:level+'%'}}/></div>}
        {error&&<p role="alert" className="text-sm text-red-300">{error}</p>}
        {busy!=='idle'?<button className={btn+' w-full'} onClick={cancel}><Square size={16}/> Stop</button>:<button className={btn+' w-full'} onClick={start}><Mic size={18}/> Listen for packet</button>}
      </section>
      <section className="rounded-2xl border border-white/10 bg-white/5 p-4 space-y-3">
        <h2 className="font-bold">Send message</h2>
        <textarea className={field} rows={3} value={message} disabled={busy!=='idle'} onChange={e=>setMessage(e.target.value)} placeholder="Short text message"/>
        <div className="flex justify-between text-xs text-slate-400"><span>{n}/{max} UTF-8 bytes</span><span>~{duration(HEADER+Math.min(n,max)+(encrypted?44:0),mode)} s</span></div>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={encrypted} disabled={busy!=='idle'} onChange={e=>setEncrypted(e.target.checked)}/><Shield size={16}/> Password encryption (AES-GCM)</label>
        {encrypted&&<input type="password" className={field} value={password} disabled={busy!=='idle'} onChange={e=>setPassword(e.target.value)} placeholder="Shared password"/>}
        {!encrypted&&<p className="text-xs text-amber-300">Anyone with a compatible receiver can read this message.</p>}
        <label className="block text-sm">Remaining manual relays: {ttl}<input type="range" className="w-full" min={0} max={8} value={ttl} disabled={busy!=='idle'} onChange={e=>setTtl(+e.target.value)}/></label>
        <button className={btn+' w-full bg-cyan-700'} disabled={busy!=='idle'||!n||n>max||(encrypted&&!password)} onClick={()=>void send()}><Send size={17}/> Transmit</button>
        {packet&&<button className={btn+' w-full'} disabled={busy!=='idle'} onClick={()=>downloadBlob(float32ToWav(encodeWave(packet,mode),RATE),'airwave-'+mode+'.wav')}><Download size={17}/> Download last packet WAV</button>}
      </section>
      {received&&<section className="rounded-2xl border border-cyan-500/30 bg-cyan-500/5 p-4 space-y-3">
        <h2 className="font-bold">Received packet</h2><p className="text-xs text-slate-400">ID: {idOf(received)} · {received[2]} relays remaining · {received[1]?'Encrypted':'Unencrypted'}</p>
        {received[1]&&!plain&&<><input type="password" className={field} value={receivePassword} onChange={e=>setReceivePassword(e.target.value)} placeholder="Shared password"/><button className={btn+' w-full'} disabled={!receivePassword} onClick={decrypt}>Decrypt message</button></>}
        {plain&&<p className="whitespace-pre-wrap break-words rounded-xl bg-black/30 p-3">{plain}</p>}
        <button className={btn+' w-full'} disabled={busy!=='idle'||received[2]===0} onClick={()=>void send(received)}><Repeat size={17}/> Forward packet (one fewer hop)</button>
        <p className="text-xs text-slate-400">Forwarding does not require the password. Relay limits are advisory; packet metadata is not authenticated. This is manual forwarding, not automatic mesh routing.</p>
      </section>}
      <p className="text-center text-xs text-slate-500">AirMesh · Made with ♥ by AiR</p>
    </div>
  </div>;
}
