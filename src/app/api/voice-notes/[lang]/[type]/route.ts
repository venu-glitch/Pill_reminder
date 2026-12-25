import { NextRequest, NextResponse } from "next/server";
import { getLanguagePack } from "@/i18n";

/**
 * Generates a valid PCM WAV audio chime + returns the localized voice script header
 * for elderly/low-literacy patients in EN or HI.
 * In production, plug an Indic/Arabic TTS engine (e.g. Bhashini / Azure Speech) behind this route.
 */
function buildToneWavBuffer(freqHz: number, durationSec = 1.2): Buffer {
  const sampleRate = 8000;
  const numSamples = Math.floor(sampleRate * durationSec);
  const dataSize = numSamples * 2;
  const buffer = Buffer.alloc(44 + dataSize);

  buffer.write("RIFF", 0);
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write("WAVE", 8);
  buffer.write("fmt ", 12);
  buffer.writeUInt32LE(16, 16); // PCM
  buffer.writeUInt16LE(1, 20); // Linear PCM
  buffer.writeUInt16LE(1, 22); // Mono
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write("data", 36);
  buffer.writeUInt32LE(dataSize, 40);

  for (let i = 0; i < numSamples; i++) {
    const t = i / sampleRate;
    // Gentle two-tone pharmacy chime envelope
    const freq = t < durationSec / 2 ? freqHz : freqHz * 1.25;
    const envelope = Math.min(1, t * 10) * Math.max(0, 1 - t / durationSec);
    const sample = Math.round(Math.sin(2 * Math.PI * freq * t) * 12000 * envelope);
    buffer.writeInt16LE(sample, 44 + i * 2);
  }
  return buffer;
}

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ lang: string; type: string }> }
) {
  const { lang, type } = await context.params;
  const pack = getLanguagePack(lang);
  const entry = (pack as Record<string, { voice_script?: string; body?: string }>)[type];
  const script = entry?.voice_script || entry?.body || pack.dose_morning.voice_script;
  const wav = buildToneWavBuffer(lang === "hi" ? 523.25 : 440, 1.0);

  return new NextResponse(new Uint8Array(wav), {
    status: 200,
    headers: {
      "Content-Type": "audio/wav",
      "Content-Length": String(wav.length),
      "Cache-Control": "public, max-age=3600",
      "X-Voice-Locale": pack.locale,
      "X-Voice-Script": encodeURIComponent(script),
    },
  });
}
