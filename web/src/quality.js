import { resolveQuality } from './api.js';
// Tidal-style quality tier from file properties. `stream` = server-side transcode setting ('original' | high | mid | low).
const STREAM_KBPS = { high: 256, mid: 160, low: 96 };

export function qualityOf(t, stream = 'original') {
  if (!t || t.missing || t.podcast) return null;
  stream = resolveQuality(stream);
  if (stream !== 'original' && STREAM_KBPS[stream]) {
    const kb = STREAM_KBPS[stream];
    return { tier: kb >= 256 ? 'High' : 'Normal', cls: 'lossy', detail: `MP3 ${kb} kbps (${stream})` };
  }
  const codec = String(t.format || '').replace(/^MPEG.*Layer 3.*/i, 'MP3').toUpperCase();
  const khz = t.sample_rate ? `${+(t.sample_rate / 1000).toFixed(1)} kHz` : '';
  if (t.lossless) {
    const hires = (t.bit_depth || 16) > 16 || (t.sample_rate || 44100) > 48000;
    const spec = [t.bit_depth ? `${t.bit_depth}-bit` : '', khz].filter(Boolean).join(' / ');
    return { tier: hires ? 'Hi-Res' : 'Lossless', cls: hires ? 'hires' : 'lossless', detail: `${codec} ${spec}`.trim() };
  }
  const kb = t.bitrate || 0;
  return { tier: kb >= 256 ? 'High' : 'Normal', cls: 'lossy', detail: `${codec}${kb ? ` ${kb} kbps` : ''}${khz ? ` / ${khz}` : ''}` };
}
