// FILE: src/lib/voice-audio.ts
// Audio conversion for the phone line. Phone calls use 8 kHz mu-law audio; Gemini Live wants 16 kHz in and sends
// 24 kHz out (both 16-bit PCM). These classes translate between them.

// Audio conversion between Twilio phone audio (8 kHz G.711 mu-law) and Gemini Live
// (16-bit PCM: 16 kHz in, 24 kHz out). Pure functions + tiny state so chunk edges stay smooth.

// Constants of the G.711 mu-law telephone codec.
const BIAS = 0x84;
const CLIP = 32635;

// Turns one 8-bit phone-audio byte into a normal 16-bit loudness value.
export function mulawDecode(byte: number): number {
  const b = ~byte & 0xff;
  const exp = (b >> 4) & 0x07;
  const sample = (((b & 0x0f) << 3) + BIAS) << exp;
  return b & 0x80 ? BIAS - sample : sample - BIAS;
}

// Turns a 16-bit loudness value into one compressed 8-bit phone-audio byte.
export function mulawEncode(pcm: number): number {
  let s = pcm < 0 ? -pcm : pcm;
  const sign = pcm < 0 ? 0x80 : 0;
  if (s > CLIP) s = CLIP;
  s += BIAS;
  let exp = 7;
  for (let mask = 0x4000; (s & mask) === 0 && exp > 0; exp--, mask >>= 1);
  const mant = (s >> (exp + 3)) & 0x0f;
  return ~(sign | (exp << 4) | mant) & 0xff;
}

/** Caller audio: mu-law 8 kHz bytes -> PCM16 16 kHz little-endian bytes (linear 2x upsample). */
export class MulawToPcm16k {
  // Remembers the last sample so the gap between audio chunks stays smooth.
  private prev = 0;
  process(mulaw: Uint8Array): Buffer {
    const out = Buffer.alloc(mulaw.length * 4);
    let o = 0;
    for (const byte of mulaw) {
      const cur = mulawDecode(byte);
      // Insert a sample halfway between the previous and current one (that is the upsampling).
      out.writeInt16LE(Math.round((this.prev + cur) / 2), o);
      out.writeInt16LE(cur, o + 2);
      o += 4;
      this.prev = cur;
    }
    return out;
  }
}

/** Gemini audio: PCM16 24 kHz bytes -> mu-law 8 kHz bytes (average each 3 samples). */
export class Pcm24kToMulaw8k {
  // Leftover samples that didn't fill a group of three at the end of the last chunk.
  private carry: number[] = [];
  process(pcm: Uint8Array): Buffer {
    const buf = Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength - (pcm.byteLength % 2));
    const samples = this.carry;
    for (let i = 0; i < buf.length; i += 2) samples.push(buf.readInt16LE(i));
    // Only convert complete groups of 3 samples; keep the remainder for the next chunk.
    const whole = samples.length - (samples.length % 3);
    const out = Buffer.alloc(whole / 3);
    for (let i = 0, o = 0; i < whole; i += 3, o++) {
      // Average each group of 3 samples into 1 (a simple low-pass), then compress.
      out[o] = mulawEncode(Math.round((samples[i] + samples[i + 1] + samples[i + 2]) / 3));
    }
    this.carry = samples.slice(whole);
    return out;
  }
  // Throw away leftover audio, used when the caller interrupts Rafiq.
  reset() {
    this.carry = [];
  }
}
