import {
  RATIOS, clamp, coverCrop, outputSize, fitBox, boxToSource, stamp, correlation,
} from './lib.js';
import { readExif, withExif } from './exif.js';
import * as store from './store.js';
import { startLevel } from './level.js';
import { startFaces } from './faces.js';
import { startScene } from './scene.js';

const $ = (id) => document.getElementById(id);
const root = document.documentElement;
const video = $('video');
const preview = $('preview');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const withTimeout = (promise, ms) =>
  Promise.race([promise, sleep(ms).then(() => { throw new Error('시간 초과'); })]);

const JPEG_QUALITY = 0.95;
// iOS 는 가로 숫자로 요청해야 세로로 든 폰의 프레임을 세로로 돌려 준다. 세로 숫자로 바꾸지 말 것
const FRAME = { width: { ideal: 4032 }, height: { ideal: 3024 } };
const MAX_ZOOM = 10;
const DIGITAL_MAX = 5;
const SHARE_BATCH = 100; // 공유 창 한 번에 보낼 사진 수와 크기. 아이폰이 거절하거나 실패하면 절반씩 줄인다
const SHARE_BYTES = 150 * 1024 * 1024;
const FULL = 0.85; // 저장 공간을 이만큼 쓰거나 LOW 보다 적게 남으면 알린다
const LOW = 200 * 1024 * 1024;
const TRASH_KEEP = 24 * 60 * 60 * 1000; // 휴지통에 두는 시간(ms)
const TRASH_CHECK = 10 * 60 * 1000; // 시간이 지난 것이 있는지 확인하는 간격(ms)
const UNDO = 6000; // 되돌리기를 보여 주는 시간(ms)
const PAGE_GAP = 16; // 보기 화면에서 옆 사진과의 틈(px)
const EDGE_GUARD = 24; // Safari 의 가장자리 뒤로 가기를 막는 너비(px)
const VIEW_MAX = 5; // 보기 화면에서 사진을 확대하는 한도
const VIEW_TAP = 2; // 두 번 눌렀을 때의 배율
const TAP_TIME = 300; // 이 안(ms)에 떼고, 이 안에 다시 눌러야 두 번 누르기
const TAP_NEAR = 40; // 두 번째로 누른 곳이 이만큼(px) 안이어야 한다
const BURST_MAX = 30; // 한 번에 공유할 수 있는 만큼만 연속으로 찍는다
const BURST_GAP = 100; // ms
const EV_MAX = 2;
const DARK = 50; // 화면 평균 밝기(0~255)가 이보다 낮으면 어둡다고 본다
const DARK_REST = 30_000; // 어두움 안내를 다시 띄우기까지의 시간(ms)
// 단축어 앱에 "기본카메라"라는 이름으로 만들어 둔 단축어를 실행한다
const STOCK_CAMERA = `shortcuts://run-shortcut?name=${encodeURIComponent('기본카메라')}`;
// 하단 영역의 가장 낮은 높이(--u 단위). v24 까지의 셔터 줄 높이 그대로라서 세로로 긴 16:9 미리보기도 작아지지 않는다
const CONTROLS = 31.5;
const COMPACT = 19; // 세로가 모자란 화면에서
const MOVE_HOLD = 1000; // 셔터를 이만큼(ms) 움직이지 않고 누르고 있으면 위치 이동 모드
const MOVE_SLOP = 10; // 그 사이 이만큼(px) 넘게 움직이면 길게 누르기로 치지 않는다
const TOUCH = 44; // 컨트롤 줄의 버튼 한 칸(px). 자리가 모자라면 TOUCH_MIN 까지 좁힌다
const TOUCH_MIN = 40;
const THUMB_GAP = 18; // 셔터와 사진 보기 썸네일 사이(px). 손가락 하나
const THUMB_CLEAR = 4; // 썸네일과 컨트롤 줄 사이(px)
const THUMB_SIZE = 440; // 저장하는 썸네일의 한 변(화소). 화면의 약 147px 를 3배 화면에서 또렷하게

const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent)
  || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

/* ---------- 설정 ---------- */

const SETTINGS_KEY = 'duo-camera-settings';
// HUD 스타일의 이름. A~D 는 피치(카메라를 위아래로 기울인 정도)를 함께 보이고, E 는 v22 까지의 게임 수평계 그대로다
const HUD_STYLES = { A: '여객기', B: '전투기', C: '미니멀', D: '측면 피치', E: '기본' };
const settings = {
  ratio: '4:3', grid: true, level: true, faces: true, qr: true, mirrorSave: true, outside: true, autoSave: false,
  sound: true, darkHint: true, gameLevel: true,
  hudStyle: 'A', // 게임 수평계에 더하는 HUD 스타일(v23). 고른 적이 없으면 예전부터 쓰던 사람도 A
  holdBurst: false, // 셔터를 길게 누르면 연사. 끄면(기본) 길게 눌러 셔터 위치를 옮긴다
  shutterX: null, // 옮긴 셔터의 가운데(화면 너비의 비율). null 이면 기본 자리인 오른쪽 끝. 쓸 때 placeControls 가 범위 안으로 제한한다
};
try {
  Object.assign(settings, JSON.parse(localStorage.getItem(SETTINGS_KEY)));
} catch { /* 기본값 사용 */ }
delete settings.shutterK; // v24 까지 셔터 앞에 오던 버튼 수
delete settings.shutterJ;
delete settings.autoShare; // 예전의 자동 공유. autoSave(촬영 후 바로 저장 창)로 바뀌었다
delete settings.lockSound; // 예전의 수평 고정 소리. 진동으로 바뀌었다
// v13 에서 바로 저장 창의 기본값이 끔으로 바뀌었다. 켜 둔 채 쓰던 사람도 한 번만 끄고, 그 뒤에 켠 것은 지킨다
// v15 에서 격자가 황금비로 바뀌었다. 마찬가지로 한 번만 켜고, 그 뒤에 끈 것은 지킨다
if (!(settings.rev >= 15)) {
  if (!(settings.rev >= 13)) settings.autoSave = false;
  settings.grid = true;
  settings.rev = 15;
  saveSettings();
}
if (!Object.hasOwn(RATIOS, settings.ratio)) settings.ratio = '4:3';
if (!Object.hasOwn(HUD_STYLES, settings.hudStyle)) settings.hudStyle = 'A';

function saveSettings() {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch { /* 저장 공간이 막혀 있어도 촬영은 계속 */ }
}

/* ---------- 상태 ---------- */

let facing = 'environment';
let lens = 'main'; // main 광각 / ultra 초광각 / virtual 두 렌즈를 zoom 으로 오가는 가상 장치
let lenses = {}; // 후면 렌즈별 deviceId { main, ultra, virtual }
const failed = new Set(); // 이번에 열지 못한 deviceId
const unusable = new Set(); // zoom 으로 렌즈가 바뀌지 않는 가상 장치의 deviceId
let mainMinZoom = 1;
let zoom = 1; // 화면에 표시하는 배율
let digital = 1; // 그중 우리가 잘라서 만드는 배율
let flash = 'off'; // off | auto(어두울 때만) | shot(촬영 순간) | torch(계속)
let timer = 0; // 셔터를 누르고 찍기까지의 초. 0 | 3 | 10
let ev = 0; // 노출 보정 -2 ~ 2
let locked = false; // AE/AF 잠금
let mirrored = false;

let stream = null;
let track = null;
let caps = {};
let nativeZoom = null; // { min, max, unit }
let adv = {}; // 트랙에 걸어 둔 고급 제약 전체
let photoApi = null; // takePhoto 가 쓸모 있을 때만 ImageCapture
let busy = false;
let luma = 255; // 화면의 평균 밝기(0~255)

/* ---------- 안내 ---------- */

let toastTimer = 0;
const HINT = $('vHint').textContent;
const TRASH_HINT = $('tHint').textContent;
// 안내는 하단 영역의 안내 자리에 나온다. 보기 화면이 그 위를 덮으므로 그쪽 안내 줄에도 같은 문구를 보인다
function toast(text, ms = 3500) {
  $('toast').textContent = $('vHint').textContent = $('tHint').textContent = text;
  $('toast').classList.add('show');
  $('vHint').classList.add('alert');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    $('toast').classList.remove('show');
    $('vHint').classList.remove('alert');
    $('vHint').textContent = HINT;
    $('tHint').textContent = TRASH_HINT;
  }, ms);
}

let panelAction = null;
function showPanel(title, text, button, action) {
  $('panelTitle').textContent = title;
  $('panelText').textContent = text;
  $('panelBtn').textContent = button;
  $('panelBtn').hidden = !action;
  panelAction = action;
  $('panel').hidden = false;
}
const hidePanel = () => { $('panel').hidden = true; };
$('panelBtn').addEventListener('click', () => panelAction?.());

function showCameraError(err) {
  const retry = () => restart();
  switch (err?.name) {
    case 'NotAllowedError':
    case 'SecurityError':
      showPanel('카메라 권한이 필요합니다', [
        '1. 아래 "다시 시도"를 누르고 "허용"을 선택하세요.',
        '2. 묻는 창이 안 뜨면 아이폰 설정 > 앱 > Safari > 카메라를 "허용" 또는 "묻기"로 바꾸세요.',
        '3. 앱을 완전히 닫았다가 다시 여세요.',
      ].join('\n'), '다시 시도', retry);
      break;
    case 'NotFoundError':
      showPanel('카메라를 찾지 못했습니다', '이 기기에서 쓸 수 있는 카메라가 없습니다.', '다시 시도', retry);
      break;
    case 'NotReadableError':
    case 'AbortError':
      showPanel('카메라를 열 수 없습니다', '다른 앱이 카메라를 쓰고 있을 수 있습니다. 그 앱을 닫고 다시 시도하세요.', '다시 시도', retry);
      break;
    default:
      showPanel('카메라 연결이 끊겼습니다', err?.message || '알 수 없는 오류입니다.', '다시 시도', retry);
  }
}

/* ---------- 화면 배치 ---------- */

// 화면이 뚜렷하게 세로(가로)이고 기기도 그렇다고 하면 그 방향을 쓴다. iOS 는 프레임을 이 방향에 맞춰
// 돌려 주므로 보통 스트림과 같고, 다르게 오더라도 세로로 들면 세로 사진이 된다.
// 정사각형에 가까운 펼친 화면이나 PC 창에서는 스트림 방향을 따라 화각을 지킨다.
function isPortrait() {
  const W = $('app').clientWidth;
  const H = $('app').clientHeight;
  const type = screen.orientation?.type || (W < H ? 'portrait' : 'landscape');
  if (type.startsWith('portrait') && H > W * 1.2) return true;
  if (type.startsWith('landscape') && W > H * 1.2 && matchMedia('(pointer: coarse)').matches) return false;
  return video.videoWidth ? video.videoWidth < video.videoHeight : W < H;
}

// 미리보기와 저장이 함께 쓰는 비율
function aspect() {
  const r = RATIOS[settings.ratio];
  return isPortrait() ? 1 / r : r;
}

function layout() {
  const W = $('app').clientWidth;
  const H = $('app').clientHeight;
  if (!W || !H) return;
  const u = Math.min(Math.min(W, H), Math.max(W, H) / 2) / 100;
  const pad = getComputedStyle($('app'));
  const innerW = W - parseFloat(pad.paddingLeft) - parseFloat(pad.paddingRight);
  const innerH = H - parseFloat(pad.paddingTop) - parseFloat(pad.paddingBottom);
  const side = W > H;
  root.style.setProperty('--u', `${u}px`);
  root.classList.toggle('side', side);
  // 세로 화면의 줌 칩은 컨트롤 줄의 설정 옆, 가로 화면에서는 미리보기 아래나 옆
  if (side !== ($('zoom').parentNode === $('middle'))) {
    if (side) preview.after($('zoom'));
    else $('btnMore').after($('zoom'));
  }
  if (side) root.classList.remove('tight', 'stack');
  else placeControls(u, innerW, bottomHeight(u, innerW, innerH));

  const mid = $('middle');
  // 가로 화면에서 줌 칩 띠의 두께. 세로로 세워도 같다. 세로 화면에서는 하단 영역 안에 있어 자리를 차지하지 않는다
  const chips = side ? Math.min($('zoom').offsetWidth, $('zoom').offsetHeight) : 0;
  let box = fitBox(aspect(), mid.clientWidth, mid.clientHeight - chips);
  // 가로 화면에서는 줌 칩을 미리보기 오른쪽에 세우는 편이 더 크면 그렇게 한다
  const beside = fitBox(aspect(), mid.clientWidth - chips, mid.clientHeight);
  const zoomSide = side && beside.w > box.w;
  if (zoomSide) box = beside;
  root.classList.toggle('zoom-side', zoomSide);
  preview.style.width = `${box.w}px`;
  preview.style.height = `${box.h}px`;
  // 1:1 처럼 위아래로 잘리는 비율은 그만큼 내려 프레임 밖이 양쪽에 보이게 한다
  const vh = video.videoHeight;
  const full = vh ? box.h * vh / coverCrop(video.videoWidth, vh, aspect()).h : box.h;
  const drop = settings.outside && !side ? Math.max(0, (Math.min(mid.clientHeight - chips, full) - box.h) / 2) : 0;
  preview.style.marginTop = `${drop}px`;
  placeVideo();
}

// 세로 화면에서 미리보기 아래 검은 영역의 높이. 미리보기가 너비를 꽉 채우고 남는 곳을 모두 쓴다.
// 1:1 은 프레임 밖이 위아래로 보이도록 4:3 과 같은 자리를 비워 둔다
function bottomHeight(u, innerW, innerH) {
  const room = innerH - innerW * RATIOS['4:3'];
  const least = room < CONTROLS * u * 0.85
    ? COMPACT * Math.min(clamp(room / COMPACT, u * 0.45, u), innerW / 100)
    : CONTROLS * Math.min(clamp(room / CONTROLS, u * 0.85, u), innerW / 100);
  const widest = Math.min(aspect(), isPortrait() ? 1 / RATIOS['4:3'] : RATIOS['4:3']);
  return Math.floor(Math.max(least, innerH - innerW / widest));
}

// 세로 화면의 하단 영역(v27): 왼쪽 위에 컨트롤 줄(설정, 줌 칩, 전환), 오른쪽에 위아래를 꽉 채우는 셔터, 그 바로 왼쪽에 큰 썸네일, 남는 곳에 안내 자리(#strip).
// 셔터는 컨트롤 줄에 닿지 않는 범위에서 좌우로만 움직인다. 폭이 좁아 꽉 채울 수 없으면 셔터를 컨트롤 줄 아래에 최대한 크게 놓는다.
// 값은 px 이고 기준은 하단 영역의 왼쪽 위
let shutterNow = 1; // 지금 화면에 놓인 셔터 가운데(너비의 비율)
let moving = null; // 셔터 위치 이동 모드 { id: 끌고 있는 손가락, grab: 손가락과 셔터 가운데의 차이, x: 옮기는 중인 자리, from: 들어올 때의 자리 }
function placeControls(u, innerW, height) {
  const count = Math.max(1, $('zoom').childElementCount);
  // 썸네일이 줄에 있던 v26 까지의 칸 수. 셔터의 크기와 이동 범위가 그대로이도록 바꾸지 않는다.
  const cells = 3 + Math.max(3, count); // 렌즈가 두 개인 카메라로 바꿔도 셔터가 움직이지 않게 칩 세 개 자리를 둔다
  const edge = u; // 화면 가장자리와 셔터 사이
  const pad = u * 1.2; // 컨트롤 줄의 왼쪽
  const gap = u * 1.6; // 셔터와 컨트롤 줄 사이
  const reach = u * 1.5; // 안내 자리 쪽으로 넓히는 셔터의 누르는 영역
  const most = Math.min(Math.max(TOUCH, u * 9.2), (innerW - pad * 2) / cells);

  // 칸 너비가 w 인 컨트롤 줄의 자리와, 지름이 d 인 셔터가 그 줄에 닿지 않는 가운데의 범위
  const fit = (w, d) => {
    const h = Math.min(w, height);
    const low = height - h - edge * 2 - gap < 24; // 줄 아래에 안내를 놓을 높이가 없다
    const top = low ? (height - h) / 2 : edge;
    const right = pad + w * cells;
    const r = d / 2;
    const drop = height - edge - r - (top + h); // 줄의 아래 끝에서 셔터 가운데까지
    const away = drop >= r + gap ? -Infinity : drop > 0 ? Math.sqrt((r + gap) ** 2 - drop ** 2) : r + gap;
    return { w, h, d, r, low, top, right, lo: Math.max(edge + r, right + away), hi: innerW - edge - r };
  };
  const full = [most, TOUCH, 42, TOUCH_MIN].filter((w) => w <= most).map((w) => fit(w, height - edge * 2)).find((f) => f.hi - f.lo >= u);
  let at = full && { ...full, kind: 'beside' };
  if (!at) {
    const thin = Math.min(most, TOUCH_MIN);
    const under = height - edge - Math.min(most, height); // 컨트롤 줄 아래에 남는 높이
    const note = Math.max(34, u * 10);
    // 비슷하면 버튼을 좁히지 않고 셔터도 넓게 옮길 수 있는 쪽을 고른다
    const size = (o) => o.d * (o.kind === 'beside' ? 0.85 : 1);
    at = [
      { kind: 'beside', w: thin, d: Math.min(height - edge * 2, innerW - pad - thin * cells - gap - edge - u) },
      { kind: 'under', w: most, d: Math.min(under - gap - edge, innerW - 2 * (Math.max(96, u * 24) + reach + pad)) }, // 안내는 셔터 옆
      { kind: 'between', w: most, d: Math.min(under - note - gap - edge, innerW * 0.9 - edge * 2), note }, // 안내는 줄과 셔터 사이
    ].sort((a, b) => size(b) - size(a))[0];
    at = { ...at, ...fit(at.w, at.d) };
  }
  const { w, h, d, r, low, top, right, hi, kind } = at;
  let { lo } = at;
  // 줄 아래가 낮으면 안내가 줄과 셔터 사이에 나올 만큼 셔터를 덜 옮긴다
  const gapMin = 130 + gap * 2;
  const inline = kind === 'beside' && low && hi - r - right >= gapMin;
  if (inline) lo = Math.max(lo, right + gapMin + r);

  const want = moving ? moving.x : settings.shutterX;
  const x = want == null ? hi : clamp((Number(want) || 0) * innerW, Math.min(lo, hi), hi);
  shutterNow = x / innerW;

  // 셔터가 정해진 뒤에 나머지를 그 둘레에 놓는다. 썸네일을 셔터와 나란히 놓을 높이가 모자라면 컨트롤 줄을 조금 낮추고 올린다
  const sl = x - r;
  const sr = x + r;
  const cy = height - edge - r;
  const rowRight = right - w; // 셔터의 자리는 예전처럼 여섯 칸으로 재지만, 줄에는 썸네일이 빠진 다섯 칸만 있다
  const rows = low ? [[h, top]] : [[h, top], [TOUCH, top], [TOUCH, 2], [TOUCH_MIN, 2]].map(([a, b]) => [Math.min(a, h), Math.min(b, top)]);
  const [rh, rt] = rows.find(([a, b]) => 2 * (cy - a - b - THUMB_CLEAR) >= d * 0.6) || rows[Math.min(2, rows.length - 1)];
  const floor = rt + rh + THUMB_CLEAR;
  const thumb = placeThumb({ innerW, height, edge, pad, low, d, r, x, cy, rowRight, floor });
  const thumbRight = thumb.l + thumb.s;
  const onLeft = thumb.l + thumb.s / 2 < x;

  // 안내 자리의 후보 가운데 글자가 가장 커지는 곳을 쓴다. 어느 것도 줄, 썸네일, 셔터 원에 닿지 않는다
  const below = rt + rh + gap / 2;
  const end = height - edge;
  const near = Math.min(reach, THUMB_GAP / 2); // 썸네일 쪽으로 넓히는 누르는 영역은 사이의 절반까지만
  const from = Math.max(sr + reach, onLeft ? 0 : thumbRight + gap);
  const to = Math.min(sl - reach, onLeft ? thumb.l - gap : innerW);
  const foot = thumb.t + thumb.s + gap / 2; // 썸네일 아래
  const half = Math.sqrt(Math.max(0, (r + gap) ** 2 - Math.max(0, foot - cy) ** 2)); // 그 높이에서 셔터 원의 반너비
  const spots = [
    { l: pad, t: below, w: innerW - pad * 2, h: Math.min(end - d, thumb.t) - gap / 2 - below }, // 줄과 셔터 사이
    { l: pad, t: below, w: to - pad, h: end - below }, // 왼쪽
    { l: from, t: below, w: innerW - pad - from, h: end - below, right: true }, // 오른쪽
    onLeft ? { l: pad, t: foot, w: x - half - pad, h: end - foot } : { l: x + half, t: foot, w: innerW - pad - x - half, h: end - foot, right: true },
    { l: rowRight + gap, t: edge, w: to - rowRight - gap, h: end - edge }, // 줄 옆
  ].map((o) => {
    // 안내의 글자 단위. 좁으면 글과 버튼을 여러 줄로 쌓는다
    const line = Math.min(u, o.h / 9, o.w / 80);
    const pile = Math.min(u, o.h / 17, o.w / 34);
    return { ...o, unit: Math.max(line, pile), stack: pile > line };
  });
  let strip = spots.reduce((a, b) => (b.unit > a.unit ? b : a));
  const tight = strip.unit < 1.8; // 자리가 없으면 줌 칩 자리에 잠깐 나온다
  if (tight) strip = { l: pad + w, t: rt, w: w * count, h: rh, unit: Math.min(u, rh / 17, w * count / 34), stack: true };

  root.classList.toggle('tight', tight);
  root.classList.toggle('stack', strip.stack);
  const set = (vars) => { for (const [name, v] of Object.entries(vars)) root.style.setProperty(`--${name}`, `${v}px`); };
  set({
    bh: height, w, rh, rt, rl: pad, c: Math.min(w, rh),
    d, sx: sl, sy: end - d,
    px: thumb.l, py: thumb.t, ps: thumb.s,
    tl: strip.l, tt: strip.t, tw: strip.w, th: strip.h, s: strip.unit,
    // 셔터 둘레의 누르는 영역. 썸네일이나 안내가 없는 쪽은 화면 끝까지, 컨트롤 줄과 겹치는 곳은 줄이 위에 있어 줄이 눌린다
    hl: onLeft ? near : strip.right ? sl : reach,
    hr: !onLeft ? near : strip.right ? reach : innerW - sr,
    ht: kind === 'beside' ? end - d : gap / 2,
    hb: edge,
  });
}

// 사진 보기 썸네일(v27)의 자리와 크기. 셔터 왼쪽에 THUMB_GAP 만큼 띄우고 세로 가운데를 셔터에 맞춘다. 왼쪽이 모자라면 오른쪽에 놓는다.
// 셔터의 크기와 이동 범위는 바꾸지 않으므로, 좁은 화면에서는 썸네일이 남는 자리에 맞게 작아진다
function placeThumb({ innerW, height, edge, pad, low, d, r, x, cy, rowRight, floor }) {
  const big = Math.min(d, Math.max(TOUCH_MIN, d * 0.65));
  const enough = Math.min(d, Math.max(TOUCH_MIN, d * 0.6));
  if (low) { // 줄이 셔터와 같은 높이에 있는 낮은 화면. 줄과 셔터 사이에 놓고, 모자라면 간격부터 줄인다
    const room = x - r - rowRight - 2;
    const s = Math.min(big, room - 4);
    return { l: x - r - Math.min(THUMB_GAP, room - s) - s, t: cy - s / 2, s };
  }
  const beside = (left) => {
    let s = Math.min(big, left ? x - r - THUMB_GAP - pad : innerW - pad - x - r - THUMB_GAP);
    const at = () => (left ? x - r - THUMB_GAP - s : x + r + THUMB_GAP);
    let t = cy - s / 2;
    if (at() < rowRight + THUMB_CLEAR && t < floor) { // 컨트롤 줄 밑에 들어간다
      const middle = 2 * (cy - floor);
      s = Math.min(s, middle >= Math.min(s, d * 0.6) ? middle : Math.min(enough, height - edge - floor));
      t = Math.max(floor, cy - s / 2);
    }
    return { l: at(), t, s };
  };
  const left = beside(true);
  if (left.s >= enough) return left;
  const right = beside(false);
  const best = left.s >= right.s ? left : right;
  if (best.s >= TOUCH_MIN) return best;
  // 셔터가 너비를 거의 다 쓰는 좁은 화면: 셔터 원 밖의 아래 구석에 들어가는 만큼
  const side = best === left ? x - pad : innerW - pad - x;
  let s = Math.min(enough, height - edge - floor);
  while (s > TOUCH_MIN && Math.hypot(side - s, r - s) < r + THUMB_GAP) s -= 1;
  return { l: best === left ? pad : innerW - pad - s, t: height - edge - s, s };
}

// 저장과 똑같은 크롭이 촬영 프레임(#preview)에 꼭 맞도록 스트림 전체를 놓는다. 프레임 밖은 남는 영역이다
function placeVideo() {
  const at = $('app').getBoundingClientRect();
  const r = preview.getBoundingClientRect();
  const left = r.left - at.left;
  const top = r.top - at.top;
  const put = (el, x, y, w, h) => Object.assign(el.style, {
    left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${h}px`,
  });
  put($('shade'), left, top, r.width, r.height);
  $('shade').hidden = !settings.outside;
  $('stage').style.clipPath = settings.outside ? ''
    : `inset(${top}px ${at.width - left - r.width}px ${at.height - top - r.height}px ${left}px)`;

  const vw = video.videoWidth || r.width;
  const vh = video.videoHeight || r.height;
  const crop = coverCrop(vw, vh, aspect());
  const k = r.width / crop.w;
  put(video, left - crop.x * k, top - crop.y * k, vw * k, vh * k);
  video.style.transform = `scale(${mirrored ? -digital : digital}, ${digital})`;
}

function setLabel(id, text, on, label = text) {
  const b = $(id);
  b.querySelector('span').textContent = text;
  b.setAttribute('aria-label', label);
  b.classList.toggle('on', on);
}

const setSwitch = (id, on) => $(id).setAttribute('aria-checked', on);

// 전면 카메라에는 플래시가 없어 화면을 하얗게 밝혀 대신한다
const FLASH_NAMES = { off: '플래시', auto: '플래시 자동', shot: '플래시 켬', torch: '손전등' };
const flashModes = () => (caps.torch ? ['off', 'auto', 'shot', 'torch'] : mirrored ? ['off', 'auto', 'shot'] : ['off']);

function render() {
  const onOff = (on) => (on ? '켜짐' : '꺼짐');
  const modes = flashModes();
  const flashName = FLASH_NAMES[flash];
  const lit = flash !== 'off' && modes.includes(flash);
  $('btnFlash').disabled = modes.length < 2;
  setLabel('btnFlash', flashName, lit, modes.length > 1 ? `${flashName}${lit ? '' : ' 꺼짐'}` : '플래시, 이 카메라에서는 쓸 수 없음');
  setLabel('btnTimer', timer ? `타이머 ${timer}초` : '타이머', !!timer, timer ? `타이머 ${timer}초` : '타이머 꺼짐');
  setLabel('btnExposure', '노출', ev !== 0, `노출 ${evText()}`);
  setLabel('btnRatio', '비율', settings.ratio !== '4:3', `사진 비율 ${settings.ratio}`);
  setLabel('btnGrid', '격자', settings.grid, `격자 ${onOff(settings.grid)}`);
  setLabel('btnLevel', '수평', settings.level, `수평 ${onOff(settings.level)}`);
  setLabel('btnFaces', '얼굴', settings.faces, `얼굴 인식 ${onOff(settings.faces)}`);
  setLabel('btnQR', 'QR 코드', settings.qr, `QR 코드 인식 ${onOff(settings.qr)}`);
  setSwitch('btnGame', settings.gameLevel);
  $('btnGame').disabled = !settings.level;
  const hudOff = !settings.level || !settings.gameLevel; // HUD 스타일은 게임 수평계 위에 그린다
  $('hudStyle').classList.toggle('off', hudOff);
  $('hudName').textContent = `${settings.hudStyle} ${HUD_STYLES[settings.hudStyle]}`;
  for (const b of $('hudStyle').querySelectorAll('button')) {
    b.setAttribute('aria-checked', b.dataset.hud === settings.hudStyle);
    b.disabled = hudOff;
  }
  setSwitch('btnAuto', settings.autoSave);
  setSwitch('btnSound', settings.sound);
  setSwitch('btnMirror', settings.mirrorSave);
  setSwitch('btnOutside', settings.outside);
  setSwitch('btnDark', settings.darkHint);
  setSwitch('btnHold', settings.holdBurst);
  $('btnShutterReset').disabled = settings.shutterX == null;
  $('btnDark').hidden = !isIOS;
  $('btnRatio').querySelector('b').textContent = settings.ratio;
  // 시트를 닫아도 켜 둔 것이 있는지는 알 수 있게 한다
  const kept = [lit && flashName, timer && `타이머 ${timer}초`, ev && `노출 ${evText()}`, locked && 'AE/AF 잠금'].filter(Boolean);
  $('btnMore').classList.toggle('on', kept.length > 0);
  $('btnMore').setAttribute('aria-label', ['카메라 설정', ...kept].join(', '));
  $('grid').hidden = !settings.grid;
  $('btnThumb').disabled = !shots.length && !trash.length;
  renderTune();
  renderZoom();
  layout();
}

/* ---------- 카메라 ---------- */

let generation = 0;
let chain = Promise.resolve();

// 모든 시작/정지는 이 함수 하나로 모아 순서대로 처리한다. 가장 최근 요청만 카메라를 연다.
// 화면이 숨겨져 있으면 끄기만 한다.
function restart() {
  const my = ++generation;
  chain = chain.then(async () => {
    if (my !== generation) return;
    closeStream();
    if (document.hidden || my !== generation) return;
    await openStream(my);
  }).catch((err) => {
    if (my !== generation) return;
    console.error(err);
    closeStream();
    showCameraError(err);
  });
  return chain;
}

const stopTracks = (s) => s.getTracks().forEach((t) => t.stop());

function closeStream() {
  const old = stream;
  cancelCountdown();
  resetTune();
  stream = track = photoApi = nativeZoom = null;
  caps = {};
  adv = {};
  if (old) stopTracks(old);
  video.srcObject = null;
}

function videoConstraints() {
  const id = lensId(lens);
  return id
    ? { deviceId: { exact: id }, ...FRAME }
    : { facingMode: { ideal: facing }, ...FRAME };
}

async function requestStream() {
  const attempts = [videoConstraints()];
  if (lens === 'main') attempts.push({ facingMode: { ideal: facing } });
  let firstError = null;
  for (const c of attempts) {
    try {
      return await navigator.mediaDevices.getUserMedia({ video: c, audio: false });
    } catch (err) {
      firstError ||= err;
      if (err.name === 'NotAllowedError') break; // 거부되었으면 다시 묻지 않는다
    }
  }
  throw firstError;
}

// 4:3 사진에 쓸 수 있는 화소 수. 화소가 많아도 옆으로만 길면 이득이 없다
function usable({ width, height }) {
  if (!width || !height) return 0;
  const c = coverCrop(Math.max(width, height), Math.min(width, height), RATIOS['4:3']);
  return c.w * c.h;
}

// 카메라가 지금보다 큰 크기를 낼 수 있다고 알려 주면 그 크기로 올린다. 커지지 않으면 처음 크기로 돌려놓는다
async function raiseSize(t) {
  const w = caps.width?.max;
  const h = caps.height?.max;
  const before = usable(t.getSettings?.() || {});
  if (!before || usable({ width: w, height: h }) < before * 1.02) return;
  const size = { width: { ideal: Math.max(w, h) }, height: { ideal: Math.min(w, h) } };
  try {
    await withTimeout(t.applyConstraints(size), 2000);
    if (usable(t.getSettings()) > before * 1.02) {
      frameSize = size;
      keepSize = true;
      return;
    }
  } catch (err) {
    console.warn('해상도', err);
  }
  await withTimeout(t.applyConstraints(FRAME), 2000).catch(() => {});
}

async function openStream(my) {
  if (!navigator.mediaDevices?.getUserMedia) {
    showPanel('이 주소에서는 카메라를 쓸 수 없습니다', 'https 주소를 Safari로 열어 주세요. 다른 앱 안의 브라우저에서는 막힐 수 있습니다.', '', null);
    return;
  }
  failed.clear();
  let opened;
  let t;
  let info;
  let raise = true;
  // 카메라 이름은 권한을 받은 뒤에야 보인다. 먼저 열고 나서 배율에 맞는 렌즈가 아니면 바꿔 연다
  for (;;) {
    lens = lensFor(zoom);
    const asked = lensId(lens);
    try {
      opened = await requestStream();
    } catch (err) {
      if (!asked || my !== generation) throw err;
      failed.add(asked); // 이 렌즈가 안 열리면 남은 렌즈로 넘어간다
      continue;
    }
    await findLenses();
    if (my !== generation) {
      stopTracks(opened);
      return;
    }
    t = opened.getVideoTracks()[0];
    try { caps = t.getCapabilities?.() || {}; } catch { caps = {}; }
    info = t.getSettings?.() || {};

    const next = lensFor(zoom);
    const id = lensId(next);
    if (id ? id === asked || id === info.deviceId : next === lens) {
      lens = next;
      if (lens !== 'virtual' || caps.zoom?.min < 0.75) {
        frameSize = FRAME;
        keepSize = false;
        if (raise) await raiseSize(t);
        if (my !== generation) {
          stopTracks(opened);
          return;
        }
        if (t.readyState !== 'ended') break;
        raise = false; // 크기를 올리다 카메라가 꺼졌으면 올리지 않고 다시 연다
      } else {
        unusable.add(id);
      }
    }
    stopTracks(opened);
  }

  info = t.getSettings?.() || {};
  stream = opened;
  track = t;
  mirrored = (info.facingMode || facing) === 'user';
  openArea = (info.width || 0) * (info.height || 0);
  zoomChecked = false;

  if (caps.zoom && caps.zoom.max > caps.zoom.min) {
    // 일부 안드로이드는 1배를 100 으로 보고한다
    // 초광각을 직접 열면 Safari 는 최소값을 0.5 로 보고하기도 한다. 어느 쪽이든 최소값이 그 렌즈의 원래 화각이다
    const unit = lens === 'ultra' || caps.zoom.min > 1 ? caps.zoom.min : 1;
    nativeZoom = { min: caps.zoom.min / unit, max: caps.zoom.max / unit, unit };
  }
  if (lens === 'main') mainMinZoom = nativeZoom?.min ?? 1;
  if ('ImageCapture' in window) {
    try {
      const api = new ImageCapture(t);
      if (api.takePhoto) photoApi = api;
    } catch { photoApi = null; }
  }
  if (!caps.torch && flash === 'torch') flash = 'off';
  if (flash === 'torch') adv.torch = true;

  const openedAt = performance.now();
  t.addEventListener('ended', () => {
    if (t !== track || document.hidden) return;
    if (performance.now() - openedAt > 3000) restart();
    else showCameraError(new Error('카메라가 바로 꺼졌습니다.'));
  });

  video.muted = true; // iOS 는 속성이 아니라 프로퍼티를 본다
  video.srcObject = stream;
  hidePanel();
  playVideo(my);
  setZoom(zoom);
  render();
}

function playVideo(my) {
  video.play().catch((err) => {
    if (my !== generation || err.name === 'AbortError') return;
    // 저전력 모드 등에서 자동 재생이 막히면 한 번 눌러 시작한다
    showPanel('화면을 눌러 시작하세요', '자동 재생이 막혀 있습니다. 저전력 모드일 수 있습니다.', '카메라 시작', () => {
      hidePanel();
      playVideo(my);
    });
  });
}

// 이름으로 후면 렌즈를 가려낸다. 아이폰은 기기 언어에 따라 "후면 카메라", "Back Camera" 처럼 나온다
function classifyLenses(devices) {
  const back = devices.filter((d) => d.kind === 'videoinput' && d.deviceId)
    .map((d) => ({ id: d.deviceId, name: d.label.normalize('NFC').trim() }))
    .filter((d) => d.name && !/front|전면/i.test(d.name));
  const pick = (re, not) => back.find((d) => re.test(d.name) && !not?.test(d.name))?.id || null;
  const combined = /dual|triple|듀얼|트리플/i;
  const ultra = /ultra[\s-]*wide|울트라\s*와이드|초광각/i;
  return {
    virtual: pick(/dual[\s-]*wide|듀얼\s*와이드/i) || pick(/triple|트리플/i),
    ultra: pick(ultra, combined),
    main: pick(/^(back|rear|후면)\s*(camera|카메라)$/i) || pick(/wide|와이드|광각/i, new RegExp(`${combined.source}|${ultra.source}`, 'i')),
  };
}

async function findLenses() {
  try {
    const devices = await withTimeout(navigator.mediaDevices.enumerateDevices(), 2000);
    // 카메라가 꺼져 있으면 이름이 비어 온다. 그때는 알던 목록을 그대로 쓴다
    if (devices.some((d) => d.kind === 'videoinput' && d.label)) lenses = classifyLenses(devices);
  } catch { /* 0.5x 칩만 안 보인다 */ }
}

// 전면이거나 이름을 모르면 null 이고, 이때는 facingMode 로 연다
function lensId(name) {
  const id = facing === 'environment' ? lenses[name] : null;
  return id && !failed.has(id) && !unusable.has(id) ? id : null;
}

// 배율에 맞는 렌즈: 가상 장치가 있으면 늘 그것, 없으면 1배 아래는 초광각, 나머지는 광각
function lensFor(z) {
  if (lensId('virtual')) return 'virtual';
  return z < 1 && z < mainMinZoom && lensId('ultra') ? 'ultra' : 'main';
}

const ready = () => track?.readyState === 'live' && video.videoWidth > 0 && video.readyState >= 2;

/* ---------- 줌, 토치, 초점 (고급 제약) ---------- */

let openArea = 0;
let frameSize = FRAME; // 지금 스트림에 요청한 크기
let keepSize = false;
let zoomChecked = false;
let advRun = null;
let advDirty = false;

// 제약은 부를 때마다 통째로 바뀌므로 adv 전체를 보내고, 연속 호출은 마지막 값만 적용한다
function pushAdv() {
  advDirty = true;
  advRun ||= (async () => {
    await null;
    while (advDirty) {
      advDirty = false;
      const t = track;
      if (!t || !Object.keys(adv).length) continue;
      try {
        await t.applyConstraints({ ...(keepSize && frameSize), advanced: [{ ...adv }] });
        const s = t.getSettings();
        if (t === track && !keepSize && s.width * s.height < openArea * 0.8) {
          // 크기 제약이 빠지면서 해상도가 떨어진 경우 크기를 함께 다시 건다
          keepSize = advDirty = true;
        }
      } catch (err) {
        console.warn('applyConstraints', err);
        if (t === track && 'zoom' in adv) dropNativeZoom();
      }
    }
    advRun = null;
  })();
  return advRun;
}

function dropNativeZoom() {
  if (lens === 'virtual') {
    // zoom 이 안 먹으면 렌즈도 바뀌지 않는다. 렌즈를 하나씩 직접 여는 방식으로 바꾼다
    unusable.add(lensId('virtual'));
    restart();
    return;
  }
  nativeZoom = null;
  delete adv.zoom;
  advDirty = true;
  setZoom(zoom);
}

const baseZoom = () => (lens === 'ultra' ? 0.5 : 1);
const zoomMin = () => baseZoom() * (nativeZoom?.min ?? 1);
const zoomMax = () => Math.min(MAX_ZOOM, baseZoom() * Math.max(nativeZoom?.max ?? 1, DIGITAL_MAX));

function setZoom(z) {
  zoom = clamp(z, zoomMin(), zoomMax());
  const factor = zoom / baseZoom();
  if (nativeZoom) {
    const n = clamp(factor, nativeZoom.min, nativeZoom.max);
    digital = Math.max(1, factor / n);
    const value = n * nativeZoom.unit;
    // 처음에는 카메라가 이미 그 배율이면 건드리지 않는다. 가상 장치는 배율을 모르면 꼭 맞춘다
    const current = adv.zoom ?? track.getSettings().zoom ?? (lens !== 'virtual' && n === 1 ? value : undefined);
    if (current !== value) {
      adv.zoom = value;
      const pushed = pushAdv();
      if (!zoomChecked) {
        zoomChecked = true;
        checkNativeZoom(pushed);
      }
    }
  } else {
    digital = Math.max(1, factor);
  }
  renderZoom();
  layout();
}

// zoom 을 지원한다고 하면서 실제로는 무시하는 기기는 디지털 줌으로 바꾼다
async function checkNativeZoom(pushed) {
  const t = track;
  const before = t.getSettings().zoom;
  await pushed;
  await sleep(700);
  if (t !== track || !nativeZoom || before === undefined) return;
  const now = t.getSettings().zoom;
  if (now === before && Math.abs(adv.zoom / before - 1) > 0.1) {
    dropNativeZoom();
    pushAdv();
  }
}

// 칩을 누르거나 핀치가 끝났을 때: 필요하면 그 배율의 렌즈로 카메라를 바꿔 연다
function chooseZoom(z) {
  if (lensFor(z) === lens) {
    setZoom(z);
  } else if (!busy) { // 촬영 중에 다른 렌즈로 흉내 내지 않는다
    zoom = z;
    restart();
  }
}

// 렌즈를 바꾸는 것까지 쳐서 가장 넓은 배율
const lowestZoom = () => Math.min(lensId('virtual') || lensId('ultra') ? 0.5 : mainMinZoom, zoomMin());

function renderZoom() {
  const levels = [1, 2];
  const lowest = lowestZoom();
  if (lowest < 0.95) levels.unshift(Math.max(0.5, Math.round(lowest * 10) / 10));

  const box = $('zoom');
  while (box.children.length > levels.length) box.lastChild.remove();
  while (box.children.length < levels.length) {
    const b = document.createElement('button');
    b.type = 'button';
    box.append(b);
  }
  const active = Math.max(0, levels.findLastIndex((l) => zoom >= l - 0.01));
  levels.forEach((l, i) => {
    const b = box.children[i];
    const shown = i === active ? Math.round(zoom * 10) / 10 : l;
    b.dataset.zoom = l;
    b.textContent = `${String(shown).replace(/^0/, '')}${i === active ? 'x' : ''}`; // 기본 카메라처럼 .5 1x 2
    b.setAttribute('aria-label', `${shown}배 줌`);
    b.setAttribute('aria-pressed', i === active);
    b.classList.toggle('on', i === active);
  });
}

// 줌 칩을 누른 채 밀면 기본 카메라의 줌 휠처럼 배율이 이어서 바뀐다. 세로로 세운 칩은 위아래로 민다
let dial = null;
let dialed = false;
$('zoom').addEventListener('pointerdown', (e) => {
  if (dial) return;
  dialed = false;
  dial = { id: e.pointerId, x: e.clientX, y: e.clientY, from: Math.max(zoom, lowestZoom()), want: zoom };
});
// 칩 밖으로 빠르게 나가도 놓치지 않게 창 전체에서 듣는다
addEventListener('pointermove', (e) => {
  if (dial?.id !== e.pointerId || busy) return;
  const upright = root.classList.contains('zoom-side');
  const moved = upright ? dial.y - e.clientY : dial.x - e.clientX;
  const unit = $('zoom').firstElementChild.offsetWidth;
  if (!dialed) {
    if (Math.abs(moved) < unit * 0.5) return;
    dialed = true;
    try { $('zoom').setPointerCapture(e.pointerId); } catch { /* 이미 뗀 손가락 */ }
    $('zoom').classList.add('dialing');
  }
  dial.want = clamp(dial.from * 2 ** (moved / (unit * 2)), lowestZoom(), zoomMax());
  setZoom(dial.want);
  $('zoom').dataset.value = `${dial.want.toFixed(1)}x`;
  $('zoom').style.setProperty('--turn', `${(upright ? 1 : -1) * Math.log2(dial.want) * unit * 2}px`);
});
for (const type of ['pointerup', 'pointercancel']) {
  addEventListener(type, (e) => {
    if (dial?.id !== e.pointerId) return;
    const { want } = dial;
    dial = null;
    $('zoom').classList.remove('dialing');
    if (dialed) chooseZoom(want);
  });
}
$('zoom').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (b && !dialed) chooseZoom(Number(b.dataset.zoom));
  dialed = false;
});

// hold: 길게 눌러 잠근다(AE/AF 잠금). 다른 곳을 누를 때까지 그대로 둔다
let focusTimer = 0;
function focusAt(u, v, hold = false) {
  if (!ready()) return;
  const focus = caps.focusMode || [];
  const exposure = caps.exposureMode || [];
  const way = (modes) => ['single-shot', ...(hold ? ['manual'] : [])].find((m) => modes.includes(m));
  const able = way(focus) || way(exposure) || (!hold && caps.pointsOfInterest);
  if (hold && !able) {
    toast('이 브라우저에서는 초점과 노출을 잠글 수 없습니다');
    return;
  }
  locked = hold;
  setEV(0);
  openTune();
  if (!able) return;

  const ring = $('focusRing');
  ring.style.left = `${u * 100}%`;
  ring.style.top = `${v * 100}%`;
  ring.classList.remove('show');
  void ring.offsetWidth; // 애니메이션 다시 시작
  ring.classList.add('show');

  const mine = adv;
  adv.pointsOfInterest = [boxToSource(u, v, video.videoWidth, video.videoHeight, aspect(), digital, mirrored)];
  if (way(focus)) adv.focusMode = way(focus);
  if (way(exposure)) adv.exposureMode = way(exposure);
  pushAdv();
  clearTimeout(focusTimer);
  if (hold) {
    navigator.vibrate?.(15);
    return;
  }
  focusTimer = setTimeout(() => {
    if (mine !== adv) return;
    delete adv.pointsOfInterest;
    if (focus.includes('continuous')) adv.focusMode = 'continuous';
    if (exposure.includes('continuous')) adv.exposureMode = 'continuous';
    pushAdv();
  }, 5000);
}

/* ---------- 노출 보정 ---------- */

const evText = () => `${ev > 0 ? '+' : ''}${ev.toFixed(1)}`;
// 카메라가 노출 보정을 받지 않으면(아이폰 Safari) 화면과 저장본의 밝기를 똑같이 바꾼다
const gain = () => (caps.exposureCompensation ? 1 : 2 ** (ev / 2.2));

function setEV(value) {
  const next = Math.round(clamp(value, -EV_MAX, EV_MAX) * 10) / 10 || 0;
  const range = caps.exposureCompensation;
  if (next !== ev && range) {
    adv.exposureCompensation = clamp(next, range.min, range.max);
    pushAdv();
  }
  ev = next;
  video.style.filter = gain() === 1 ? '' : `brightness(${gain()})`;
  render();
}

// 미리보기의 brightness() 와 같은 셈: 밝게는 color-dodge, 어둡게는 multiply
function applyGain(canvas) {
  const k = gain();
  if (k === 1) return;
  const ctx = canvas.getContext('2d');
  const v = Math.round(255 * (k > 1 ? 1 - 1 / k : k));
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalCompositeOperation = k > 1 ? 'color-dodge' : 'multiply';
  ctx.fillStyle = `rgb(${v}, ${v}, ${v})`;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
}

// 노출 막대는 미리보기 아래 안내 자리에 나온다. 바꾼 값이나 잠금이 있으면 계속 보이지만,
// 아주 낮고 좁은 화면(.tight)에서는 줌 칩 자리를 쓰므로 잠깐만 보인다
let tuneTimer = 0;
function openTune(asked = locked) {
  clearTimeout(tuneTimer);
  tuneTimer = 0;
  if (asked || !root.classList.contains('tight')) {
    tuneTimer = setTimeout(() => {
      tuneTimer = 0;
      renderTune();
    }, 5000);
  }
  renderTune();
}

function resetTune() {
  clearTimeout(tuneTimer);
  tuneTimer = 0;
  locked = false;
  ev = 0;
  video.style.filter = '';
  renderTune();
}

function renderTune() {
  const open = !!tuneTimer || (!root.classList.contains('tight') && (locked || ev !== 0));
  $('tune').hidden = !open;
  root.classList.toggle('tuning', open);
  $('tuneLabel').textContent = locked ? `AE/AF 잠금${ev ? ` ${evText()}` : ''}` : `노출 ${evText()}`;
  $('ev').value = ev;
  $('ev').setAttribute('aria-valuetext', evText());
  $('focusRing').classList.toggle('lock', locked);
}

$('ev').addEventListener('input', () => {
  setEV(Number($('ev').value));
  openTune(true);
});

/* ---------- 미리보기 손동작 ---------- */

const pointers = new Map();
const HOLD = 600; // ms. 이만큼 누르고 있으면 AE/AF 잠금
let pinch = null;
let tap = null; // { x, y, ev, timer, slid }

const spread = () => {
  const [a, b] = [...pointers.values()];
  return Math.hypot(a.x - b.x, a.y - b.y) || 1;
};

// 미리보기 안의 위치(0~1)
function within(e) {
  const r = preview.getBoundingClientRect();
  return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height];
}

preview.addEventListener('pointerdown', (e) => {
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  try { preview.setPointerCapture(e.pointerId); } catch { /* 이미 뗀 손가락 */ }
  clearTimeout(tap?.timer);
  tap = pointers.size === 1 ? { x: e.clientX, y: e.clientY, ev } : null;
  if (tap) {
    tap.timer = setTimeout(() => {
      tap = null;
      focusAt(...within(e), true);
    }, HOLD);
  }
  if (pointers.size === 2) pinch = { start: spread(), zoom };
});
preview.addEventListener('pointermove', (e) => {
  if (!pointers.has(e.pointerId)) return;
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (pinch && pointers.size === 2) setZoom(pinch.zoom * (spread() / pinch.start));
  if (!tap) return;
  const r = preview.getBoundingClientRect();
  if (Math.hypot(e.clientX - tap.x, e.clientY - tap.y) >= r.width * 0.03) {
    clearTimeout(tap.timer);
    // 초점을 맞춘 뒤 위아래로 밀면 노출이 바뀐다
    tap.slid ||= !$('tune').hidden ? 'ev' : 'none';
  }
  if (tap.slid === 'ev') {
    setEV(tap.ev + (tap.y - e.clientY) / r.width * 2 * EV_MAX);
    openTune(true);
  }
});
function endPointer(e) {
  if (!pointers.delete(e.pointerId)) return;
  if (pinch) {
    if (pointers.size < 2) {
      pinch = null;
      if (lens === 'ultra' && zoom >= 1) chooseZoom(zoom);
    }
  } else if (tap && e.type === 'pointerup') {
    if (!tap.slid) focusAt(...within(e));
  }
  clearTimeout(tap?.timer);
  tap = null;
}
preview.addEventListener('pointerup', endPointer);
preview.addEventListener('pointercancel', endPointer);
// 페이지 확대 막기. iOS Safari 는 viewport 의 user-scalable=no 를 따르지 않는다
for (const type of ['gesturestart', 'gesturechange', 'gestureend']) document.addEventListener(type, (e) => e.preventDefault(), { passive: false });
document.addEventListener('touchmove', (e) => { if (e.touches.length > 1 && e.cancelable) e.preventDefault(); }, { passive: false });
// 컴퓨터의 트랙패드로 벌리는 동작은 ctrl 을 누른 휠로 온다
$('viewer').addEventListener('wheel', (e) => { if (e.ctrlKey) e.preventDefault(); }, { passive: false });
// 길게 누를 때 뜨는 메뉴를 막는다. 보기 화면의 사진은 길게 눌러 저장할 수 있어야 한다
$('app').addEventListener('contextmenu', (e) => e.preventDefault());

/* ---------- 사진 ---------- */

// turn: 원본을 시계 방향으로 90도씩 돌리는 횟수. crop 은 돌린 뒤의 좌표이고 항상 가운데 크롭이다
function drawCrop(ctx, source, crop, w, h, flip, turn = 0) {
  ctx.setTransform(flip ? -1 : 1, 0, 0, 1, w / 2, h / 2);
  ctx.rotate(turn * Math.PI / 2);
  if (turn % 2) ctx.drawImage(source, crop.y, crop.x, crop.h, crop.w, -h / 2, -w / 2, h, w);
  else ctx.drawImage(source, crop.x, crop.y, crop.w, crop.h, -w / 2, -h / 2, w, h);
}

function cropToCanvas(source, crop, flip, turn = 0) {
  const { w, h } = outputSize(crop);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) throw new Error('메모리가 부족합니다');
  ctx.imageSmoothingQuality = 'high';
  drawCrop(ctx, source, crop, w, h, flip, turn);
  return canvas;
}

// iOS 는 캔버스 메모리를 늦게 돌려주므로 크기를 0 으로 만들어 바로 비운다
const release = (canvas) => { if (canvas) canvas.width = canvas.height = 0; };

const toJpeg = (canvas) => new Promise((resolve, reject) => {
  canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('사진을 만들지 못했습니다'))), 'image/jpeg', JPEG_QUALITY);
});

function makeThumb(source, w, h) {
  const c = document.createElement('canvas');
  c.width = c.height = THUMB_SIZE;
  const crop = coverCrop(w, h, 1);
  c.getContext('2d').drawImage(source, crop.x, crop.y, crop.w, crop.h, 0, 0, THUMB_SIZE, THUMB_SIZE);
  const url = c.toDataURL('image/jpeg', 0.8);
  release(c);
  return url;
}

async function decodeImage(blob) {
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return img; // <img> 는 EXIF 회전이 반영된 크기를 돌려준다
  } finally {
    URL.revokeObjectURL(url);
  }
}

// 두 그림이 같은 장면인지 견줄 작은 흑백 표본
function sample(source, crop, flip, turn) {
  const mid = document.createElement('canvas');
  const small = document.createElement('canvas');
  mid.width = mid.height = 384; // 한 번에 줄이면 계단 현상으로 값이 튄다
  small.width = small.height = 48;
  const midCtx = mid.getContext('2d', { alpha: false });
  midCtx.imageSmoothingQuality = 'high';
  drawCrop(midCtx, source, crop, 384, 384, flip, turn);
  const ctx = small.getContext('2d', { alpha: false, willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(mid, 0, 0, 48, 48);
  const { data } = ctx.getImageData(0, 0, 48, 48);
  release(mid);
  release(small);
  return Float32Array.from({ length: 48 * 48 }, (_, i) =>
    data[i * 4] * 0.3 + data[i * 4 + 1] * 0.59 + data[i * 4 + 2] * 0.11);
}

// iOS 의 takePhoto 는 비디오 프레임과 달리 기기 회전이 반영되지 않을 수 있고 화각이 같다는 보장도 없다.
// 그래서 누른 순간의 프레임(shown)과 견줘 방향을 찾고, 같은 장면일 때만 쓴다.
// 아니면 null 을 돌려주어 프레임을 저장하게 한다. 두 번 연속 안 맞으면 이번 스트림에서는 그만둔다.
async function sensorCanvas(view, shown) {
  const api = photoApi;
  if (!api) return null;
  try {
    const blob = await withTimeout(api.takePhoto(), settings.autoSave ? 2000 : 4000);
    const img = await decodeImage(blob);
    const w = img.naturalWidth;
    const h = img.naturalHeight;
    if (w * h >= view.w * view.h * 0.98) {
      const target = sample(shown, { x: 0, y: 0, w: shown.width, h: shown.height }, false, 0);
      const found = [0, 1, 2, 3]
        .map((turn) => (turn % 2 ? { turn, w: h, h: w } : { turn, w, h }))
        .filter((c) => Math.abs((c.w / c.h) / (view.w / view.h) - 1) < 0.02)
        .map((c) => {
          const crop = coverCrop(c.w, c.h, view.aspect, view.digital);
          return { crop, turn: c.turn, score: correlation(target, sample(img, crop, view.flip, c.turn)) };
        })
        .sort((a, b) => b.score - a.score);
      const [best, second] = found;
      if (best?.score > 0.9 && best.score - (second?.score ?? 0) > 0.02) {
        api.misses = 0;
        const info = await readExif(blob);
        if (view.digital > 1) delete info.FocalLengthIn35mmFilm; // 잘라 확대하면 화각이 달라진다
        return { canvas: cropToCanvas(img, best.crop, view.flip, best.turn), info };
      }
      api.misses = (api.misses || 0) + 1;
      if (best && api.misses < 2) return null;
    }
  } catch (err) {
    console.warn('takePhoto', err);
  }
  if (photoApi === api) photoApi = null;
  return null;
}

// 셔터 소리. 파일 없이 짧은 잡음 두 번으로 만들고, 무음 스위치를 따르며 듣던 음악은 끊지 않는다
let audio = null;
function wakeAudio() {
  if (!settings.sound || !window.AudioContext) return;
  try {
    if (navigator.audioSession) navigator.audioSession.type = 'ambient';
    audio ||= new AudioContext();
    if (audio.state !== 'running') audio.resume().catch(() => {});
  } catch { audio = null; }
}
function click(volume = 0.5, beats = [0, 0.07]) {
  navigator.vibrate?.(15);
  if (!settings.sound || audio?.state !== 'running') return;
  const length = Math.round(audio.sampleRate * 0.03);
  const noise = audio.createBuffer(1, length, audio.sampleRate);
  const data = noise.getChannelData(0);
  for (let i = 0; i < length; i++) data[i] = (Math.random() * 2 - 1) * volume * (1 - i / length) ** 6;
  for (const at of beats) {
    const source = audio.createBufferSource();
    source.buffer = noise;
    source.connect(audio.destination);
    source.start(audio.currentTime + at);
  }
}

// 게임 수평계가 고정되는 순간의 진동. iOS 18 부터의 Safari 는 진동 기능이 없는 대신 스위치가 바뀔 때 시스템이
// 진동을 내므로 숨긴 스위치의 라벨을 누른다. 숨겨져 있어 포커스와 화면 읽기에는 걸리지 않는다.
// iOS 26.5 부터는 직접 누르지 않은 스위치에는 진동이 안 날 수 있다. 그때는 화면의 LOCK 으로만 알린다
function lockBuzz() {
  if (document.hidden || !$('viewer').hidden) return;
  if ('switch' in HTMLInputElement.prototype) $('haptic').click();
  else if (navigator.userActivation?.hasBeenActive !== false) navigator.vibrate?.(30); // 누른 적이 없으면 브라우저가 막는다
}

// EXIF 에 적을 카메라 정보. 브라우저가 알려 주는 것만 쓴다. 아이폰은 기종까지는 알려 주지 않는다
function cameraInfo() {
  const name = track.label?.normalize('NFC').trim();
  return {
    ...(/^(iPhone|iPad)$/.test(navigator.platform) && { Make: 'Apple', Model: navigator.platform }),
    ...(name && { LensModel: name }),
  };
}

// 지금 프레임을 미리보기와 똑같이 잘라 담는다
function grab() {
  const view = {
    w: video.videoWidth, h: video.videoHeight, aspect: aspect(), digital, flip: mirrored && settings.mirrorSave,
  };
  const canvas = cropToCanvas(video, coverCrop(view.w, view.h, view.aspect, view.digital), view.flip);
  click();
  video.classList.remove('blink');
  void video.offsetWidth;
  video.classList.add('blink');
  return { view, canvas, info: cameraInfo() };
}

async function saveCanvas(canvas, date, info) {
  applyGain(canvas);
  const thumb = makeThumb(canvas, canvas.width, canvas.height);
  return addShot(await withExif(await toJpeg(canvas), date, info), thumb, date);
}

async function takePicture() {
  if (busy) return;
  if (!ready()) {
    toast('카메라를 준비하고 있습니다');
    return;
  }
  busy = true;
  const mine = adv;
  const light = flash === 'shot' || (flash === 'auto' && luma < DARK * 1.4);
  let canvas = null;
  let item = null;
  try {
    if (light && caps.torch) {
      adv.torch = true;
      await pushAdv();
      await sleep(400); // 노출이 맞을 시간
    } else if (light && mirrored) {
      $('screenLight').hidden = false;
      await sleep(600);
    } else if (advRun) {
      await withTimeout(advRun, 1000).catch(() => {}); // 진행 중인 줌이 끝난 뒤 찍는다
    }
    if (!ready()) throw new Error('카메라가 꺼졌습니다');

    const date = new Date();
    // 누른 순간의 프레임을 먼저 잡아 두고, 더 큰 센서 사진이 있으면 바꾼다
    const shown = grab();
    canvas = shown.canvas;
    const better = await sensorCanvas(shown.view, canvas);
    if (better) {
      release(canvas);
      canvas = better.canvas;
    }
    // 노출 같은 촬영 값은 센서 사진을 저장할 때만 그 사진의 것을 옮긴다
    item = await saveCanvas(canvas, date, { ...shown.info, ...better?.info });
  } catch (err) {
    console.error(err);
    toast(`촬영 실패: ${err.message}`);
  } finally {
    release(canvas);
    $('screenLight').hidden = true;
    if (light && caps.torch && mine === adv) {
      adv.torch = false;
      pushAdv();
    }
    busy = false;
  }
  if (item) await autoSave([item]);
}

const shutterText = (text) => { $('btnShutter').firstElementChild.textContent = text; };

/* ---------- 타이머 ---------- */

let countdown = 0;
function cancelCountdown() {
  clearInterval(countdown);
  countdown = 0;
  if (!burst) shutterText('');
}
function startCountdown() {
  let left = timer;
  const tick = () => {
    if (left) {
      shutterText(left);
      click(0.15, [0]);
    } else {
      cancelCountdown();
      takePicture();
    }
    left--;
  };
  countdown = setInterval(tick, 1000);
  tick();
}

/* ---------- 연속 촬영 ---------- */

// 셔터를 누르고 있는 동안 화면의 프레임을 이어서 담고, 손을 떼면 한꺼번에 저장한다
let burst = null; // { going }
async function takeBurst() {
  if (busy || countdown || !ready()) return;
  busy = true;
  const me = burst = { going: true };
  const items = [];
  try {
    while (me.going && ready() && items.length < BURST_MAX) {
      const started = performance.now();
      const { canvas, info } = grab();
      try {
        items.push(await saveCanvas(canvas, new Date(), info));
      } finally {
        release(canvas);
      }
      shutterText(items.length);
      await sleep(Math.max(0, BURST_GAP - (performance.now() - started)));
    }
    while (me.going) await sleep(50); // 저장 창은 손을 떼는 동작이 있어야 열린다
  } catch (err) {
    console.error(err);
    toast(`촬영 실패: ${err.message}`);
  } finally {
    burst = null;
    busy = false;
    shutterText('');
  }
  if (items.length) await autoSave(items);
}

/* ---------- 촬영 목록과 저장 ---------- */

let shots = []; // 오래된 것부터
let trash = []; // 휴지통. 먼저 넣은 것부터
const fresh = new Set(); // 막 찍어서 곧 자동 저장 창에 넘길 것
const unstored = new Set(); // 아직 보관되지 않아 새로고침하면 사라지는 것
const unkept = new Set(); // 그 가운데 보관에 실패한 것. 공간이 생기면 다시 해 본다

// 저장 창은 셔터를 누른 뒤 몇 초 안에만 열 수 있으므로 보관이 끝나기를 기다리지 않고 돌려준다
function addShot(blob, thumb, date) {
  const last = Math.max(shots.at(-1)?.id || 0, ...trash.map((s) => s.id));
  const item = {
    id: Math.max(date.getTime(), last + 1),
    name: `IMG_${stamp(date)}_${String(date.getMilliseconds()).padStart(3, '0')}.jpg`,
    type: blob.type,
    time: date.getTime(),
    size: blob.size,
    blob, // 보관이 끝나면 비우고, 필요할 때 보관함에서 꺼낸다
    thumb,
    downloaded: false, // 내려받기는 끝났는지 알 수 없어 지우지 않고 표시만 한다
    trashed: 0, // 휴지통에 넣은 시각
  };
  shots.push(item);
  fresh.add(item);
  unstored.add(item);
  renderThumb();
  keep(item);
  return item;
}

async function keep(item) {
  let sent = { ...item }; // 보관함에 실제로 들어가는 값
  try {
    await store.put(sent);
    // 보관하는 사이에 휴지통을 드나들었으면 표시를 맞춘다. 맞추는 사이에 또 바뀌어도 따라간다
    while (item.trashed !== sent.trashed) {
      sent = { trashed: item.trashed };
      await store.update(item.id, sent);
    }
    unstored.delete(item);
    unkept.delete(item);
    lighten(item);
  } catch (err) {
    console.warn('보관 실패', err);
    if (shots.includes(item) || trash.includes(item)) unkept.add(item);
    toast('임시 보관 공간이 부족합니다. 앱을 닫기 전에 지금 저장하세요.', 6000);
  }
  checkStorage();
}

// 수백 장이 메모리에 쌓이지 않게 보관이 끝난 사진은 놓아준다
function lighten(item) {
  if (!fresh.has(item) && !unstored.has(item)) item.blob = null;
}

let full = false;
async function checkStorage() {
  const { usage = 0, quota = 0 } = await navigator.storage?.estimate?.().catch(() => null) || {};
  const was = full;
  full = unkept.size > 0 || (quota > 0 && (usage / quota > FULL || quota - usage < LOW));
  $('badge').classList.toggle('full', full);
  $('vFull').hidden = !full;
  if (full && !was && !unkept.size) toast('저장 공간이 거의 찼습니다. 왼쪽 아래 사진을 눌러 전체 저장하세요.', 6000);
}

const unsaved = () => shots.filter((s) => !s.downloaded);

function renderThumb() {
  const last = shots.at(-1);
  const img = $('btnThumb').querySelector('img');
  if (last) img.src = last.thumb;
  else img.removeAttribute('src');
  img.hidden = !last;
  const n = unsaved().length;
  $('badge').textContent = n > 999 ? '999+' : n;
  $('badge').hidden = !n;
  $('btnThumb').disabled = !last && !trash.length;
  $('btnThumb').querySelector('svg').toggleAttribute('hidden', !!last || !trash.length);
  $('btnThumb').setAttribute('aria-label', !last && trash.length ? '휴지통 보기' : n ? `최근 촬영 보기, 저장 안 한 항목 ${n}개` : '최근 촬영 보기');
}

const toFile = (s, blob = s.blob) => new File([blob], s.name, { type: s.type, lastModified: s.time });

function canShare(files) {
  try {
    return !!navigator.share && !!navigator.canShare?.({ files });
  } catch {
    return false;
  }
}

// 공유할 파일을 만든다. 보관함에서 사라진 사진의 자리는 undefined
async function filesOf(items) {
  const away = items.filter((s) => !s.blob);
  const files = new Map(items.filter((s) => s.blob).map((s) => [s, toFile(s)]));
  const found = away.length ? await store.blobs(away.map((s) => s.id)) : [];
  away.forEach((s, i) => { if (found[i]) files.set(s, toFile(s, found[i])); });
  return items.map((s) => files.get(s));
}

// 한 번에 공유할 수 있는 앞쪽 파일의 수. 한 장도 안 되면 0
function shareable(files) {
  let n = files.length;
  while (n > 1 && !canShare(files.slice(0, n))) n = Math.ceil(n / 2);
  return n && canShare(files.slice(0, n)) ? n : 0;
}

// 설정을 켜 두었으면 찍자마자 저장 창을 연다. 셔터를 누른 동작이 아직 유효한 동안이라 따로 누르지 않아도 된다
let warned = false;
async function autoSave(items) {
  items = items.filter((s) => s.blob);
  const files = settings.autoSave ? items.map((s) => toFile(s)) : [];
  for (const s of items) {
    fresh.delete(s);
    lighten(s);
  }
  if (!files.length) return;
  await level.settled(); // 셔터가 첫 탭이면 방향 센서를 묻는 창이 먼저 떠 있다
  if (document.hidden) return;
  const n = shareable(files);
  if (n) {
    if (await share(files.slice(0, n), '왼쪽 아래 사진을 눌러 저장하세요') === 'saved') discard(items.slice(0, n));
  } else if (!warned) {
    warned = true;
    toast('이 브라우저는 저장 창을 열 수 없습니다. 왼쪽 아래 사진을 눌러 저장하세요.');
  }
}

// 주의: navigator.share 는 누른 순간에 바로 불러야 하므로 파일을 미리 만들어 넘기고, 그 앞에 await 를 두지 않는다.
// 저장을 마치면 saved, 취소하면 kept, 실패하면 failed
async function share(files, message) {
  try {
    await navigator.share({ files });
    return 'saved';
  } catch (err) {
    if (err.name === 'AbortError') return 'kept';
    console.warn('share', err);
    if (err.name === 'InvalidStateError') {
      toast('공유 창이 이미 열려 있습니다');
      return 'kept';
    }
    toast(message || `공유 창을 열지 못했습니다: ${err.message}`, 6000);
    return 'failed';
  } finally {
    reviveCamera();
  }
}

// 공유 창이 없는 브라우저. 여러 파일을 한꺼번에 내려받으면 막히므로 하나씩 처리한다
function download(item, file) {
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url;
  a.download = file.name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  if (isIOS) {
    // 내려받기로는 사진 앱에 들어가지 않으므로 저장한 것으로 치지 않는다
    toast('공유 창을 쓸 수 없습니다. 사진을 길게 눌러 사진 앱에 저장하세요.', 6000);
    return;
  }
  item.downloaded = true;
  renderThumb();
  if (!$('viewer').hidden) renderViewer();
  store.update(item.id, { downloaded: true }).catch((err) => console.warn('보관 상태 갱신 실패', err));
}

// iOS 는 공유 창이 떠 있는 동안 카메라를 멈추기도 한다. 닫은 뒤에도 멈춰 있으면 다시 연다
async function reviveCamera() {
  await sleep(1000);
  if (stream && track.muted && !document.hidden && !busy) restart();
}

// 목록에서 뺀다. 보고 있던 사진이 빠지면 그 자리에 온 사진을 본다
function leave(batch) {
  const gone = new Set(batch);
  const before = shots.slice(0, Math.max(0, shots.indexOf(viewing))).filter((s) => !gone.has(s)).length;
  shots = shots.filter((s) => !gone.has(s));
  if (gone.has(viewing)) viewing = shots[Math.min(before, shots.length - 1)];
}

// 목록과 휴지통과 보관함에서 지운다. 남은 것이 없으면 보기 화면을 닫는다
function discard(batch, remove = store.remove) {
  const gone = new Set(batch);
  leave(batch);
  trash = trash.filter((s) => !gone.has(s));
  for (const s of batch) {
    unstored.delete(s);
    unkept.delete(s);
  }
  renderThumb();
  if (!$('viewer').hidden) renderViewer();
  forget(batch, remove);
}

async function forget(batch, remove = store.remove) {
  if (!batch.length) return;
  await remove(batch.map((s) => s.id)).catch((err) => console.warn('삭제 실패', err));
  for (const s of unkept) keep(s);
  checkStorage();
}

/* ---------- 전체 저장 ---------- */

// 사진이 많으면 묶음으로 나눈다. 누르는 순간 바로 공유할 수 있게 다음 묶음의 파일을 미리 준비해 둔다
let next = null; // { items, files, share: 공유할 수 있는지 }
let nextKey = ''; // next 를 만들었거나 만들고 있는 묶음
let limit = SHARE_BATCH;
let done = 0; // 보기 화면을 연 뒤 저장한 묶음 수

function cut(items) {
  const parts = [];
  let bytes = Infinity;
  for (const s of items) {
    if (bytes + s.size > SHARE_BYTES || parts.at(-1).length >= limit) {
      parts.push([]);
      bytes = 0;
    }
    parts.at(-1).push(s);
    bytes += s.size;
  }
  return parts;
}

function renderSaveAll() {
  const items = unsaved();
  const parts = cut(items);
  const split = done + parts.length > 1 && next?.share !== false;
  const label = `${done + 1}/${done + parts.length}`;
  const button = $('vSaveAll');
  button.hidden = items.length < 2 && !(done && items.length);
  button.textContent = done && split ? `다음 묶음 저장 (${label})` : `전체 저장 (${items.length})`;
  button.disabled = !next;
  $('vPart').hidden = button.hidden || !split;
  $('vPart').textContent = `${items.length}장을 나눠 저장합니다. 이번 묶음 ${parts[0]?.length}장 (${label})`;
  if (!button.hidden) prepare(parts[0]);
}

async function prepare(items) {
  const key = items.map((s) => s.id).join();
  if (key === nextKey) return;
  nextKey = key;
  next = null;
  $('vSaveAll').disabled = true;
  let files;
  try {
    files = await filesOf(items);
  } catch (err) {
    if (key !== nextKey) return;
    console.warn('사진 읽기 실패', err);
    toast('사진을 읽지 못했습니다. 다시 눌러 주세요.');
    next = { items, files: null }; // 누르면 다시 준비한다
    $('vSaveAll').disabled = false;
    return;
  }
  if (key !== nextKey) return; // 기다리는 사이에 목록이 바뀌었다
  const lost = items.filter((s, i) => !files[i]);
  if (lost.length) {
    discard(lost); // 다른 창에서 이미 저장하거나 지운 것
    return;
  }
  const n = shareable(files);
  next = { items: items.slice(0, n || 1), files: files.slice(0, n || 1), share: n > 0 };
  if (n && n < items.length) {
    limit = n;
    nextKey = next.items.map((s) => s.id).join();
  }
  renderSaveAll();
}

function resetBatch() {
  next = null;
  nextKey = '';
}

$('vSaveAll').addEventListener('click', async () => {
  if (!next) return;
  const { items, files } = next;
  if (!files) {
    resetBatch();
    renderSaveAll();
    return;
  }
  if (!next.share) {
    download(items[0], files[0]);
    return;
  }
  const result = await share(files, '저장하지 못했습니다. 사진은 그대로 있습니다. 다시 눌러 주세요.');
  if (result === 'saved') {
    done++;
    discard(items);
  } else if (result === 'failed') {
    limit = Math.ceil(items.length / 2); // 너무 커서 실패했을 수 있으므로 더 작은 묶음으로 다시 한다
    resetBatch();
    if (!$('viewer').hidden) renderSaveAll();
  }
});

/* ---------- 보기 화면 ---------- */

let viewing = null;
let viewUrl = '';
let viewShown = null;
let viewFile = null; // 보고 있는 사진의 파일. 누르는 순간 바로 공유할 수 있게 들고 있다

function renderViewer() {
  if (!shots.includes(viewing)) viewing = shots.at(-1);
  if (!viewing && !trash.length) {
    closeViewer();
    return;
  }
  renderTrash();
  // 마지막 사진을 휴지통에 넣었으면 되돌리거나 휴지통을 열 수 있게 빈 화면을 남긴다
  $('viewer').classList.toggle('empty', !viewing);
  $('vEmpty').hidden = !!viewing;
  if (!viewing) {
    clearMedia();
    $('vInfo').textContent = '';
    renderSaveAll();
    return;
  }
  const i = shots.indexOf(viewing);
  if (viewShown !== viewing) showMedia(viewing);
  $('vInfo').textContent = `${i + 1} / ${shots.length} (${viewing.downloaded ? '내려받음' : '저장 전'})`;
  $('vPrev').disabled = i === 0;
  $('vNext').disabled = i === shots.length - 1;
  renderSaveAll();
}

async function showMedia(s) {
  clearMedia();
  viewShown = s;
  $('vSave').disabled = true;
  let file;
  try {
    [file] = await filesOf([s]);
  } catch (err) {
    console.warn('사진 읽기 실패', err);
    if (viewShown !== s) return;
    viewShown = null; // 다음에 그릴 때 다시 읽는다
    toast('사진을 읽지 못했습니다. 닫았다가 다시 열어 주세요.');
    return;
  }
  if (viewShown !== s) return;
  if (!file) {
    discard([s]);
    return;
  }
  viewFile = file;
  $('vSave').disabled = false;
  viewUrl = URL.createObjectURL(file);
  const isVideo = s.type.startsWith('video/'); // 예전 판에서 찍어 아직 저장하지 않은 것
  const el = document.createElement(isVideo ? 'video' : 'img');
  if (isVideo) {
    el.controls = true;
    el.playsInline = true;
    el.setAttribute('playsinline', '');
    el.preload = 'metadata';
    el.poster = s.thumb;
  } else {
    el.alt = '촬영한 사진';
    el.draggable = false; // 컴퓨터에서 쓸어 올릴 때 그림이 끌려 나오지 않게 한다
  }
  el.src = viewUrl;
  $('viewerMedia').append(el);
}

// .gone 은 날아가거나 밀려 나가는 중인 사진, .peek 은 옆으로 쓰는 동안 보이는 옆 사진
const mediaShown = () => $('viewerMedia').querySelector(':scope > :not(.gone):not(.peek)');

function dropMedia(el, url) {
  if (el?.tagName === 'VIDEO') {
    el.pause();
    el.removeAttribute('src');
    el.load();
  }
  el?.remove();
  if (url) URL.revokeObjectURL(url);
}

function clearMedia() {
  dropPeeks();
  resetLook();
  dropMedia(mediaShown(), viewUrl);
  viewUrl = '';
  viewFile = null;
  viewShown = null;
}

function closeViewer() {
  clearMedia();
  resetBatch();
  hideUndo();
  showTrash(false);
  viewing = null;
  $('viewer').hidden = true;
  if (stream && track.muted) restart(); // 동영상 재생이 카메라를 멈춘 경우
}

/* 사진 확대 */

let look = { s: 1, x: 0, y: 0 }; // 배율과, 사진 가운데가 보기 영역 가운데에서 옮겨진 거리(px)

// 사진이 영역보다 커진 만큼만 옮길 수 있게 해서 가장자리 밖이 보이지 않는다. 영역보다 작은 쪽은 가운데에 둔다
function setLook(el, s, x, y, ease = false) {
  const box = $('viewerMedia');
  const { width, height } = box.getBoundingClientRect();
  const fit = Math.min(width / el.naturalWidth, height / el.naturalHeight);
  s = clamp(s, 1, VIEW_MAX);
  const maxX = Math.max(0, (el.naturalWidth * fit * s - width) / 2);
  const maxY = Math.max(0, (el.naturalHeight * fit * s - height) / 2);
  look = { s, x: clamp(x, -maxX, maxX), y: clamp(y, -maxY, maxY) };
  const from = ease && getComputedStyle(el).transform;
  const to = s > 1 ? `translate(${look.x}px, ${look.y}px) scale(${s})` : '';
  el.style.transform = to;
  if (s > 1) box.classList.add('zoomed');
  // 다 줄어든 뒤에 자르기를 푼다. 먼저 풀면 줄어드는 사진이 버튼을 덮는다
  const unclip = () => { if (look.s === 1) box.classList.remove('zoomed'); };
  if (ease) el.animate([{ transform: from }, { transform: to || 'none' }], slideTiming()).finished.catch(() => {}).then(unclip);
  else unclip();
}

function resetLook() {
  look = { s: 1, x: 0, y: 0 };
  $('viewerMedia').classList.remove('zoomed');
}

const canZoom = (el) => el?.tagName === 'IMG' && el.naturalWidth > 0;

// 보기 영역의 가운데에서 잰 자리
function fromCenter(x, y) {
  const r = $('viewerMedia').getBoundingClientRect();
  return [x - (r.left + r.right) / 2, y - (r.top + r.bottom) / 2];
}

// 두 번 누르기: 누른 지점이 그 자리에 남게 확대하고, 확대되어 있으면 맞춤 크기로 돌아간다
function toggleLook(el, clientX, clientY) {
  const [x, y] = fromCenter(clientX, clientY);
  if (look.s > 1) setLook(el, 1, 0, 0, true);
  else setLook(el, VIEW_TAP, x * (1 - VIEW_TAP), y * (1 - VIEW_TAP), true);
}

// 화면을 돌리거나 아래 버튼이 늘어 영역이 바뀌면 이동 범위를 다시 맞춘다
new ResizeObserver(() => { if (look.s > 1 && canZoom(mediaShown())) setLook(mediaShown(), look.s, look.x, look.y); }).observe($('viewerMedia'));

function step(d) {
  viewing = shots[clamp(shots.indexOf(viewing) + d, 0, shots.length - 1)];
  renderViewer();
}

/* 옆으로 쓸어 넘길 때 함께 움직이는 옆 사진 */

let peeks = []; // { s, d: 이전 -1 다음 1, el, url, file }
const pageWidth = () => $('viewerMedia').clientWidth + PAGE_GAP;
const slideTiming = () => ({ duration: matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 240, easing: 'cubic-bezier(.2, .8, .2, 1)' });

// 작은 그림을 먼저 보이고 파일을 읽으면 바꾼다. 넘긴 뒤에는 이 그림이 그대로 보는 사진이 된다
function addPeek(d) {
  const s = shots[shots.indexOf(viewing) + d];
  if (!s) return;
  const el = document.createElement('img');
  el.className = 'peek';
  el.alt = '';
  el.draggable = false;
  el.src = s.thumb;
  el.style.transform = `translateX(${d * pageWidth()}px)`;
  const peek = { s, d, el, url: '', file: null };
  peeks.push(peek);
  $('viewerMedia').append(el);
  if (s.type.startsWith('video/')) return; // 동영상은 넘긴 뒤에 읽는다
  const shown = () => viewShown === s && el === mediaShown(); // 이미 넘겨서 보고 있는 사진이 되었는지
  // 읽지 못한 사진은 작은 그림만 보인 채 넘어가지 않게 옆에서 치운다
  const unpeek = () => {
    if (!peeks.includes(peek)) return;
    peeks = peeks.filter((p) => p !== peek);
    dropMedia(el);
  };
  filesOf([s]).then(([file]) => {
    if (!shown() && !peeks.includes(peek)) return;
    if (!file) {
      unpeek();
      discard([s]); // 보관함에서 사라진 사진
      return;
    }
    peek.file = file;
    peek.url = URL.createObjectURL(file);
    el.src = peek.url;
    if (!shown()) return;
    viewFile = file;
    viewUrl = peek.url;
    $('vSave').disabled = false;
  }, (err) => {
    console.warn('사진 읽기 실패', err);
    if (!shown()) {
      unpeek();
      return;
    }
    clearMedia(); // 평소처럼 다시 읽는다
    renderViewer();
  });
}

function dropPeeks(list = peeks) {
  if (list === peeks) peeks = [];
  for (const p of list) dropMedia(p.el, p.url);
}

function placePages(el, dx) {
  el.style.transform = `translateX(${dx}px)`;
  for (const p of peeks) p.el.style.transform = `translateX(${p.d * pageWidth() + dx}px)`;
}

// 놓은 자리(dx)에서 옆 사진으로 넘어간다. 번호와 버튼은 바로 바뀌고 그림만 마저 미끄러진다
function slideTo(peek, dx) {
  const { s, d, el } = peek;
  const w = pageWidth();
  const old = mediaShown();
  const oldUrl = viewUrl;
  old.classList.add('gone');
  if (old.tagName === 'VIDEO') old.pause();
  old.animate([{ transform: `translateX(${dx}px)` }, { transform: `translateX(${-d * w}px)` }], { ...slideTiming(), fill: 'forwards' })
    .finished.catch(() => {}).then(() => dropMedia(old, oldUrl));
  peeks = peeks.filter((p) => p !== peek);
  dropPeeks();
  viewing = s;
  if (s.type.startsWith('video/')) {
    // 작은 그림이 밀려 들어온 자리에 동영상을 띄운다
    viewUrl = '';
    viewFile = null;
    viewShown = null;
    el.classList.replace('peek', 'gone');
    el.animate([{ transform: `translateX(${d * w + dx}px)` }, { transform: 'none' }], { ...slideTiming(), fill: 'forwards' })
      .finished.catch(() => {}).then(() => el.remove());
    renderViewer();
    return;
  }
  el.classList.remove('peek');
  el.alt = '촬영한 사진';
  el.style.transform = '';
  el.animate([{ transform: `translateX(${d * w + dx}px)` }, { transform: 'none' }], slideTiming());
  viewShown = s;
  viewFile = peek.file;
  viewUrl = peek.url;
  $('vSave').disabled = !peek.file;
  renderViewer();
}

// 넘기지 않고 제자리로 돌아간다
function slideBack(el, dx) {
  const w = pageWidth();
  const list = peeks;
  peeks = [];
  el.animate([{ transform: `translateX(${dx}px)` }, { transform: 'none' }], slideTiming());
  Promise.all(list.map((p) => {
    p.el.style.transform = `translateX(${p.d * w}px)`;
    return p.el.animate([{ transform: `translateX(${p.d * w + dx}px)` }, { transform: `translateX(${p.d * w}px)` }], slideTiming()).finished.catch(() => {});
  })).then(() => dropPeeks(list));
}

$('btnThumb').addEventListener('click', () => {
  viewing = shots.at(-1);
  limit = SHARE_BATCH;
  done = 0;
  $('viewer').hidden = false;
  checkStorage();
  renderViewer();
  if (!shots.length) showTrash(true);
});
$('vClose').addEventListener('click', closeViewer);
$('vPrev').addEventListener('click', () => step(-1));
$('vNext').addEventListener('click', () => step(1));
$('vSave').addEventListener('click', async () => {
  const s = viewShown;
  if (!viewFile) return;
  if (!canShare([viewFile])) download(s, viewFile);
  else if (await share([viewFile]) === 'saved') discard([s]);
});
$('vDelete').addEventListener('click', () => toTrash());

/* ---------- 휴지통 ---------- */

// 보고 있는 사진을 위로 날려 보내고 휴지통에 넣는다. from: 쓸어 올린 만큼 이미 옮겨진 거리(px)
function toTrash(from = 0) {
  const item = viewing;
  if (!item || viewShown !== item) return;
  flyAway(from);
  leave([item]);
  item.trashed = Date.now();
  trash.push(item);
  // 아직 보관 중이면 보관이 끝날 때 keep 이 표시한다
  if (!unstored.has(item)) store.update(item.id, { trashed: item.trashed }).catch((err) => console.warn('휴지통 표시 실패', err));
  renderThumb();
  renderViewer();
  offerUndo(item);
}

// 사진은 떼어 내 따로 날리므로 그동안에도 다음 사진을 보고 누를 수 있다
function flyAway(from) {
  const el = mediaShown();
  if (!el) return;
  resetLook(); // 확대한 채로 지우면 맞춤 크기에서 날아간다
  for (const a of el.getAnimations()) a.cancel();
  el.style.transform = '';
  el.classList.add('gone');
  if (el.tagName === 'VIDEO') el.pause();
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const to = still ? from : -(el.getBoundingClientRect().bottom - from);
  el.animate([
    { transform: `translateY(${from}px)`, opacity: 1 },
    { transform: `translateY(${to}px) scale(${still ? 1 : 0.7})`, opacity: 0 },
  ], { duration: 320, easing: 'cubic-bezier(.3, 0, .7, 1)', fill: 'forwards' }).finished.catch(() => {}).then(() => el.remove());
}

// 복구했다고 보인 사진이 나중에 지워지지 않게 보관함의 표시를 먼저 지운다
async function restore(item) {
  if (!trash.includes(item)) return false;
  if (!unstored.has(item)) {
    try {
      await store.update(item.id, { trashed: 0 });
    } catch (err) {
      console.warn('복구 실패', err);
      toast('복구하지 못했습니다. 다시 눌러 주세요.');
      return false;
    }
    if (!trash.includes(item)) return false;
  }
  trash = trash.filter((s) => s !== item);
  item.trashed = 0;
  shots = [...shots, item].sort((a, b) => a.id - b.id);
  if (undoing === item) hideUndo();
  renderThumb();
  if (!$('viewer').hidden) renderViewer();
  return true;
}

let undoing = null; // 되돌릴 수 있는 마지막 사진
let undoTimer = 0;
function offerUndo(item) {
  undoing = item;
  $('undoBar').hidden = false;
  clearTimeout(undoTimer);
  undoTimer = setTimeout(hideUndo, UNDO);
}
function hideUndo() {
  clearTimeout(undoTimer);
  undoing = null;
  $('undoBar').hidden = true;
}
$('btnUndo').addEventListener('click', async () => {
  const item = undoing;
  if (!item || !await restore(item) || $('viewer').hidden) return;
  viewing = item;
  renderViewer();
});

// 넣은 지 하루가 지난 것을 지운다
function purgeTrash() {
  const before = Date.now() - TRASH_KEEP;
  const old = trash.filter((s) => s.trashed <= before);
  if (old.length) discard(old, (ids) => store.expire(ids, before));
  else if (!$('trash').hidden) renderTrash(); // 남은 시간
}
setInterval(purgeTrash, TRASH_CHECK);

function leftText(item) {
  const minutes = Math.max(1, Math.ceil((item.trashed + TRASH_KEEP - Date.now()) / 60_000));
  return minutes < 60 ? `${minutes}분 남음` : `${Math.min(24, Math.floor(minutes / 60))}시간 남음`;
}

function renderTrash() {
  $('vTrash').textContent = `휴지통 ${trash.length}`;
  if ($('trash').hidden) return;
  $('tTitle').textContent = `휴지통 (${trash.length})`;
  $('tClear').disabled = !trash.length;
  $('tEmpty').hidden = !!trash.length;
  const top = $('tList').scrollTop;
  $('tList').replaceChildren(...trash.toReversed().map((s) => {
    const li = document.createElement('li');
    const img = document.createElement('img');
    img.src = s.thumb;
    img.alt = '';
    const left = document.createElement('span');
    left.textContent = leftText(s);
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = '복구';
    button.addEventListener('click', () => restore(s));
    li.append(img, left, button);
    return li;
  }));
  $('tList').scrollTop = top;
}

function showTrash(open) {
  if ($('trash').hidden === !open) return;
  $('trash').hidden = !open;
  $('viewer').inert = open;
  if (open) {
    hideUndo();
    purgeTrash();
    renderTrash();
  } else $('tList').replaceChildren();
  $(open ? 'tClose' : 'vTrash').focus({ preventScroll: true });
}
$('vTrash').addEventListener('click', () => showTrash(true));
$('tClose').addEventListener('click', () => {
  showTrash(false);
  if (!shots.length) closeViewer();
});
$('tClear').addEventListener('click', () => {
  const items = [...trash];
  if (!confirm(`휴지통의 사진 ${items.length}장을 완전히 지울까요? 되돌릴 수 없습니다.`)) return;
  discard(items, (ids) => store.expire(ids, Infinity));
});

// 사진을 옆으로 쓸면 넘기고 위로 쓸어 올리면 휴지통에 넣는다. 처음 움직인 방향으로 축을 정해 손을 뗄 때까지 지킨다.
// 아래로 움직이기 시작했거나 손가락이 둘이거나 확대되어 있으면 어느 쪽으로도 보지 않는다
let swipe = null; // { id, x, y, el, axis: '' | 'x' | 'y', move: 축 방향으로 옮긴 거리, speed, at }
const fingers = new Map(); // 사진을 누르고 있는 손가락
// 확대하거나 옮기는 중 { el, s, gap: 두 손가락의 처음 배율과 거리 }. 손가락을 모두 뗄 때까지 남아서, 하나 남은 손가락이 넘기기나 휴지통으로 이어지지 않는다
let zooming = null;
let viewTap = null; // 움직이지 않고 누르고 있는 손가락 { id, x, y, at }
let lastTap = null; // 바로 전에 누른 것 { el, x, y, at }

// 두 손가락의 가운데(하나면 그 자리)와 거리
function grip() {
  const [a, b = a] = fingers.values();
  const [x, y] = fromCenter((a.x + b.x) / 2, (a.y + b.y) / 2);
  return { x, y, gap: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)) };
}
function startZoom(el) {
  for (const a of el.getAnimations()) a.finish(); // 돌아오던 움직임이 손가락을 가리지 않게 한다
  zooming = { el, s: look.s, gap: grip().gap };
}
function moveZoom(e) {
  const before = grip();
  fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  const { el } = zooming;
  if (el !== mediaShown() || !canZoom(el)) return;
  const now = grip();
  const s = fingers.size > 1 ? clamp(zooming.s * now.gap / zooming.gap, 1, VIEW_MAX) : look.s;
  // 손가락 사이에 있던 지점이 손가락을 따라온다
  setLook(el, s, now.x - (before.x - look.x) * s / look.s, now.y - (before.y - look.y) * s / look.s);
}

$('viewerMedia').addEventListener('pointerdown', (e) => {
  if (e.isPrimary) { // 첫 손가락이므로 전에 놓친 것이 있으면 지운다
    fingers.clear();
    zooming = null;
  }
  const again = !!swipe;
  if (again) endSwipe(false);
  const el = mediaShown();
  if (!el || e.button) return;
  fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  viewTap = fingers.size === 1 && canZoom(el) ? { id: e.pointerId, x: e.clientX, y: e.clientY, at: e.timeStamp } : null;
  if (!viewTap) lastTap = null;
  if (fingers.size > 1 || look.s > 1) {
    startZoom(el);
    if (canZoom(el)) $('viewerMedia').setPointerCapture(e.pointerId);
    return;
  }
  if (again || !e.isPrimary) return;
  swipe = { id: e.pointerId, x: e.clientX, y: e.clientY, el, axis: '', move: 0, speed: 0, at: e.timeStamp };
});
$('viewerMedia').addEventListener('pointermove', (e) => {
  if (e.pointerId === viewTap?.id && Math.hypot(e.clientX - viewTap.x, e.clientY - viewTap.y) >= 10) viewTap = lastTap = null;
  if (zooming && fingers.has(e.pointerId)) moveZoom(e);
  if (e.pointerId !== swipe?.id) return;
  const dx = e.clientX - swipe.x;
  const dy = e.clientY - swipe.y;
  if (!swipe.axis) {
    if (Math.hypot(dx, dy) < 10) return;
    const axis = Math.abs(dx) > Math.abs(dy) ? 'x' : dy < 0 && Math.abs(dx) <= Math.abs(dy) * 0.8 ? 'y' : '';
    if (!axis || swipe.el !== mediaShown()) {
      swipe = null;
      return;
    }
    swipe.axis = axis;
    $('viewerMedia').setPointerCapture(e.pointerId);
    if (axis === 'x') {
      addPeek(-1);
      addPeek(1);
    }
  }
  let move = dy;
  if (swipe.axis === 'x') {
    // 더 넘길 사진이 없는 쪽은 고무줄처럼 조금만 끌린다
    move = peeks.some((p) => p.d === (dx < 0 ? 1 : -1)) ? dx : dx / 3;
  }
  const ms = e.timeStamp - swipe.at;
  if (ms > 0) swipe.speed = swipe.speed * 0.4 + (move - swipe.move) / ms * 0.6;
  swipe.at = e.timeStamp;
  swipe.move = move;
  if (swipe.axis === 'x') placePages(swipe.el, move);
  else swipe.el.style.transform = `translateY(${Math.min(0, move)}px)`;
});
function endSwipe(done, now = 0) {
  const { el, axis, move, speed, at } = swipe;
  swipe = null;
  if (!axis) return;
  el.style.transform = '';
  if (el !== mediaShown()) { // 쓰는 사이에 다른 사진으로 바뀌었다
    dropPeeks();
    return;
  }
  const flick = now - at < 100; // 멈췄다 놓은 것은 튕긴 것이 아니다
  if (axis === 'x') {
    const d = move < 0 ? 1 : -1;
    const peek = peeks.find((p) => p.d === d && p.s === shots[shots.indexOf(viewing) + d]);
    const fast = flick && speed * -d > 0.5 && Math.abs(move) > 30;
    if (done && peek && (fast || Math.abs(move) > $('viewerMedia').clientWidth * 0.3)) slideTo(peek, move);
    else slideBack(el, move);
    return;
  }
  const fast = speed < -0.5 && move < -30 && flick;
  if (done && (fast || move < -$('viewerMedia').clientHeight * 0.22)) toTrash(move);
  else if (move < 0) el.animate([{ transform: `translateY(${move}px)` }, { transform: 'none' }], { duration: 200, easing: 'ease-out' });
}
function endFinger(e, done) {
  if (e.pointerId === swipe?.id) endSwipe(done, e.timeStamp);
  if (!fingers.delete(e.pointerId)) return;
  if (zooming && fingers.size) { // 남은 손가락으로 이어서 옮긴다
    zooming.s = look.s;
    zooming.gap = grip().gap;
  } else {
    // 거의 맞춤 크기면 마저 줄여서 다시 쓸어 넘길 수 있게 한다
    if (zooming && look.s > 1 && look.s < 1.05) setLook(mediaShown(), 1, 0, 0, true);
    zooming = null;
  }
  const tap = viewTap;
  viewTap = null;
  const el = mediaShown();
  if (!done || tap?.id !== e.pointerId || !canZoom(el) || e.timeStamp - tap.at > TAP_TIME) {
    lastTap = null;
    return;
  }
  const twice = lastTap?.el === el && tap.at - lastTap.at < TAP_TIME && Math.hypot(tap.x - lastTap.x, tap.y - lastTap.y) < TAP_NEAR;
  lastTap = twice ? null : { el, x: tap.x, y: tap.y, at: e.timeStamp };
  if (twice) toggleLook(el, tap.x, tap.y);
}
window.addEventListener('pointerup', (e) => endFinger(e, true));
window.addEventListener('pointercancel', (e) => endFinger(e, false));
// Safari 의 화면 가장자리 뒤로 가기가 사진 넘기기를 가로채지 않게 한다. 가장자리에서만 막아 사진을 길게 누르는 메뉴는 그대로 둔다
$('viewerMedia').addEventListener('touchstart', (e) => {
  const x = e.touches[0].clientX;
  if (e.touches.length === 1 && e.cancelable && e.target.tagName !== 'VIDEO' && (x < EDGE_GUARD || x > innerWidth - EDGE_GUARD)) e.preventDefault();
}, { passive: false });

/* ---------- 버튼 ---------- */

let holdTimer = 0;
let held = false; // 길게 눌러 연속으로 찍었거나 셔터를 옮겼으면 이어지는 click 은 무시한다
let press = null; // 셔터를 누른 손가락 { id, x, y }
const MOVE_HINT = '셔터를 좌우로 끌어 옮기세요. 손을 떼면 저장합니다.';

function startMove() {
  if (moving) return;
  if (root.classList.contains('side')) {
    toast('셔터 위치는 세로 화면에서 옮길 수 있습니다.');
    return;
  }
  moving = { id: null, grab: 0, x: shutterNow, from: shutterNow };
  root.classList.add('moving');
  navigator.vibrate?.(15);
  toast(MOVE_HINT, 60000);
}
function grabShutter(e) {
  const r = $('btnShutter').getBoundingClientRect();
  moving.id = e.pointerId;
  moving.grab = e.clientX - (r.left + r.right) / 2;
}
function endMove(save) {
  if (!moving) return;
  const moved = save && Math.abs(shutterNow - moving.from) > 0.001; // 옮기지 않았으면 저장할 것이 없다
  if (moved) {
    settings.shutterX = shutterNow;
    saveSettings();
  }
  moving = null;
  root.classList.remove('moving');
  toast(moved ? '셔터 위치를 저장했습니다.' : '셔터 위치 이동을 마쳤습니다.', 1500);
  render();
}

$('btnShutter').addEventListener('pointerdown', (e) => {
  held = false;
  wakeAudio();
  clearTimeout(holdTimer);
  if (moving) { // 설정의 "셔터 위치 이동"으로 들어온 경우. 누르자마자 끌 수 있다
    held = true;
    if (moving.id == null) grabShutter(e);
    return;
  }
  press = { id: e.pointerId, x: e.clientX, y: e.clientY };
  if (settings.holdBurst) {
    holdTimer = setTimeout(() => {
      if (busy || countdown || !ready()) return;
      held = true;
      takeBurst();
    }, 350);
  } else {
    holdTimer = setTimeout(() => {
      held = true; // 위치 이동 모드에 들어가면 손을 떼도 찍지 않는다
      startMove();
      if (moving) grabShutter(e);
    }, MOVE_HOLD);
  }
});
$('btnShutter').addEventListener('contextmenu', (e) => e.preventDefault());
window.addEventListener('pointermove', (e) => {
  if (moving && e.pointerId === moving.id) {
    const pad = getComputedStyle($('app'));
    const left = $('app').getBoundingClientRect().left + parseFloat(pad.paddingLeft);
    const innerW = $('app').clientWidth - parseFloat(pad.paddingLeft) - parseFloat(pad.paddingRight);
    moving.x = clamp((e.clientX - moving.grab - left) / innerW, 0, 1);
    layout();
  } else if (press && e.pointerId === press.id && !settings.holdBurst
    && Math.hypot(e.clientX - press.x, e.clientY - press.y) > MOVE_SLOP) {
    clearTimeout(holdTimer); // 움직였으면 위치 이동으로 치지 않는다
  }
});
for (const type of ['pointerup', 'pointercancel']) {
  window.addEventListener(type, (e) => {
    clearTimeout(holdTimer);
    press = null;
    if (burst) burst.going = false;
    if (moving && e.pointerId === moving.id) endMove(true);
  });
}
// 이동 모드에서 셔터가 아닌 곳을 누르면 옮기지 않고 마친다
window.addEventListener('pointerdown', (e) => {
  if (moving && moving.id == null && !$('btnShutter').contains(e.target)) endMove(false);
}, true);
$('btnShutter').addEventListener('click', () => {
  const skip = held;
  held = false;
  if (skip) return;
  wakeAudio();
  if (countdown) cancelCountdown();
  else if (timer && !busy && ready()) startCountdown();
  else takePicture();
});

$('btnFlip').addEventListener('click', () => {
  if (busy) return;
  facing = facing === 'environment' ? 'user' : 'environment';
  lens = 'main';
  zoom = 1;
  restart();
});

$('btnFlash').addEventListener('click', () => {
  if (busy) return;
  const order = flashModes();
  flash = order[(order.indexOf(flash) + 1) % order.length];
  if (caps.torch) {
    adv.torch = flash === 'torch';
    pushAdv();
  }
  render();
});
$('btnTimer').addEventListener('click', () => {
  timer = { 0: 3, 3: 10, 10: 0 }[timer];
  render();
});
$('btnExposure').addEventListener('click', () => {
  showSheet(false);
  openTune(true);
});

function toggle(id, change) {
  $(id).addEventListener('click', () => {
    change();
    saveSettings();
    render();
  });
}
toggle('btnGrid', () => { settings.grid = !settings.grid; });
toggle('btnMirror', () => { settings.mirrorSave = !settings.mirrorSave; });
toggle('btnOutside', () => { settings.outside = !settings.outside; });
toggle('btnSound', () => { settings.sound = !settings.sound; });
toggle('btnQR', () => {
  settings.qr = !settings.qr;
  if (!settings.qr) hideBanner('qr');
});
toggle('btnDark', () => {
  settings.darkHint = !settings.darkHint;
  if (!settings.darkHint) hideBanner('dark');
});
toggle('btnAuto', () => { settings.autoSave = !settings.autoSave; });
toggle('btnHold', () => { settings.holdBurst = !settings.holdBurst; });
// 연사를 켜 두어 길게 누르기를 쓸 수 없을 때에도 셔터를 옮길 수 있다
$('btnShutterMove').addEventListener('click', () => {
  showSheet(false);
  startMove();
});
$('btnShutterReset').addEventListener('click', () => {
  settings.shutterX = null;
  saveSettings();
  showSheet(false);
  render();
  toast('셔터 위치를 기본 자리로 되돌렸습니다.', 2000);
});
toggle('btnFaces', () => { settings.faces = !settings.faces; });
toggle('btnLevel', () => {
  settings.level = !settings.level;
  level.changed().then((ok) => {
    if (!ok && settings.level) toast('동작 및 방향 접근이 막혀 있어 수평을 쓸 수 없습니다. 앱을 완전히 닫았다가 다시 열어 수평을 껐다 켜세요.', 5000);
  });
});
toggle('btnGame', () => {
  settings.gameLevel = !settings.gameLevel;
  level.refresh();
});
// 고르면 바로 적용하고 저장한다
$('hudStyle').addEventListener('click', (e) => {
  const style = e.target.closest('button')?.dataset.hud;
  if (!style || style === settings.hudStyle) return;
  settings.hudStyle = style;
  saveSettings();
  render();
  level.refresh();
});
toggle('btnRatio', () => {
  const names = Object.keys(RATIOS);
  settings.ratio = names[(names.indexOf(settings.ratio) + 1) % names.length];
});

/* ---------- 설정 시트 ---------- */

function showSheet(open) {
  $('sheet').classList.toggle('open', open);
  $('sheetBack').hidden = !open;
  $('app').inert = open;
  $('btnMore').setAttribute('aria-expanded', open);
  (open ? $('sheet') : $('btnMore')).focus({ preventScroll: true });
}
$('btnMore').addEventListener('click', () => showSheet(true));
$('sheetBack').addEventListener('click', () => showSheet(false));
$('sheetClose').addEventListener('click', () => showSheet(false));
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && $('sheet').classList.contains('open')) showSheet(false);
});

// 아래로 쓸어내리면 닫는다. 쓸어내리기가 버튼 위에서 끝나도 그 버튼은 눌리지 않는다
let dragFrom = null;
let dragged = false;
$('sheet').addEventListener('pointerdown', (e) => {
  dragFrom = e.clientY;
  dragged = false;
});
$('sheet').addEventListener('pointermove', (e) => {
  // 시트가 길어져도 쓸어내릴 거리는 늘지 않게 한다
  if (dragFrom === null || e.clientY - dragFrom < Math.min($('sheet').offsetHeight * 0.1, $('sheet').offsetWidth * 0.1)) return;
  dragFrom = null;
  dragged = true;
  showSheet(false);
});
for (const type of ['pointerup', 'pointercancel']) window.addEventListener(type, () => { dragFrom = null; });
$('sheet').addEventListener('click', (e) => {
  if (dragged) e.stopPropagation();
  dragged = false;
}, true);

/* ---------- QR 코드와 어두움 안내 ---------- */

// 안내 자리에 한 번에 하나만 띄운다. 둘 다 있으면 QR 코드가 먼저다
let banner = null; // { kind, text, copy }
function showBanner(kind, text, button, href) {
  banner = { kind, copy: href ? null : text };
  $('bannerText').textContent = text;
  $('bannerGo').textContent = button;
  if (href) $('bannerGo').href = href;
  else $('bannerGo').removeAttribute('href');
  $('bannerGo').target = /^http/.test(href || '') ? '_blank' : '';
  $('banner').hidden = false;
  root.classList.add('bannered');
}
function hideBanner(kind = banner?.kind) {
  if (!banner || banner.kind !== kind) return;
  if (kind === 'dark') darkRest = performance.now() + DARK_REST;
  banner = null;
  $('banner').hidden = true;
  root.classList.remove('bannered');
}
$('bannerGo').addEventListener('click', () => {
  if (banner?.copy) {
    navigator.clipboard?.writeText(banner.copy)
      .then(() => toast('복사했습니다', 2000), () => toast('복사하지 못했습니다'));
  } else hideBanner();
});
$('bannerGo').addEventListener('keydown', (e) => { if (e.key === 'Enter' && banner?.copy) $('bannerGo').click(); });
$('bannerClose').addEventListener('click', () => {
  if (banner?.kind === 'qr') codeClosed = code;
  hideBanner();
});

let darkSince = 0;
let darkRest = 0; // 이 시각까지는 다시 띄우지 않는다
function onLight(value) {
  luma = value;
  const now = performance.now();
  if (value >= DARK) darkSince = 0;
  else darkSince ||= now;
  if (banner?.kind === 'dark') {
    if (value > DARK * 1.3) hideBanner();
  } else if (isIOS && settings.darkHint && !banner && darkSince && now - darkSince >= 1000 && now > darkRest) {
    showBanner('dark', '어두워요. 야간 모드는 기본 카메라에서', '기본 카메라 열기', STOCK_CAMERA);
  }
}

let code = '';
let codeAt = 0;
let codeClosed = ''; // 직접 닫은 코드는 화면에서 사라질 때까지 다시 띄우지 않는다
function onCode(text) {
  const now = performance.now();
  if (!text) {
    if (now - codeAt > 3000) {
      code = codeClosed = '';
      hideBanner('qr');
    }
    return;
  }
  codeAt = now;
  if (!settings.qr || (text === code && (banner?.kind === 'qr' || text === codeClosed))) return;
  code = text;
  const link = /^(https?|tel|mailto|sms):/i.test(text);
  hideBanner('dark');
  showBanner('qr', text, link ? '열기' : '복사', link ? text : null);
}

/* ---------- 시작과 복귀 ---------- */

// 회전하면 스트림 크기가 뒤늦게 바뀌므로 비디오 쪽 이벤트도 함께 본다
video.addEventListener('loadedmetadata', layout);
video.addEventListener('resize', layout);
window.addEventListener('resize', layout);
// iOS 는 다른 소리나 영상이 재생되면 미리보기를 멈추기도 한다
video.addEventListener('pause', () => {
  if (stream && !document.hidden) video.play().catch(() => {});
});
new ResizeObserver(layout).observe($('app'));
new ResizeObserver(layout).observe($('middle'));

screen.orientation?.addEventListener?.('change', layout);

document.addEventListener('visibilitychange', () => {
  if (burst) burst.going = false; // 누른 채 앱을 벗어나면 손을 뗀 것을 알 수 없다
  if (document.hidden) endMove(false);
  if (!document.hidden) {
    // 홈 화면 앱은 며칠씩 떠 있으므로 돌아올 때마다 새 버전을 확인하고, 받아 둔 것이 있으면 적용한다
    if (updated && !busy && !unstored.size && $('viewer').hidden) {
      location.reload();
      return;
    }
    worker?.update().catch(() => {});
    purgeTrash();
  }
  restart();
});
window.addEventListener('pageshow', (e) => { if (e.persisted) restart(); });

let worker = null;
let updated = false;
if ('serviceWorker' in navigator) {
  const hadWorker = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => { updated = hadWorker; });
  navigator.serviceWorker.register('./sw.js', { scope: './', updateViaCache: 'none' }).then((reg) => {
    worker = reg;
  }).catch((err) => console.warn('서비스 워커', err));
}
navigator.storage?.persist?.().catch(() => {});

store.loadAll().then((saved) => {
  // 불러오는 사이에 찍은 사진이 있을 수 있다
  const known = new Set([...shots, ...trash].map((s) => s.id));
  // v11 까지는 공유한 항목을 표시만 하고 남겨 두었다. 공유 창이 없는 브라우저에서는 그 표시가
  // 내려받기였으므로 지우지 않고 내려받음으로 바꿔 둔다
  const old = saved.filter((s) => s.shared);
  const sharing = canShare([new File([''], 'a.jpg', { type: 'image/jpeg' })]);
  if (!sharing) {
    for (const s of old) {
      s.shared = false;
      s.downloaded = true;
      store.update(s.id, { shared: false, downloaded: true }).catch((err) => console.warn('보관 상태 갱신 실패', err));
    }
  }
  const mine = saved.filter((s) => !s.shared && !known.has(s.id));
  shots = [...mine.filter((s) => !s.trashed), ...shots];
  trash = [...mine.filter((s) => s.trashed).sort((a, b) => a.trashed - b.trashed), ...trash];
  purgeTrash();
  renderThumb();
  if (!$('viewer').hidden) renderViewer();
  checkStorage();
  if (sharing) forget(old);
}).catch((err) => console.warn('보관함 열기 실패', err));

const level = startLevel({
  layer: $('level'),
  enabled: () => settings.level,
  game: () => settings.gameLevel,
  style: () => settings.hudStyle,
  front: () => mirrored,
  onLock: lockBuzz,
  hint: () => toast('화면을 한 번 누르고 허용하면 수평이 켜집니다', 6000),
});
// 안 보일 때와 사진을 만드는 동안에는 쉰다
const view = () => (ready() && !document.hidden && !busy && $('viewer').hidden ? { aspect: aspect(), digital, mirrored } : null);
startFaces({
  video,
  layer: $('faces'),
  view: () => (settings.faces ? view() : null),
  // 사진을 만드느라 검출을 쉬는 동안에는 조준경을 얼굴에 그대로 둔다
  onTarget: (face) => { if (face || !busy) level.aim(face); },
});
startScene({ video, view, wantCode: () => settings.qr, onLight, onCode });
render();
restart();
