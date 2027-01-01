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

// 크롭 결과를 담을 정수 크기. 확대는 하지 않고 면적 한도만 지킨다
export function outputSize(crop, maxArea = MAX_CANVAS_AREA) {
  const k = Math.min(1, Math.sqrt(maxArea / (crop.w * crop.h)));
  const fit = (v) => Math.max(1, Math.floor(v * k + 0.01));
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

const RAD = Math.PI / 180;

// deviceorientation 의 beta, gamma 를 기기 좌표(x 오른쪽, y 위쪽, z 화면 앞쪽)에서 본 하늘 방향으로 바꾼다
export const upVector = (beta, gamma) => [
  -Math.cos(beta * RAD) * Math.sin(gamma * RAD), Math.sin(beta * RAD), Math.cos(beta * RAD) * Math.cos(gamma * RAD),
];

// 수평계가 그릴 모양. turn 은 screen.orientation.angle, last 는 바로 앞의 결과, hold 는 맞은 기울기 선이 풀리는 각도다.
// 경계에서 깜빡이지 않도록 켜지는 각도와 꺼지는 각도를 다르게 둔다. 각도는 도 단위이고 화면에서 시계 방향이 양수다
export function levelOf([dx, dy, z], turn, last, hold = 1.4) {
  const c = Math.cos(turn * RAD);
  const s = Math.sin(turn * RAD);
  const x = dx * c - dy * s;
  const y = dx * s + dy * c;
  const tilt = Math.atan2(Math.hypot(x, y), Math.abs(z)) / RAD; // 바닥과 나란하면 0, 세우면 90
  const flat = tilt < (last?.flat ? 32 : 25);
  const limit = last?.level && last.flat === flat ? (flat ? 1.4 : hold) : 1;
  if (flat) {
    // 기기 바로 아래(위)가 화면에서 보이는 쪽으로 십자선을 옮긴다
    const sign = Math.sign(z) || 1;
    return {
      flat, level: tilt <= limit, x: Math.atan2(-x * sign, Math.abs(z)) / RAD, y: Math.atan2(y * sign, Math.abs(z)) / RAD,
    };
  }
  const angle = Math.atan2(x, y) / RAD;
  // 눕혀 들어도 가까운 90도에 맞춘다
  const keep = last && !last.flat && Math.abs(offset(angle, last.base)) < 50;
  const base = keep ? last.base : Math.round(angle / 90) * 90;
  const off = offset(angle, base); // 맞출 방향에서 벗어난 각도
  return { flat, base, angle, off, level: Math.abs(off) <= limit };
}
// 두 각도의 차이(-180~180)
const offset = (a, b) => ((a - b) % 360 + 540) % 360 - 180;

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
