/*
 * WAV/MP3 时长估算直接单测：music-metadata 替换后的兼容契约、
 * 头自洽/伪造/截断/VBR/Xing/上限/扫描边界、trustedAudioSeconds 与采用规则。
 * 全部合成字节，不读文件、不联网、不写数据目录。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  estimateMp3Seconds,
  estimateWavSeconds,
  trustedAudioSeconds,
} from '../src/modules/ai-gateway/providers/audio-duration.js';
import { resolveTranscriptionSeconds } from '../src/modules/ai-gateway/handlers/transcription.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

interface WavSpec {
  format?: number;
  channels?: number;
  sampleRate?: number;
  bits?: number;
  blockAlign?: number;
  byteRate?: number;
  dataSize?: number;
  actualData?: number;
  fmtSize?: number;
  subFormat?: number;
  validBits?: number;
  riffSize?: number;
  riffId?: string;
  waveId?: string;
  fmtAfterData?: boolean;
  dataPad?: boolean;
}

function wavChunk(id: string, body: Buffer, declaredSize = body.length): Buffer {
  const header = Buffer.alloc(8);
  header.write(id, 0, 'ascii');
  header.writeUInt32LE(declaredSize, 4);
  const pad = body.length % 2 === 1 ? Buffer.alloc(1) : Buffer.alloc(0);
  return Buffer.concat([header, body, pad]);
}

function wavFmtChunk(spec: WavSpec): Buffer {
  const format = spec.format ?? 1;
  const channels = spec.channels ?? 1;
  const sampleRate = spec.sampleRate ?? 8000;
  const bits = spec.bits ?? 16;
  const blockAlign = spec.blockAlign ?? channels * Math.ceil(bits / 8);
  const byteRate = spec.byteRate ?? sampleRate * blockAlign;
  const fmtSize = spec.fmtSize ?? 16;
  const body = Buffer.alloc(Math.max(16, fmtSize));
  body.writeUInt16LE(format, 0);
  body.writeUInt16LE(channels, 2);
  body.writeUInt32LE(sampleRate, 4);
  body.writeUInt32LE(byteRate, 8);
  body.writeUInt16LE(blockAlign, 12);
  body.writeUInt16LE(bits, 14);
  if (fmtSize >= 40 && spec.subFormat !== undefined) {
    body.writeUInt16LE(22, 16);
    body.writeUInt16LE(spec.validBits ?? 0, 18);
    body.writeUInt16LE(spec.subFormat, 24);
    Buffer.from([0, 0, 0, 0, 0x10, 0, 0x80, 0, 0, 0xaa, 0, 0x38, 0x9b, 0x71]).copy(body, 26);
  }
  return wavChunk('fmt ', body.subarray(0, fmtSize), fmtSize);
}

function wavDataChunk(dataSize: number, actual: number, withPad = false): Buffer {
  const header = Buffer.alloc(8);
  header.write('data', 0, 'ascii');
  header.writeUInt32LE(dataSize, 4);
  const body = Buffer.alloc(actual);
  const pad = withPad && dataSize % 2 === 1 ? Buffer.alloc(1) : Buffer.alloc(0);
  return Buffer.concat([header, body, pad]);
}

function wrapWav(chunks: Buffer[], spec: WavSpec = {}): Buffer {
  const body = Buffer.concat(chunks);
  const header = Buffer.alloc(12);
  header.write(spec.riffId ?? 'RIFF', 0, 'ascii');
  header.writeUInt32LE(spec.riffSize ?? 4 + body.length, 4);
  header.write(spec.waveId ?? 'WAVE', 8, 'ascii');
  return Buffer.concat([header, body]);
}

function wavFrom(spec: WavSpec = {}): Buffer {
  const fmt = wavFmtChunk(spec);
  const dataSize = spec.dataSize ?? 16000;
  const data = wavDataChunk(dataSize, spec.actualData ?? dataSize, spec.dataPad);
  return wrapWav(spec.fmtAfterData ? [data, fmt] : [fmt, data], spec);
}

type MpegVersion = 1 | 2 | 2.5;

interface Mp3FrameSpec {
  version?: MpegVersion;
  layer?: number;
  bitrateIdx?: number;
  sampleIdx?: number;
  channelMode?: number;
  crc?: boolean;
}

const MPEG1_KBPS = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0];
const MPEG2_KBPS = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0];
const MPEG1_RATES = [44100, 48000, 32000];
const MPEG2_RATES = [22050, 24000, 16000];
const MPEG25_RATES = [11025, 12000, 8000];

function mp3Header(spec: Mp3FrameSpec = {}): Buffer {
  const version = spec.version ?? 1;
  const layer = spec.layer ?? 3;
  const versionBits = version === 1 ? 3 : version === 2 ? 2 : 0;
  const layerBits = layer === 3 ? 1 : layer === 2 ? 2 : 3;
  const header = Buffer.alloc(4);
  header[0] = 0xff;
  header[1] = 0xe0 | (versionBits << 3) | (layerBits << 1) | (spec.crc ? 0 : 1);
  header[2] = ((spec.bitrateIdx ?? 9) << 4) | ((spec.sampleIdx ?? 0) << 2);
  header[3] = (spec.channelMode ?? 0) << 6;
  return header;
}

function mp3FrameLength(spec: Mp3FrameSpec = {}): number {
  const version = spec.version ?? 1;
  const kbps = (version === 1 ? MPEG1_KBPS : MPEG2_KBPS)[spec.bitrateIdx ?? 9];
  const rates = version === 1 ? MPEG1_RATES : version === 2 ? MPEG2_RATES : MPEG25_RATES;
  const rate = rates[spec.sampleIdx ?? 0];
  if (!kbps || !rate) return 0;
  return Math.floor(((version === 1 ? 144 : 72) * kbps * 1000) / rate);
}

function mp3Frame(spec: Mp3FrameSpec = {}): Buffer {
  const length = mp3FrameLength(spec);
  if (length <= 0) throw new Error('invalid mp3 frame spec');
  const frame = Buffer.alloc(length);
  mp3Header(spec).copy(frame, 0);
  return frame;
}

function mp3Frames(count: number, spec: Mp3FrameSpec = {}): Buffer {
  return Buffer.concat(Array.from({ length: count }, () => mp3Frame(spec)));
}

function sideInfoLength(spec: Mp3FrameSpec = {}): number {
  const version = spec.version ?? 1;
  const mono = (spec.channelMode ?? 0) === 3;
  return version === 1 ? (mono ? 17 : 32) : mono ? 9 : 17;
}

interface Mp3TagFields {
  frames?: number;
  bytes?: number;
  vbrScale?: number;
}

function withMp3Tag(
  buffer: Buffer,
  tag: 'Xing' | 'Info',
  spec: Mp3FrameSpec = {},
  flags = 0,
  fields: Mp3TagFields = {},
): Buffer {
  const out = Buffer.from(buffer);
  let offset = 4 + (spec.crc ? 2 : 0) + sideInfoLength(spec);
  out.write(tag, offset, 'ascii');
  offset += 4;
  out.writeUInt32BE(flags, offset);
  offset += 4;
  if (flags & 1) {
    out.writeUInt32BE(fields.frames ?? 10, offset);
    offset += 4;
  }
  if (flags & 2) {
    out.writeUInt32BE(fields.bytes ?? buffer.length, offset);
    offset += 4;
  }
  if (flags & 4) offset += 100;
  if (flags & 8) {
    out.writeUInt32BE(fields.vbrScale ?? 0, offset);
  }
  return out;
}

function syncSafe(value: number): Buffer {
  return Buffer.from([
    (value >> 21) & 0x7f,
    (value >> 14) & 0x7f,
    (value >> 7) & 0x7f,
    value & 0x7f,
  ]);
}

function id3v2(bodyLength: number, declaredSize = bodyLength): Buffer {
  const header = Buffer.concat([
    Buffer.from('ID3'),
    Buffer.from([3, 0, 0]),
    syncSafe(declaredSize),
  ]);
  return Buffer.concat([header, Buffer.alloc(bodyLength)]);
}

function junk(length: number): Buffer {
  return Buffer.alloc(length, 0x55);
}

function expectClose(actual: number, expected: number) {
  assert.ok(Math.abs(actual - expected) <= 1e-12, `${actual} != ${expected}`);
}

test('WAV 合法格式：PCM/float/A-law/µ-law/extensible 返回旧公式精确秒数', async () => {
  const cases: Array<[string, WavSpec, number]> = [
    ['pcm16', { dataSize: 16000 }, 16000 / 16000],
    ['pcm-min', { dataSize: 2 }, 2 / 16000],
    [
      'float32',
      { format: 3, bits: 32, channels: 2, sampleRate: 44100, dataSize: 8000 },
      8000 / (44100 * 8),
    ],
    ['alaw', { format: 6, bits: 8, blockAlign: 1, byteRate: 8000, dataSize: 8000 }, 1],
    ['mulaw', { format: 7, bits: 8, channels: 2, byteRate: 16000, dataSize: 8000 }, 0.5],
    ['ext16', { format: 0xfffe, dataSize: 1600 }, 0.1],
    [
      'ext40-pcm',
      { format: 0xfffe, fmtSize: 40, subFormat: 1, validBits: 16, dataSize: 1600 },
      0.1,
    ],
    [
      'ext40-pcm-valid12',
      { format: 0xfffe, fmtSize: 40, subFormat: 1, validBits: 12, dataSize: 1600 },
      0.1,
    ],
    [
      'ext40-float',
      {
        format: 0xfffe,
        fmtSize: 40,
        subFormat: 3,
        validBits: 32,
        bits: 32,
        blockAlign: 4,
        byteRate: 32000,
        dataSize: 1600,
      },
      1600 / 32000,
    ],
  ];
  for (const [label, spec, expected] of cases) {
    expectClose(await estimateWavSeconds(wavFrom(spec)), expected);
    assert.ok(expected > 0, label);
  }
});

test('WAV data 声明与实际不一致：声明大于实际按实际计，声明小于实际拒绝', async () => {
  expectClose(await estimateWavSeconds(wavFrom({ dataSize: 16000, actualData: 8000 })), 0.5);
  expectClose(
    await estimateWavSeconds(wavFrom({ dataSize: 16000, actualData: 8000, riffSize: 36 + 16000 })),
    0.5,
  );
  assert.equal(await estimateWavSeconds(wavFrom({ dataSize: 8000, actualData: 16000 })), 0);
  assert.equal(await estimateWavSeconds(wavFrom({ dataSize: 0, actualData: 0 })), 0);
  assert.equal(await estimateWavSeconds(wavFrom({ dataSize: 16000, actualData: 0 })), 0);
});

test('WAV 伪造/非法头字段逐一拒绝', async () => {
  const bad: WavSpec[] = [
    { format: 2 },
    { format: 0x0010 },
    { channels: 0 },
    { channels: 9 },
    { sampleRate: 7999, byteRate: 7999 * 2 },
    { sampleRate: 192001, byteRate: 192001 * 2 },
    { bits: 7 },
    { bits: 65 },
    { blockAlign: 1 },
    { byteRate: 1 },
    { riffId: 'RIFX' },
    { riffId: 'RF64' },
    { riffId: 'BW64' },
    { waveId: 'AVI ' },
  ];
  for (const spec of bad) {
    assert.equal(await estimateWavSeconds(wavFrom(spec)), 0, JSON.stringify(spec));
  }
  assert.equal(await estimateWavSeconds(Buffer.alloc(0)), 0);
  assert.equal(await estimateWavSeconds(Buffer.alloc(43)), 0);
  assert.equal(await estimateWavSeconds(Buffer.from('RIFF-fake-wav-bytes')), 0);
  assert.equal(await estimateWavSeconds(Buffer.alloc(2048, 0x41)), 0);
  assert.equal(await estimateWavSeconds('not-a-buffer' as unknown as Buffer), 0);
});

test('WAV fmt/data 顺序与奇数填充按旧扫描语义处理', async () => {
  expectClose(await estimateWavSeconds(wavFrom({})), 1);
  const oddChunk = wavChunk('JUNK', Buffer.from([1, 2, 3]));
  const before = wrapWav([oddChunk, wavFmtChunk({}), wavDataChunk(16000, 16000)]);
  const between = wrapWav([wavFmtChunk({}), oddChunk, wavDataChunk(16000, 16000)]);
  expectClose(await estimateWavSeconds(before), 1);
  expectClose(await estimateWavSeconds(between), 1);
  assert.equal(await estimateWavSeconds(wavFrom({ fmtAfterData: true, dataSize: 8000 })), 0);
  const oddData = { format: 6, bits: 8, blockAlign: 1, byteRate: 8000, dataSize: 8001 };
  expectClose(await estimateWavSeconds(wavFrom(oddData)), 8001 / 8000);
  assert.equal(await estimateWavSeconds(wavFrom({ ...oddData, dataPad: true })), 0);
  expectClose(await estimateWavSeconds(wavFrom({ fmtSize: 17 })), 1);
});

test('WAV 超过 6 小时、元数据超限与损坏标签均返回 0', async () => {
  const dataSize = 21600 * 8000 + 1;
  const overLimit = Buffer.alloc(44 + dataSize);
  overLimit.write('RIFF', 0);
  overLimit.writeUInt32LE(36 + dataSize, 4);
  overLimit.write('WAVE', 8);
  overLimit.write('fmt ', 12);
  overLimit.writeUInt32LE(16, 16);
  overLimit.writeUInt16LE(6, 20);
  overLimit.writeUInt16LE(1, 22);
  overLimit.writeUInt32LE(8000, 24);
  overLimit.writeUInt32LE(8000, 28);
  overLimit.writeUInt16LE(1, 32);
  overLimit.writeUInt16LE(8, 34);
  overLimit.write('data', 36);
  overLimit.writeUInt32LE(dataSize, 40);
  assert.equal(await estimateWavSeconds(overLimit), 0);

  const id3Payload = Buffer.concat([
    Buffer.from('ID3'),
    Buffer.from([3, 0, 0, 0, 0, 0, 0]),
    Buffer.alloc(4 * 1024 * 1024 + 100),
  ]);
  const id3Chunk = Buffer.alloc(8);
  id3Chunk.write('id3 ', 0, 'ascii');
  id3Chunk.writeUInt32LE(id3Payload.length, 4);
  const hugeTag = wrapWav([
    wavFmtChunk({}),
    Buffer.concat([id3Chunk, id3Payload]),
    wavDataChunk(16000, 16000),
  ]);
  assert.equal(await estimateWavSeconds(hugeTag), 0);
});

test('trustedAudioSeconds 只接受 finite 正数且不超过 6 小时', () => {
  const matrix: Array<[unknown, number]> = [
    [undefined, 0],
    [null, 0],
    ['abc', 0],
    ['12.5', 12.5],
    [0, 0],
    [-1, 0],
    [1, 1],
    [21600, 21600],
    [21600.1, 0],
    [Infinity, 0],
    [NaN, 0],
  ];
  for (const [value, expected] of matrix) {
    assert.equal(trustedAudioSeconds(value), expected, String(value));
  }
});

function resolveCase(
  payload: { usage?: { seconds?: unknown; duration?: unknown } | null } | null,
  seconds: number,
  exact: boolean,
) {
  return resolveTranscriptionSeconds(payload, { seconds, exact });
}

test('resolveTranscriptionSeconds 保持上游秒数采用与估算标记规则', () => {
  assert.deepEqual(resolveCase(null, 0, false), { audioSeconds: 0, estimated: true });
  assert.deepEqual(resolveCase({ usage: { seconds: 5 } }, 0, false), {
    audioSeconds: 5,
    estimated: false,
  });
  assert.deepEqual(resolveCase({ usage: { duration: 4 } }, 0, false), {
    audioSeconds: 4,
    estimated: false,
  });
  assert.deepEqual(resolveCase({ usage: { seconds: 15 } }, 10, true), {
    audioSeconds: 15,
    estimated: false,
  });
  assert.deepEqual(resolveCase({ usage: { seconds: 15.01 } }, 10, true), {
    audioSeconds: 10,
    estimated: false,
  });
  assert.deepEqual(resolveCase({ usage: { seconds: 16 } }, 10, false), {
    audioSeconds: 10,
    estimated: true,
  });
  assert.deepEqual(resolveCase({ usage: { seconds: 0 } }, 0, false), {
    audioSeconds: 0,
    estimated: true,
  });
  assert.deepEqual(resolveCase({ usage: { seconds: 1e9 } }, 10, true), {
    audioSeconds: 10,
    estimated: false,
  });
  assert.deepEqual(resolveCase({ usage: { seconds: 100 } }, 0, false), {
    audioSeconds: 100,
    estimated: false,
  });
  assert.deepEqual(resolveCase(null, 2.5, false), { audioSeconds: 2.5, estimated: true });
});

test('MP3 合法 CBR MPEG1/2/2.5 Layer III 返回旧公式估算', async () => {
  const cases: Array<[Mp3FrameSpec, number, number]> = [
    [{}, 10, 128000],
    [{ channelMode: 3 }, 10, 128000],
    [{ version: 2, bitrateIdx: 8 }, 10, 64000],
    [{ version: 2.5, bitrateIdx: 8 }, 10, 64000],
    [{ version: 1, bitrateIdx: 11 }, 6, 192000],
  ];
  for (const [spec, count, bitrate] of cases) {
    const buffer = mp3Frames(count, spec);
    const actual = await estimateMp3Seconds(buffer);
    expectClose(actual, (buffer.length * 8) / bitrate);
    assert.ok(actual > 0, JSON.stringify(spec));
  }
  const first = mp3Frames(10);
  const second = mp3Frames(10);
  expectClose(await estimateMp3Seconds(first), (4170 * 8) / 128000);
  expectClose(await estimateMp3Seconds(second), (4170 * 8) / 128000);
});

test('MP3 ID3v2 跳过与 64KiB 扫描上限保持', async () => {
  const base = mp3Frames(10);
  const expected = (base.length * 8) / 128000;
  expectClose(await estimateMp3Seconds(Buffer.concat([id3v2(16), base])), expected);
  expectClose(await estimateMp3Seconds(Buffer.concat([id3v2(70000), base])), expected);
  expectClose(await estimateMp3Seconds(Buffer.concat([junk(100), base])), expected);
  expectClose(await estimateMp3Seconds(Buffer.concat([junk(65536), base])), expected);
  expectClose(await estimateMp3Seconds(Buffer.concat([id3v2(16), junk(200), base])), expected);
  assert.equal(await estimateMp3Seconds(Buffer.concat([junk(65537), base])), 0);
  assert.equal(await estimateMp3Seconds(Buffer.concat([id3v2(0, 10_000_000), base])), 0);
});

test('MP3 Xing/VBR 拒绝，Info 仍按 CBR 估算', async () => {
  const base = mp3Frames(10);
  const expected = (base.length * 8) / 128000;
  assert.equal(await estimateMp3Seconds(withMp3Tag(base, 'Xing', {}, 1)), 0);
  assert.equal(await estimateMp3Seconds(withMp3Tag(base, 'Xing', {}, 9, { vbrScale: 0 })), 0);
  const crcBase = mp3Frames(10, { crc: true });
  assert.equal(await estimateMp3Seconds(withMp3Tag(crcBase, 'Xing', { crc: true }, 1)), 0);
  expectClose(await estimateMp3Seconds(withMp3Tag(base, 'Info', {}, 0)), expected);
  expectClose(
    await estimateMp3Seconds(withMp3Tag(base, 'Info', {}, 3, { frames: 10, bytes: base.length })),
    expected,
  );
  const vbr = Buffer.concat([
    mp3Frame({ bitrateIdx: 9 }),
    mp3Frame({ bitrateIdx: 11 }),
    mp3Frame({ bitrateIdx: 9 }),
  ]);
  assert.equal(await estimateMp3Seconds(vbr), 0);
  const lateVbr = Buffer.concat([
    mp3Frame({ bitrateIdx: 9 }),
    mp3Frame({ bitrateIdx: 9 }),
    mp3Frame({ bitrateIdx: 11 }),
    mp3Frame({ bitrateIdx: 9 }),
    mp3Frame({ bitrateIdx: 9 }),
  ]);
  assert.equal(await estimateMp3Seconds(lateVbr), 0);
});

test('MP3 非法/伪造/截断/随机/非 Layer III/保留版本返回 0', async () => {
  const valid = mp3Frames(10);
  const frameLen = mp3FrameLength({});
  assert.equal(await estimateMp3Seconds(Buffer.alloc(0)), 0);
  assert.equal(await estimateMp3Seconds(Buffer.alloc(3)), 0);
  assert.equal(await estimateMp3Seconds(Buffer.alloc(5000, 0x41)), 0);
  assert.equal(await estimateMp3Seconds(Buffer.from('fLaC\u0000\u0000\u0000"')), 0);
  assert.equal(await estimateMp3Seconds(valid.subarray(0, frameLen)), 0);
  assert.equal(await estimateMp3Seconds(valid.subarray(0, frameLen + 2)), 0);
  const nonLayer3 = Buffer.concat(Array.from({ length: 5 }, () => mp3Frame({ layer: 2 })));
  assert.equal(await estimateMp3Seconds(nonLayer3), 0);
  const reserved = mp3Frames(5);
  for (let offset = 0; offset + frameLen <= reserved.length; offset += frameLen) {
    reserved[offset + 1] = (reserved[offset + 1] & ~0x18) | 0x08;
  }
  assert.equal(await estimateMp3Seconds(reserved), 0);
  assert.equal(
    await estimateMp3Seconds(Buffer.concat([mp3Header({ bitrateIdx: 0 }), Buffer.alloc(1000)])),
    0,
  );
  assert.equal(
    await estimateMp3Seconds(Buffer.concat([mp3Header({ bitrateIdx: 15 }), Buffer.alloc(1000)])),
    0,
  );
  assert.equal(
    await estimateMp3Seconds(Buffer.concat([mp3Header({ sampleIdx: 3 }), Buffer.alloc(1000)])),
    0,
  );
  const fakeSync = Buffer.alloc(5000, 0x41);
  mp3Header({}).copy(fakeSync, 0);
  assert.equal(await estimateMp3Seconds(fakeSync), 0);
  assert.equal(await estimateMp3Seconds('not-a-buffer' as unknown as Buffer), 0);
});

test('MP3 超过 6 小时或伪造超长 Info 时长返回 0', async () => {
  const base = mp3Frames(10);
  const hugeInfo = withMp3Tag(base, 'Info', {}, 3, { frames: 10_000_000, bytes: base.length });
  assert.equal(await estimateMp3Seconds(hugeInfo), 0);
  const spec: Mp3FrameSpec = { version: 2.5, bitrateIdx: 1, sampleIdx: 2, channelMode: 3 };
  const frameLen = mp3FrameLength(spec);
  const bytesNeeded = Math.ceil((21601 * 1000) / frameLen) * frameLen;
  const long = Buffer.alloc(bytesNeeded);
  const header = mp3Header(spec);
  for (let offset = 0; offset + frameLen <= long.length; offset += frameLen) {
    header.copy(long, offset);
  }
  assert.equal(await estimateMp3Seconds(long), 0);
});

test('audio-duration 源码无日志/动态执行/弱随机，畸形输入不抛错', async () => {
  const source = fs.readFileSync(
    path.join(root, 'src/modules/ai-gateway/providers/audio-duration.ts'),
    'utf8',
  );
  for (const pattern of [
    /console\./,
    /logger/,
    /process\.env/,
    /\beval\s*\(/,
    /new Function/,
    /Math\.random/,
    /\bvm\b/,
  ]) {
    assert.doesNotMatch(source, pattern);
  }
  for (const bad of [
    Buffer.alloc(0),
    Buffer.from('RIFF'),
    Buffer.alloc(64, 0xff),
    Buffer.concat([Buffer.from('ID3'), Buffer.alloc(40, 0xff)]),
  ]) {
    assert.equal(await estimateWavSeconds(bad), 0);
    assert.equal(await estimateMp3Seconds(bad), 0);
  }
});
