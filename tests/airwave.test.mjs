import test from 'node:test';
import assert from 'node:assert/strict';
import { RATE, profiles, encodeWave, ChirpDecoder, crc32, resampler } from '../src/audio/airwave.js';

const packet = new TextEncoder().encode('AirMesh नमस्ते');
function decode(samples, mode) {
  const found=[];
  const d=new ChirpDecoder(mode,p=>found.push(p));
  for(let i=0;i<samples.length;i+=257)d.push(samples.subarray(i,i+257));
  return found;
}
for(const mode of Object.keys(profiles())){
  test(mode+' clean loopback with arbitrary offset',()=>{
    const wave=encodeWave(packet,mode),shifted=new Float32Array(wave.length+137);
    shifted.set(wave,137);
    assert.deepEqual(decode(shifted,mode),[packet]);
  });
  test(mode+' attenuation and seeded noise',()=>{
    const wave=encodeWave(packet,mode),shifted=new Float32Array(wave.length+137);
    let seed=19;
    for(let i=0;i<shifted.length;i++){
      seed=(Math.imul(seed,1664525)+1013904223)>>>0;
      shifted[i]=(i>=137?wave[i-137]:0)*0.06+(seed/4294967296-0.5)*0.015;
    }
    assert.deepEqual(decode(shifted,mode),[packet]);
  });
}
test('CRC32 known vector',()=>assert.equal(crc32(new TextEncoder().encode('123456789')),0xcbf43926));
test('bounds and noise-only input',()=>{
  assert.throws(()=>encodeWave(new Uint8Array(129)));
  assert.throws(()=>encodeWave(new Uint8Array(0)));
  assert.deepEqual(decode(new Float32Array(RATE*2),'fast'),[]);
});
test('48 kHz downsampling preserves a constant',()=>{
  const down=resampler(48000);
  const a=down(new Float32Array(600).fill(.5));
  assert.equal(a.length,100);
  assert.ok(a.every(v=>v===.5));
});
