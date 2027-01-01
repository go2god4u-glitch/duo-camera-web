// MediaPipe BlazeFace(short range) 얼굴 검출기를 순수 자바스크립트로 돌린다. DOM 에 의존하지 않는다.
// 가중치는 models/blazeface.bin (Apache License 2.0, Google MediaPipe). 만드는 법은 models/make_model.py

export const SIZE = 128; // 입력은 SIZE x SIZE RGB, 값은 -1~1

// 블록마다 [입력 채널, 출력 채널, 보폭]. 깊이별 3x3 과 1x1 합성곱 뒤에 지름길을 더한다
const BLOCKS = [
  [24, 24, 1], [24, 28, 1], [28, 32, 2], [32, 36, 1], [36, 42, 1], [42, 48, 2], [48, 56, 1], [56, 64, 1],
  [64, 72, 1], [72, 80, 1], [80, 88, 1], [88, 96, 2], [96, 96, 1], [96, 96, 1], [96, 96, 1], [96, 96, 1],
];
const MID = 10; // 이 블록의 16x16 출력과 마지막 8x8 출력에서 얼굴을 읽는다
const STEM = 24;
const HEADS = [[88, 2], [96, 6], [88, 32], [96, 96]]; // 점수 16x16, 점수 8x8, 상자 16x16, 상자 8x8
const BOX = 16; // 상자 하나의 값 개수: 중심 x, y, 너비, 높이, 그리고 쓰지 않는 특징점

function fromHalf(h) {
  const sign = h & 0x8000 ? -1 : 1;
  const e = (h >> 10) & 31;
  const m = h & 1023;
  return sign * (e ? 2 ** (e - 15) * (1 + m / 1024) : 2 ** -14 * (m / 1024));
}

export function parseModel(buffer) {
  const raw = new DataView(buffer);
  let at = 0;
  const take = (n) => {
    if ((at + n) * 2 > raw.byteLength) throw new Error('얼굴 모델 크기가 맞지 않습니다');
    const out = Float32Array.from({ length: n }, (_, i) => fromHalf(raw.getUint16((at + i) * 2, true)));
    at += n;
    return out;
  };
  const conv = (kernel, bias) => ({ kernel: take(kernel), bias: take(bias) });
  const model = {
    stem: conv(STEM * 5 * 5 * 3, STEM),
    blocks: BLOCKS.map(([from, to, stride]) => ({
      from, to, stride, deep: conv(9 * from, from), point: conv(from * to, to),
    })),
    heads: HEADS.map(([from, to]) => ({ from, to, ...conv(from * to, to) })),
  };
  if (at * 2 !== raw.byteLength) throw new Error('얼굴 모델 크기가 맞지 않습니다');
  return model;
}

// 첫 층: 5x5, 보폭 2, 여백은 앞 1 뒤 2, 뒤에 ReLU. 5x5 조각을 모아 1x1 합성곱처럼 계산한다
function stemConv(input, { kernel, bias }) {
  const n = SIZE / 2;
  const out = new Float32Array(n * n * STEM);
  const patch = new Float32Array(75);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      for (let ky = 0, j = 0; ky < 5; ky++) {
        const sy = y * 2 - 1 + ky;
        for (let kx = 0; kx < 5; kx++, j += 3) {
          const sx = x * 2 - 1 + kx;
          const inside = sy >= 0 && sy < SIZE && sx >= 0 && sx < SIZE;
          const i = (sy * SIZE + sx) * 3;
          patch[j] = inside ? input[i] : 0;
          patch[j + 1] = inside ? input[i + 1] : 0;
          patch[j + 2] = inside ? input[i + 2] : 0;
        }
      }
      const o = (y * n + x) * STEM;
      for (let c = 0; c < STEM; c += 2) {
        const k = c * 75;
        const l = k + 75;
        let a = bias[c];
        let b = bias[c + 1];
        for (let j = 0; j < 75; j++) {
          const v = patch[j];
          a += v * kernel[k + j];
          b += v * kernel[l + j];
        }
        out[o + c] = a > 0 ? a : 0;
        out[o + c + 1] = b > 0 ? b : 0;
      }
    }
  }
  return out;
}

// 깊이별 3x3. 여백은 보폭 1 이면 사방 1, 보폭 2 면 뒤쪽만 1
function deepConv(input, size, ch, stride, { kernel, bias }) {
  const n = size / stride;
  const pad = stride === 1 ? 1 : 0;
  const out = new Float32Array(n * n * ch);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const o = (y * n + x) * ch;
      for (let c = 0; c < ch; c++) out[o + c] = bias[c];
      for (let ky = 0; ky < 3; ky++) {
        const sy = y * stride + ky - pad;
        if (sy < 0 || sy >= size) continue;
        for (let kx = 0; kx < 3; kx++) {
          const sx = x * stride + kx - pad;
          if (sx < 0 || sx >= size) continue;
          const i = (sy * size + sx) * ch;
          const k = (ky * 3 + kx) * ch;
          for (let c = 0; c < ch; c++) out[o + c] += input[i + c] * kernel[k + c];
        }
      }
    }
  }
  return out;
}

// 1x1 합성곱. 계산의 대부분이 여기라서 출력 채널을 두 개씩 묶는다(채널 수는 모두 짝수)
function pointConv(input, count, from, to, { kernel, bias }) {
  const out = new Float32Array(count * to);
  for (let p = 0, i = 0, o = 0; p < count; p++, i += from, o += to) {
    for (let c = 0; c < to; c += 2) {
      const k = c * from;
      const l = k + from;
      let a = bias[c];
      let b = bias[c + 1];
      for (let j = 0; j < from; j += 2) {
        const v = input[i + j];
        const w = input[i + j + 1];
        a += v * kernel[k + j] + w * kernel[k + j + 1];
        b += v * kernel[l + j] + w * kernel[l + j + 1];
      }
      out[o + c] = a;
      out[o + c + 1] = b;
    }
  }
  return out;
}

// 지름길(side)을 더하고 ReLU. 늘어난 채널에는 더할 것이 없다
function addSide(out, side, from, to) {
  for (let i = 0, o = 0; o < out.length; i += from, o += to) {
    for (let c = 0; c < from; c++) {
      const v = out[o + c] + side[i + c];
      out[o + c] = v > 0 ? v : 0;
    }
    for (let c = from; c < to; c++) if (out[o + c] < 0) out[o + c] = 0;
  }
}

function maxPool(input, size, ch) {
  const n = size / 2;
  const out = new Float32Array(n * n * ch);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const i = (y * 2 * size + x * 2) * ch;
      const down = i + size * ch;
      const o = (y * n + x) * ch;
      for (let c = 0; c < ch; c++) {
        out[o + c] = Math.max(input[i + c], input[i + ch + c], input[down + c], input[down + ch + c]);
      }
    }
  }
  return out;
}

const overlap = (a, b) => {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
};
// 두 상자가 겹친 정도(0~1)
export const iou = (a, b) => {
  const both = overlap(a, b);
  return both / (a.w * a.h + b.w * b.h - both);
};

// 겹치는 것 중 점수가 가장 높은 것만 남긴다. 한쪽이 다른 쪽에 거의 들어가도 같은 얼굴로 본다
export function keepBest(faces) {
  const kept = [];
  for (const f of [...faces].sort((a, b) => b.score - a.score)) {
    if (!kept.some((k) => iou(f, k) > 0.3 || overlap(f, k) > 0.6 * Math.min(f.w * f.h, k.w * k.h))) kept.push(f);
  }
  return kept;
}

// input: Float32Array(SIZE * SIZE * 3). 돌려주는 상자 { x, y, w, h, score } 는 입력에 대한 0~1 좌표다
export function detect(model, input, minScore) {
  let size = SIZE / 2;
  let t = stemConv(input, model.stem);
  let mid = null;
  model.blocks.forEach(({ from, to, stride, deep, point }, n) => {
    const side = stride === 2 ? maxPool(t, size, from) : t;
    const d = deepConv(t, size, from, stride, deep);
    size /= stride;
    t = pointConv(d, size * size, from, to, point);
    addSide(t, side, from, to);
    if (n === MID) mid = t;
  });

  const found = [];
  const limit = Math.log(minScore / (1 - minScore));
  [[mid, 16], [t, 8]].forEach(([features, n], i) => {
    const score = model.heads[i];
    const box = model.heads[i + 2];
    const s = pointConv(features, n * n, score.from, score.to, score);
    if (!s.some((v) => v > limit)) return;
    const b = pointConv(features, n * n, box.from, box.to, box);
    s.forEach((v, a) => {
      if (v <= limit) return;
      const cell = Math.floor(a / score.to);
      const cx = ((cell % n) + 0.5) / n + b[a * BOX] / SIZE;
      const cy = (Math.floor(cell / n) + 0.5) / n + b[a * BOX + 1] / SIZE;
      const w = b[a * BOX + 2] / SIZE;
      const h = b[a * BOX + 3] / SIZE;
      if (w > 0 && h > 0) found.push({ x: cx - w / 2, y: cy - h / 2, w, h, score: 1 / (1 + Math.exp(-v)) });
    });
  });
  return keepBest(found);
}
