// DOM 에 의존하지 않는 순수 계산 함수 모음

export const RATIOS = { '4:3': 4 / 3, '16:9': 16 / 9, '1:1': 1 };

// iOS Safari 의 캔버스 면적 한도 (4096 x 4096)
export const MAX_CANVAS_AREA = 16777216;

export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// CSS 의 object-fit: cover + scale(zoom) 과 똑같은 가운데 크롭을 원본 좌표로 돌려준다
export function coverCrop(srcW, srcH, aspect, zoom = 1) {
  let w = srcW;
  let h = srcW / aspect;
  if (h > srcH) {
    h = srcH;
    w = srcH * aspect;
  }
  w /= zoom;
  h /= zoom;
  return { x: (srcW - w) / 2, y: (srcH - h) / 2, w, h };
}

// 크롭 결과를 담을 정수 크기. 확대는 하지 않고 면적과 긴 변 한도만 지킨다
export function outputSize(crop, { maxArea = MAX_CANVAS_AREA, maxSide = Infinity, even = false } = {}) {
  const k = Math.min(1, Math.sqrt(maxArea / (crop.w * crop.h)), maxSide / Math.max(crop.w, crop.h));
  const fit = (v) => (even ? Math.max(2, 2 * Math.floor((v * k + 0.01) / 2)) : Math.max(1, Math.floor(v * k + 0.01)));
  return { w: fit(crop.w), h: fit(crop.h) };
}

// aspect 비율로 (maxW, maxH) 안에 들어가는 가장 큰 상자
export function fitBox(aspect, maxW, maxH) {
  const w = Math.max(0, Math.min(maxW, maxH * aspect));
  return { w, h: w / aspect };
}

// 미리보기 상자 안의 위치(0~1)를 원본 프레임 좌표(0~1)로 바꾼다
export function boxToSource(u, v, srcW, srcH, aspect, zoom, mirrored) {
  const c = coverCrop(srcW, srcH, aspect, zoom);
  return {
    x: clamp((c.x + (mirrored ? 1 - u : u) * c.w) / srcW, 0, 1),
    y: clamp((c.y + v * c.h) / srcH, 0, 1),
  };
}

// 두 표본의 정규화 상관(-1~1). 밝기나 노출이 달라도 같은 장면이면 1에 가깝다. 밋밋한 장면은 0
export function correlation(a, b) {
  const mean = (v) => v.reduce((s, x) => s + x, 0) / v.length;
  const ma = mean(a);
  const mb = mean(b);
  let ab = 0;
  let aa = 0;
  let bb = 0;
  for (let i = 0; i < a.length; i++) {
    ab += (a[i] - ma) * (b[i] - mb);
    aa += (a[i] - ma) ** 2;
    bb += (b[i] - mb) ** 2;
  }
  const flat = 9 * a.length; // 표준편차 3 미만
  return aa < flat || bb < flat ? 0 : ab / Math.sqrt(aa * bb);
}

const p2 = (n) => String(n).padStart(2, '0');

export const stamp = (d) =>
  `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}_${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}`;

export const clock = (ms) => {
  const s = Math.floor(ms / 1000);
  const mmss = `${p2(Math.floor(s / 60) % 60)}:${p2(s % 60)}`;
  return s >= 3600 ? `${p2(Math.floor(s / 3600))}:${mmss}` : mmss;
};

// 촬영 시각만 담은 EXIF(APP1) 조각. 나중에 저장해도 사진 앱에 찍은 시각으로 들어가게 한다
export function exifSegment(d) {
  const date = `${d.getFullYear()}:${p2(d.getMonth() + 1)}:${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}\0`;
  const off = -d.getTimezoneOffset();
  const zone = `${off < 0 ? '-' : '+'}${p2(Math.floor(Math.abs(off) / 60))}:${p2(Math.abs(off) % 60)}\0`;

  // TIFF 배치: 헤더 8, IFD0 8~38, ExifIFD 38~80, 날짜 80~100, 시간대 100~107
  const TIFF = 10;
  const size = TIFF + 108;
  const out = new Uint8Array(size);
  const view = new DataView(out.buffer);
  const ascii = (at, s) => { for (let i = 0; i < s.length; i++) out[at + i] = s.charCodeAt(i); };
  const entry = (at, tag, type, count, value) => {
    view.setUint16(TIFF + at, tag);
    view.setUint16(TIFF + at + 2, type);
    view.setUint32(TIFF + at + 4, count);
    view.setUint32(TIFF + at + 8, value);
  };

  view.setUint16(0, 0xffe1);
  view.setUint16(2, size - 2);
  ascii(4, 'Exif\0\0');
  ascii(TIFF, 'MM\0*');
  view.setUint32(TIFF + 4, 8);
  view.setUint16(TIFF + 8, 2);
  entry(10, 0x0132, 2, 20, 80); // DateTime
  entry(22, 0x8769, 4, 1, 38); // ExifIFD 위치
  view.setUint16(TIFF + 38, 3);
  entry(40, 0x9003, 2, 20, 80); // DateTimeOriginal
  entry(52, 0x9004, 2, 20, 80); // DateTimeDigitized
  entry(64, 0x9011, 2, 7, 100); // OffsetTimeOriginal
  ascii(TIFF + 80, date);
  ascii(TIFF + 100, zone);
  return out;
}

export async function withExif(jpeg, date) {
  const head = new Uint8Array(await jpeg.slice(0, 2).arrayBuffer());
  if (head[0] !== 0xff || head[1] !== 0xd8) return jpeg;
  return new Blob([head, exifSegment(date), jpeg.slice(2)], { type: 'image/jpeg' });
}
