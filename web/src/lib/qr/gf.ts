/*
 * GF(256)（本原多项式 0x11D）与 Reed–Solomon 纠错码。
 * 仅用于 QR 纠错级 M 的 10–28 字节纠错码字计算，纯函数、零依赖。
 */

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);

for (let x = 1, i = 0; i < 255; i += 1) {
  GF_EXP[i] = x;
  GF_LOG[x] = i;
  x = (x << 1) ^ (x & 0x80 ? 0x11d : 0);
}
for (let i = 255; i < 512; i += 1) GF_EXP[i] = GF_EXP[i - 255];

/** GF(256) 乘法（0 吸收元）。 */
export function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

/** 生成多项式 g(x)=∏(x+α^i)，系数按最高次到常数项排列，首项为 1。 */
export function rsGenerator(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i += 1) {
    const next = new Uint8Array(poly.length + 1);
    for (let j = 0; j < poly.length; j += 1) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], GF_EXP[i]);
    }
    poly = next;
  }
  return poly;
}

/** 数据码字的多项式余数（长度 = degree 的纠错码字）。 */
export function rsRemainder(data: Uint8Array, generator: Uint8Array): Uint8Array {
  const degree = generator.length - 1;
  const work = new Uint8Array(data.length + degree);
  work.set(data, 0);
  for (let i = 0; i < data.length; i += 1) {
    const factor = work[i];
    if (factor === 0) continue;
    for (let j = 0; j < generator.length; j += 1) {
      work[i + j] ^= gfMul(generator[j], factor);
    }
  }
  return work.slice(data.length);
}
