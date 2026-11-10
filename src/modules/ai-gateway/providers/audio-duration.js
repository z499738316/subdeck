import { MAX_AUDIO_SECONDS } from '../constants.js';
import { extractMultipartFileBuffer } from './multipart.js';

/** 读取 WAV 头得到精确时长；非法、头字段不自洽或超出可信范围返回 0。 */
export function estimateWavSeconds(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 44) return 0;
  if (buffer.toString('ascii', 0, 4) !== 'RIFF') return 0;
  if (buffer.toString('ascii', 8, 12) !== 'WAVE') return 0;
  let offset = 12;
  let fmt = null;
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
      if (size < actual) return 0;
      dataSize = actual;
    }
    offset = body + size + (size % 2);
    if (size <= 0) break;
  }
  if (!fmt || !dataSize) return 0;
  /*
   * 只信任自洽的 PCM/A-law/µ-law/IEEE float 头：
   * byteRate 必须等于 sampleRate × blockAlign，blockAlign 必须等于
   * channels × bitsPerSample / 8。否则客户端可以伪造 byteRate=1
   * 把 25MB 音频算成数千万秒，直接放大费用并锁死预算。
   */
  const { audioFormat, channels, sampleRate, byteRate, blockAlign, bitsPerSample } = fmt;
  const pcmLike = [1, 3, 6, 7, 0xfffe].includes(audioFormat);
  if (!pcmLike) return 0;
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

/*
 * MP3 CBR 时长估算：只解析首帧头与帧边界；VBR/Xing、损坏或非 Layer III
 * 一律返回 0，由调用方标记估算/未知，绝不按猜测值计费。
 */
export function estimateMp3Seconds(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 4) return 0;
  let offset = 0;
  if (buffer.length >= 10 && buffer.toString('ascii', 0, 3) === 'ID3') {
    const size =
      ((buffer[6] & 0x7f) << 21) |
      ((buffer[7] & 0x7f) << 14) |
      ((buffer[8] & 0x7f) << 7) |
      (buffer[9] & 0x7f);
    offset = 10 + size;
  }
  // 允许少量 ID3v1/APE 前置字节；最多扫描 64KB 找帧同步。
  const searchEnd = Math.min(buffer.length - 4, offset + 65536);
  for (; offset <= searchEnd; offset += 1) {
    if (buffer[offset] !== 0xff || (buffer[offset + 1] & 0xe0) !== 0xe0) continue;
    const versionBits = (buffer[offset + 1] >> 3) & 0x03;
    const layerBits = (buffer[offset + 1] >> 1) & 0x03;
    if (versionBits === 1 || layerBits !== 1) continue; // 保留版本 / 非 Layer III
    const bitrateIndex = (buffer[offset + 2] >> 4) & 0x0f;
    const sampleIndex = (buffer[offset + 2] >> 2) & 0x03;
    if (bitrateIndex === 0 || bitrateIndex === 15 || sampleIndex === 3) continue;
    const padding = (buffer[offset + 2] >> 1) & 0x01;
    const mpeg1 = versionBits === 3;
    const bitrateTable = mpeg1
      ? [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0]
      : [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0];
    const sampleTable = mpeg1
      ? [44100, 48000, 32000]
      : versionBits === 2
        ? [22050, 24000, 16000]
        : [11025, 12000, 8000];
    const bitrate = bitrateTable[bitrateIndex] * 1000;
    const sampleRate = sampleTable[sampleIndex];
    const frameLength = Math.floor(((mpeg1 ? 144 : 72) * bitrate) / sampleRate) + padding;
    if (frameLength <= 4 || offset + frameLength + 4 > buffer.length) continue;
    if (
      buffer[offset + frameLength] !== 0xff ||
      (buffer[offset + frameLength + 1] & 0xe0) !== 0xe0
    ) {
      continue;
    }
    // Xing 头表示 VBR；Info 是 CBR 标记，可以继续按 CBR 计算。
    const mono = (buffer[offset + 3] & 0xc0) === 0xc0;
    const sideInfo = mpeg1 ? (mono ? 17 : 32) : mono ? 9 : 17;
    const tagOffset = offset + 4 + sideInfo;
    if (
      tagOffset + 4 <= buffer.length &&
      buffer.toString('ascii', tagOffset, tagOffset + 4) === 'Xing'
    ) {
      return 0;
    }
    const seconds = ((buffer.length - offset) * 8) / bitrate;
    if (!Number.isFinite(seconds) || seconds <= 0 || seconds > MAX_AUDIO_SECONDS) return 0;
    return seconds;
  }
  return 0;
}

/** 上游 usage 秒数只接受 finite、正数、可信上限内的值。 */
export function trustedAudioSeconds(value) {
  const seconds = Number(value);
  return Number.isFinite(seconds) && seconds > 0 && seconds <= MAX_AUDIO_SECONDS ? seconds : 0;
}

/** 只读取上传文件自己的媒体头估算时长；WAV 精确，MP3 为 CBR 估算。 */
export function estimateUploadedAudio(rawBody, boundary) {
  const audioFile = extractMultipartFileBuffer(rawBody, boundary);
  const wavSeconds = estimateWavSeconds(audioFile);
  if (wavSeconds > 0) return { seconds: wavSeconds, exact: true };
  const mp3Seconds = estimateMp3Seconds(audioFile);
  if (mp3Seconds > 0) return { seconds: mp3Seconds, exact: false };
  return { seconds: 0, exact: false };
}
