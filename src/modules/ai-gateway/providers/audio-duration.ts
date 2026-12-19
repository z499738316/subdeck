import { parseBuffer } from 'music-metadata';
import { MAX_AUDIO_SECONDS } from '../constants.js';

/** 只限制标签/元数据缓冲；音频数据由解析器跳过，不整段读入内存。 */
const METADATA_MEMORY_LIMIT = 4 * 1024 * 1024;
const METADATA_OPTIONS = {
  duration: true,
  skipCovers: true,
  skipPostHeaders: true,
  maxMemoryAllocation: METADATA_MEMORY_LIMIT,
} as const;

/** WAV fmt 块里参与自洽校验的字段（只读视图）。 */
interface WavHeader {
  audioFormat: number;
  channels: number;
  sampleRate: number;
  byteRate: number;
  blockAlign: number;
  bitsPerSample: number;
  dataSize: number;
}

/**
 * 各 WAV 格式标签对应的 music-metadata codec 名称。
 * 0xfffe 在 fmt 块达到 40 字节且带标准 GUID 时会解析为子格式，
 * 16 字节最小 fmt 块则保持未解析的 extensible 标签。
 */
const WAV_FORMAT_CODECS: Record<number, readonly string[]> = {
  1: ['PCM'],
  3: ['IEEE_FLOAT'],
  6: ['ALAW'],
  7: ['MULAW'],
  0xfffe: ['non-PCM (65534)', 'PCM', 'IEEE_FLOAT', 'ALAW', 'MULAW'],
};

/**
 * 读取 WAV 头里的 fmt 字段与 data 实际可用字节数；非法或头不自洽返回 null。
 * music-metadata 不暴露声明的 byteRate/blockAlign/data 大小，这里只做有界头校验。
 */
function readWavHeader(buffer: Buffer): WavHeader | null {
  if (buffer.length < 44) return null;
  if (buffer.toString('ascii', 0, 4) !== 'RIFF') return null;
  if (buffer.toString('ascii', 8, 12) !== 'WAVE') return null;
  let offset = 12;
  let fmt: Omit<WavHeader, 'dataSize'> | null = null;
  let dataSize = 0;
  while (offset + 8 <= buffer.length) {
    const id = buffer.toString('ascii', offset, offset + 4);
    const size = buffer.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (id === 'fmt ' && size >= 16 && body + 16 <= buffer.length) {
      fmt = {
        audioFormat: buffer.readUInt16LE(body),
        channels: buffer.readUInt16LE(body + 2),
        sampleRate: buffer.readUInt32LE(body + 4),
        byteRate: buffer.readUInt32LE(body + 8),
        blockAlign: buffer.readUInt16LE(body + 12),
        bitsPerSample: buffer.readUInt16LE(body + 14),
      };
    } else if (id === 'data') {
      /*
       * 声明 dataSize 小于实际剩余字节时，可能是在尾部夹带音频或伪造小头少计费：
       * 一律按未知处理，不做精确计费。声明大于实际（上传截断）才按实际字节计。
       */
      const actual = buffer.length - body;
      if (size < actual) return null;
      dataSize = actual;
    }
    offset = body + size + (size % 2);
    if (size <= 0) break;
  }
  if (!fmt || dataSize <= 0) return null;
  return { ...fmt, dataSize };
}

/** 按计费自洽规则校验 WAV 头并返回旧公式时长（实际 data 字节 / byteRate）。 */
function wavHeaderSeconds(header: WavHeader): number {
  const { audioFormat, channels, sampleRate, byteRate, blockAlign, bitsPerSample, dataSize } =
    header;
  if (!Object.hasOwn(WAV_FORMAT_CODECS, audioFormat)) return 0;
  if (!Number.isInteger(channels) || channels < 1 || channels > 8) return 0;
  if (!Number.isInteger(sampleRate) || sampleRate < 8000 || sampleRate > 192000) return 0;
  if (!Number.isInteger(bitsPerSample) || bitsPerSample < 8 || bitsPerSample > 64) return 0;
  const expectedBlockAlign = Math.ceil((channels * bitsPerSample) / 8);
  if (blockAlign !== expectedBlockAlign) return 0;
  if (byteRate !== sampleRate * blockAlign) return 0;
  const seconds = dataSize / byteRate;
  if (!Number.isFinite(seconds) || seconds <= 0 || seconds > MAX_AUDIO_SECONDS) return 0;
  return seconds;
}

/** 元数据解析结果必须与 WAV 头自洽；时长仍以旧公式为准，避免计费漂移。 */
function wavMetadataAgrees(
  format: {
    container?: string;
    codec?: string;
    sampleRate?: number;
    numberOfChannels?: number;
    bitsPerSample?: number;
    bitrate?: number;
    duration?: number;
  },
  header: WavHeader,
): boolean {
  if (format.container !== 'WAVE') return false;
  if (format.sampleRate !== header.sampleRate) return false;
  if (format.numberOfChannels !== header.channels) return false;
  const codecs = WAV_FORMAT_CODECS[header.audioFormat];
  if (!codecs || typeof format.codec !== 'string' || !codecs.includes(format.codec)) return false;
  const bits = format.bitsPerSample;
  if (typeof bits !== 'number' || !Number.isInteger(bits)) return false;
  if (header.audioFormat === 0xfffe) {
    if (bits < 8 || bits > header.bitsPerSample) return false;
  } else if (bits !== header.bitsPerSample) {
    return false;
  }
  if (typeof format.bitrate !== 'number' || !Number.isFinite(format.bitrate)) return false;
  if (format.bitrate !== header.byteRate * 8) return false;
  const duration = format.duration;
  const seconds = header.dataSize / header.byteRate;
  if (typeof duration !== 'number' || !Number.isFinite(duration) || duration <= 0) return false;
  if (duration > MAX_AUDIO_SECONDS) return false;
  return Math.abs(duration - seconds) <= Math.max(1e-6, seconds * 1e-6);
}

/** 解析 WAV 头得到精确时长；非法、头字段不自洽或超出可信范围返回 0。 */
export async function estimateWavSeconds(buffer: Buffer): Promise<number> {
  if (!Buffer.isBuffer(buffer)) return 0;
  const header = readWavHeader(buffer);
  if (!header) return 0;
  const seconds = wavHeaderSeconds(header);
  if (seconds <= 0) return 0;
  try {
    const metadata = await parseBuffer(buffer, undefined, METADATA_OPTIONS);
    if (!wavMetadataAgrees(metadata.format, header)) return 0;
    return seconds;
  } catch {
    // 解析失败/超限一律按未知格式回退 0，不记录缓冲区、元数据或文件名。
    return 0;
  }
}

const MPEG_SCAN_LIMIT_BYTES = 65536;
const MPEG1_BITRATES = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0];
const MPEG2_BITRATES = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0];
const MPEG1_RATES = [44100, 48000, 32000];
const MPEG2_RATES = [22050, 24000, 16000];
const MPEG25_RATES = [11025, 12000, 8000];

/** MPEG Layer III 首帧头的最小视图：只用于帧长、下一帧同步和 Xing 偏移校验。 */
interface MpegFrameHeader {
  version: 1 | 2 | 2.5;
  bitrate: number;
  sampleRate: number;
  channels: number;
  frameLength: number;
  sideInfoLength: number;
  hasCrc: boolean;
}

/** 解码一个 Layer III 帧头；仅用于有界同步搜索与防伪造校验，不做帧内容解析。 */
function readMpegLayer3Header(buffer: Buffer, offset: number): MpegFrameHeader | null {
  if (offset + 4 > buffer.length) return null;
  if (buffer[offset] !== 0xff || (buffer[offset + 1] & 0xe0) !== 0xe0) return null;
  const versionBits = (buffer[offset + 1] >> 3) & 0x03;
  const layerBits = (buffer[offset + 1] >> 1) & 0x03;
  if (versionBits === 1 || layerBits !== 1) return null;
  const bitrateIndex = (buffer[offset + 2] >> 4) & 0x0f;
  const sampleIndex = (buffer[offset + 2] >> 2) & 0x03;
  if (bitrateIndex === 0 || bitrateIndex === 15 || sampleIndex === 3) return null;
  const version = versionBits === 3 ? 1 : versionBits === 2 ? 2 : 2.5;
  const mpeg1 = version === 1;
  const bitrateKbps = (mpeg1 ? MPEG1_BITRATES : MPEG2_BITRATES)[bitrateIndex];
  const sampleRate = (mpeg1 ? MPEG1_RATES : version === 2 ? MPEG2_RATES : MPEG25_RATES)[
    sampleIndex
  ];
  if (!bitrateKbps || !sampleRate) return null;
  const padding = (buffer[offset + 2] >> 1) & 0x01;
  const frameLength = Math.floor(((mpeg1 ? 144 : 72) * bitrateKbps * 1000) / sampleRate) + padding;
  if (frameLength <= 4) return null;
  const mono = ((buffer[offset + 3] >> 6) & 0x03) === 3;
  const channels = mono ? 1 : 2;
  const sideInfoLength = mpeg1 ? (mono ? 17 : 32) : mono ? 9 : 17;
  return {
    version,
    bitrate: bitrateKbps * 1000,
    sampleRate,
    channels,
    frameLength,
    sideInfoLength,
    hasCrc: (buffer[offset + 1] & 0x01) === 0,
  };
}

interface MpegStart {
  offset: number;
  header: MpegFrameHeader;
}

/** 跳过 ID3v2 后在 64KiB 内找首帧，并要求下一帧同步且为同版本/码率/采样率 CBR。 */
function findMpegStart(buffer: Buffer): MpegStart | null {
  let start = 0;
  if (buffer.length >= 10 && buffer.toString('ascii', 0, 3) === 'ID3') {
    const size =
      ((buffer[6] & 0x7f) << 21) |
      ((buffer[7] & 0x7f) << 14) |
      ((buffer[8] & 0x7f) << 7) |
      (buffer[9] & 0x7f);
    start = 10 + size;
  }
  if (start > buffer.length - 4) return null;
  const searchEnd = Math.min(buffer.length - 4, start + MPEG_SCAN_LIMIT_BYTES);
  for (let offset = start; offset <= searchEnd; offset += 1) {
    if (buffer[offset] !== 0xff || (buffer[offset + 1] & 0xe0) !== 0xe0) continue;
    const header = readMpegLayer3Header(buffer, offset);
    if (!header) continue;
    const nextOffset = offset + header.frameLength;
    if (nextOffset + 4 > buffer.length) continue;
    const next = readMpegLayer3Header(buffer, nextOffset);
    if (!next) continue;
    if (
      next.version !== header.version ||
      next.bitrate !== header.bitrate ||
      next.sampleRate !== header.sampleRate
    ) {
      continue;
    }
    return { offset, header };
  }
  return null;
}

/** 旧实现读取的首帧 Xing 标记（VBR）；Info 是 CBR 标记，继续按 CBR 估算。 */
function hasXingTag(buffer: Buffer, start: MpegStart): boolean {
  const tagOffset = start.offset + 4 + (start.header.hasCrc ? 2 : 0) + start.header.sideInfoLength;
  if (tagOffset + 4 > buffer.length) return false;
  return buffer.toString('ascii', tagOffset, tagOffset + 4) === 'Xing';
}

function isVbrProfile(profile: unknown): boolean {
  if (profile === undefined || profile === null || profile === 'CBR') return false;
  return true;
}

/** 解析 MP3 首帧与容器信息；非 Layer III CBR、VBR/Xing、损坏或超限一律返回 0。 */
export async function estimateMp3Seconds(buffer: Buffer): Promise<number> {
  if (!Buffer.isBuffer(buffer) || buffer.length < 4) return 0;
  try {
    const start = findMpegStart(buffer);
    if (!start) return 0;
    if (hasXingTag(buffer, start)) return 0;
    const metadata = await parseBuffer(buffer.subarray(start.offset), undefined, METADATA_OPTIONS);
    const format = metadata.format;
    if (format.container !== 'MPEG') return 0;
    if (format.codec !== `MPEG ${start.header.version} Layer 3`) return 0;
    if (format.sampleRate !== start.header.sampleRate) return 0;
    if (format.numberOfChannels !== start.header.channels) return 0;
    const bitrate = format.bitrate;
    if (typeof bitrate !== 'number' || !Number.isFinite(bitrate) || bitrate <= 0) return 0;
    if (bitrate !== start.header.bitrate) return 0;
    if (isVbrProfile(format.codecProfile)) return 0;
    const duration = format.duration;
    if (typeof duration !== 'number' || !Number.isFinite(duration) || duration <= 0) return 0;
    if (duration > MAX_AUDIO_SECONDS) return 0;
    // 旧公式（按首帧码率与文件长度估算）；元数据已校验 CBR 与首帧码率一致。
    const seconds = ((buffer.length - start.offset) * 8) / bitrate;
    if (!Number.isFinite(seconds) || seconds <= 0 || seconds > MAX_AUDIO_SECONDS) return 0;
    return seconds;
  } catch {
    // 解析失败/超限一律按未知格式回退 0，不记录缓冲区、元数据或文件名。
    return 0;
  }
}

/** 上游 usage 秒数只接受 finite、正数、可信上限内的值。 */
export function trustedAudioSeconds(value: unknown) {
  const seconds = Number(value);
  return Number.isFinite(seconds) && seconds > 0 && seconds <= MAX_AUDIO_SECONDS ? seconds : 0;
}
