import {
  RATIOS, clamp, coverCrop, outputSize, fitBox, boxToSource, stamp, clock, withExif, correlation,
} from './lib.js';
import * as store from './store.js';

const $ = (id) => document.getElementById(id);
const root = document.documentElement;
const video = $('video');
const preview = $('preview');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const withTimeout = (promise, ms) =>
  Promise.race([promise, sleep(ms).then(() => { throw new Error('시간 초과'); })]);

const JPEG_QUALITY = 0.95;
const VIDEO_MAX_SIDE = 1920;
const MAX_ZOOM = 10;
const DIGITAL_MAX = 5;
const KEEP_SHARED = 20; // 이미 저장(공유)한 항목은 최근 것만 남긴다
const SHARE_BATCH = 30;
const CONTROLS = 40; // 미리보기 아래 컨트롤(줌 칩 + 하단 바)의 전체 높이. styles.css 의 --c 단위
const COMPACT = 19; // 모든 컨트롤을 한 줄로 합쳤을 때의 높이
const COMPACT_LEFT = 58; // 그 한 줄에서 셔터 가운데의 왼쪽에 필요한 너비
const COMPACT_RIGHT = 41; // 오른쪽에 필요한 너비

const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent)
  || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const canRecord = typeof MediaRecorder !== 'undefined';

/* ---------- 설정 ---------- */

const SETTINGS_KEY = 'duo-camera-settings';
const settings = { ratio: '4:3', grid: false, mirrorSave: true, outside: true, autoShare: false };
try {
  Object.assign(settings, JSON.parse(localStorage.getItem(SETTINGS_KEY)));
} catch { /* 기본값 사용 */ }
if (!Object.hasOwn(RATIOS, settings.ratio)) settings.ratio = '4:3';

function saveSettings() {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch { /* 저장 공간이 막혀 있어도 촬영은 계속 */ }
}

/* ---------- 상태 ---------- */

let mode = 'photo';
let facing = 'environment';
let lens = 'main'; // main 광각 / ultra 초광각 / virtual 두 렌즈를 zoom 으로 오가는 가상 장치
let lenses = {}; // 후면 렌즈별 deviceId { main, ultra, virtual }
const failed = new Set(); // 이번에 열지 못한 deviceId
const unusable = new Set(); // zoom 으로 렌즈가 바뀌지 않는 가상 장치의 deviceId
let mainMinZoom = 1;
let zoom = 1; // 화면에 표시하는 배율
let digital = 1; // 그중 우리가 잘라서 만드는 배율
let flash = 'off'; // off | shot(촬영 순간) | torch(계속)
let mirrored = false;

let stream = null;
let track = null;
let caps = {};
let nativeZoom = null; // { min, max, unit }
let adv = {}; // 트랙에 걸어 둔 고급 제약 전체
let photoApi = null; // takePhoto 가 쓸모 있을 때만 ImageCapture
let busy = false;
let rec = null;

/* ---------- 안내 ---------- */

let toastTimer = 0;
const HINT = $('vHint').textContent;
// 안내는 + 버튼 줄에 나온다. 보기 화면이 그 위를 덮으므로 그쪽 안내 줄에도 같은 문구를 보인다
function toast(text, ms = 3500) {
  $('toast').textContent = $('vHint').textContent = text;
  $('toast').classList.add('show');
  $('vHint').classList.add('alert');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    $('toast').classList.remove('show');
    $('vHint').classList.remove('alert');
    $('vHint').textContent = HINT;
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
        '3. 동영상 소리는 같은 곳의 마이크도 허용하세요.',
        '4. 앱을 완전히 닫았다가 다시 여세요.',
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

// 미리보기와 저장이 함께 쓰는 비율. 녹화 중에는 시작할 때의 비율로 고정한다.
function aspect() {
  if (rec) return rec.aspect;
  const r = RATIOS[settings.ratio];
  return isPortrait() ? 1 / r : r;
}

// 물리 화면의 가로 가운데를 앱 안의 x 좌표로 돌려준다. 앞면 화면은 오른쪽 띠를 시스템 상태 열이 써서
// 앱이 물리 화면보다 좁다. 띠를 safe area 로 알려 주는 경우에는 앱 너비가 곧 물리 화면 너비다.
const FRONT_CENTER = 352 / 577; // 실제 앞면 화면에서 잰 물리 가운데 / 앱 너비
const OLD_PHONES = ['320x568', '375x667', '414x736']; // 앞면 화면과 비율이 비슷하지만 상태 열이 없다
function screenCenter(W, H, insetRight) {
  if (W > H || !(isIOS || matchMedia('(pointer: coarse)').matches)) return W / 2;
  const short = Math.min(screen.width, screen.height);
  const long = Math.max(screen.width, screen.height);
  // 띠가 너무 넓으면 상태 열이 아니라 화면을 나눠 쓰는 것이다
  if (short > W + 1) return W > short * 0.75 ? short / 2 : W / 2;
  // 화면 크기도 앱 크기로만 알려 주면 잰 비율을 쓴다
  const front = isIOS && !insetRight && long / short > 1.5 && long / short < 1.9 && !OLD_PHONES.includes(`${short}x${long}`);
  return front && Math.abs(short - W) <= 1 ? W * FRONT_CENTER : W / 2;
}

function layout() {
  const W = $('app').clientWidth;
  const H = $('app').clientHeight;
  if (!W || !H) return;
  const u = Math.min(Math.min(W, H), Math.max(W, H) / 2) / 100;
  // 4:3 미리보기가 화면 너비를 꽉 채우도록, 세로가 모자라면 미리보기를 좁히지 않고 컨트롤을 줄인다.
  // 15% 줄여도 모자라면 줌 칩, + 버튼, 셔터를 한 줄로 합친다
  const pad = getComputedStyle($('app'));
  const padLeft = parseFloat(pad.paddingLeft);
  const padRight = parseFloat(pad.paddingRight);
  const innerW = W - padLeft - padRight;
  const innerH = H - parseFloat(pad.paddingTop) - parseFloat(pad.paddingBottom);
  const shift = W > H ? 0 : screenCenter(W, H, padRight) - padLeft - innerW / 2;
  const room = innerH - innerW * RATIOS['4:3'];
  const compact = W <= H && room < CONTROLS * u * 0.85;
  let c = u;
  if (compact) c = clamp(Math.min(
    room / COMPACT, (innerW / 2 + shift) / COMPACT_LEFT, (innerW / 2 - shift) / COMPACT_RIGHT,
  ), u * 0.45, u);
  else if (W <= H) c = clamp(room / CONTROLS, u * 0.85, u);
  root.style.setProperty('--u', `${u}px`);
  root.style.setProperty('--c', `${c}px`);
  root.style.setProperty('--shift', `${shift}px`);
  root.classList.toggle('side', W > H);
  root.classList.toggle('compact', compact);
  if (compact !== ($('zoom').parentNode === $('bottom'))) {
    if (compact) $('bottom').append($('zoom'));
    else preview.after($('zoom'));
  }

  const mid = $('middle');
  // 줌 칩 띠의 두께. 세로로 세워도 같다. 한 줄 배치에서는 하단 바 안에 있어 자리를 차지하지 않는다
  const chips = compact ? 0 : Math.min($('zoom').offsetWidth, $('zoom').offsetHeight);
  let box = fitBox(aspect(), mid.clientWidth, mid.clientHeight - chips);
  // 가로 화면에서는 줌 칩을 미리보기 오른쪽에 세우는 편이 더 크면 그렇게 한다
  const beside = fitBox(aspect(), mid.clientWidth - chips, mid.clientHeight);
  const zoomSide = W > H && beside.w > box.w;
  if (zoomSide) box = beside;
  root.classList.toggle('zoom-side', zoomSide);
  preview.style.width = `${box.w}px`;
  preview.style.height = `${box.h}px`;
  // 1:1 처럼 위아래로 잘리는 비율은 그만큼 내려 프레임 밖이 양쪽에 보이게 한다
  const vh = video.videoHeight;
  const full = vh ? box.h * vh / coverCrop(video.videoWidth, vh, aspect()).h : box.h;
  const drop = settings.outside && W <= H ? Math.max(0, (Math.min(mid.clientHeight - chips, full) - box.h) / 2) : 0;
  preview.style.marginTop = `${drop}px`;
  placeVideo();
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

function render() {
  root.classList.toggle('video', mode === 'video');
  root.classList.toggle('recording', !!rec);

  const onOff = (on) => (on ? '켜짐' : '꺼짐');
  $('btnFlash').disabled = !caps.torch;
  const flashName = { off: '플래시', shot: '플래시 켬', torch: '손전등' }[flash];
  const lit = !!caps.torch && flash !== 'off';
  setLabel('btnFlash', flashName, lit, caps.torch ? `${flashName}${lit ? '' : ' 꺼짐'}` : '플래시, 이 카메라에서는 쓸 수 없음');
  setLabel('btnGrid', '격자', settings.grid, `격자 ${onOff(settings.grid)}`);
  setLabel('btnRatio', '비율', settings.ratio !== '4:3', `사진 비율 ${settings.ratio}`);
  setLabel('btnAuto', '자동 공유', settings.autoShare, `촬영 후 공유 창 자동 열기 ${onOff(settings.autoShare)}`);
  setSwitch('btnVideo', mode === 'video');
  setSwitch('btnMirror', settings.mirrorSave);
  setSwitch('btnOutside', settings.outside);
  $('btnVideo').disabled = !canRecord;
  $('btnRatio').querySelector('b').textContent = settings.ratio;
  // 시트를 닫아도 플래시가 켜진 것은 알 수 있게 한다
  $('btnMore').classList.toggle('on', lit);
  $('btnMore').setAttribute('aria-label', lit ? `카메라 설정, ${flashName}` : '카메라 설정');
  $('grid').hidden = !settings.grid;

  $('btnShutter').setAttribute('aria-label', mode === 'photo' ? '사진 촬영' : rec ? '녹화 정지' : '녹화 시작');
  $('btnFlip').disabled = !!rec;
  $('btnThumb').disabled = !!rec || !shots.length;
  $('recTime').hidden = !rec;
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
    await stopRecording();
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
  stream = track = photoApi = nativeZoom = null;
  caps = {};
  adv = {};
  if (old) stopTracks(old);
  video.srcObject = null;
}

function videoConstraints() {
  // iOS 는 가로 숫자로 요청해야 세로로 든 폰의 프레임을 세로로 돌려 준다. 세로 숫자로 바꾸지 말 것
  const size = mode === 'video'
    ? { width: { ideal: 1920 }, height: { ideal: 1440 }, frameRate: { ideal: 30 } }
    : { width: { ideal: 4032 }, height: { ideal: 3024 } };
  const id = lensId(lens);
  return id
    ? { deviceId: { exact: id }, ...size }
    : { facingMode: { ideal: facing }, ...size };
}

async function requestStream() {
  const gum = (c) => navigator.mediaDevices.getUserMedia(c);
  const wantAudio = mode === 'video';
  const attempts = [{ video: videoConstraints(), audio: wantAudio }];
  if (wantAudio) attempts.push({ video: videoConstraints(), audio: false });
  if (lens === 'main') attempts.push({ video: { facingMode: { ideal: facing } }, audio: false });

  let firstError = null;
  for (const c of attempts) {
    try {
      const s = await gum(c);
      if (wantAudio && !c.audio) toast('마이크를 쓸 수 없어 소리 없이 녹화합니다. 설정에서 마이크를 허용하세요.', 5000);
      return s;
    } catch (err) {
      firstError ||= err;
      // 카메라 자체가 거부된 사진 모드에서는 다시 묻지 않는다
      if (err.name === 'NotAllowedError' && !c.audio) throw err;
    }
  }
  throw firstError;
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
      if (lens !== 'virtual' || caps.zoom?.min < 0.75) break;
      unusable.add(id);
    }
    stopTracks(opened);
  }

  stream = opened;
  track = t;
  mirrored = (info.facingMode || facing) === 'user';
  openArea = (info.width || 0) * (info.height || 0);
  keepSize = false;
  zoomChecked = false;

  if (caps.zoom && caps.zoom.max > caps.zoom.min) {
    // 일부 안드로이드는 1배를 100 으로 보고한다
    // 초광각을 직접 열면 Safari 는 최소값을 0.5 로 보고하기도 한다. 어느 쪽이든 최소값이 그 렌즈의 원래 화각이다
    const unit = lens === 'ultra' || caps.zoom.min > 1 ? caps.zoom.min : 1;
    nativeZoom = { min: caps.zoom.min / unit, max: caps.zoom.max / unit, unit };
  }
  if (lens === 'main') mainMinZoom = nativeZoom?.min ?? 1;
  if (mode === 'photo' && 'ImageCapture' in window) {
    try {
      const api = new ImageCapture(t);
      if (api.takePhoto) photoApi = api;
    } catch { photoApi = null; }
  }
  if (flash === 'shot' && mode === 'video') flash = 'off';
  if (caps.torch && flash === 'torch') adv.torch = true;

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
        const { width, height } = videoConstraints();
        await t.applyConstraints({ ...(keepSize && { width, height }), advanced: [{ ...adv }] });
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
  if (lens === 'virtual' && !rec) {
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
  if (rec || lensFor(z) === lens) {
    setZoom(z);
  } else if (!busy) { // 촬영 중에 다른 렌즈로 흉내 내지 않는다
    zoom = z;
    restart();
  }
}

function renderZoom() {
  const wide = lensId('virtual') || lensId('ultra') ? 0.5 : mainMinZoom;
  const levels = [1, 2];
  // 녹화 중에는 렌즈를 바꿀 수 없으므로 지금 렌즈로 되는 배율만 보인다
  const lowest = rec ? zoomMin() : Math.min(wide, zoomMin());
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

$('zoom').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (b) chooseZoom(Number(b.dataset.zoom));
});

let focusTimer = 0;
function focusAt(u, v) {
  if (!ready()) return;
  const modes = caps.focusMode || [];
  const exposure = caps.exposureMode || [];
  const single = modes.includes('single-shot');
  if (!single && !exposure.includes('single-shot') && !caps.pointsOfInterest) return;

  const ring = $('focusRing');
  ring.style.left = `${u * 100}%`;
  ring.style.top = `${v * 100}%`;
  ring.classList.remove('show');
  void ring.offsetWidth; // 애니메이션 다시 시작
  ring.classList.add('show');

  const mine = adv;
  adv.pointsOfInterest = [boxToSource(u, v, video.videoWidth, video.videoHeight, aspect(), digital, mirrored)];
  if (single) adv.focusMode = 'single-shot';
  if (exposure.includes('single-shot')) adv.exposureMode = 'single-shot';
  pushAdv();
  clearTimeout(focusTimer);
  focusTimer = setTimeout(() => {
    if (mine !== adv) return;
    delete adv.pointsOfInterest;
    if (modes.includes('continuous')) adv.focusMode = 'continuous';
    if (exposure.includes('continuous')) adv.exposureMode = 'continuous';
    pushAdv();
  }, 5000);
}

/* ---------- 미리보기 손동작 ---------- */

const pointers = new Map();
let pinch = null;
let tap = null;

const spread = () => {
  const [a, b] = [...pointers.values()];
  return Math.hypot(a.x - b.x, a.y - b.y) || 1;
};

preview.addEventListener('pointerdown', (e) => {
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  try { preview.setPointerCapture(e.pointerId); } catch { /* 이미 뗀 손가락 */ }
  tap = pointers.size === 1 ? { x: e.clientX, y: e.clientY } : null;
  if (pointers.size === 2) pinch = { start: spread(), zoom };
});
preview.addEventListener('pointermove', (e) => {
  if (!pointers.has(e.pointerId)) return;
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (pinch && pointers.size === 2) setZoom(pinch.zoom * (spread() / pinch.start));
});
function endPointer(e) {
  if (!pointers.delete(e.pointerId)) return;
  if (pinch) {
    if (pointers.size < 2) {
      pinch = null;
      if (lens === 'ultra' && zoom >= 1) chooseZoom(zoom);
    }
  } else if (tap && e.type === 'pointerup') {
    const r = preview.getBoundingClientRect();
    if (Math.hypot(e.clientX - tap.x, e.clientY - tap.y) < r.width * 0.03) {
      focusAt((e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height);
    }
  }
  tap = null;
}
preview.addEventListener('pointerup', endPointer);
preview.addEventListener('pointercancel', endPointer);
// iOS Safari 의 페이지 확대 막기
document.addEventListener('gesturestart', (e) => e.preventDefault());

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
  c.width = c.height = 160;
  const crop = coverCrop(w, h, 1);
  c.getContext('2d').drawImage(source, crop.x, crop.y, crop.w, crop.h, 0, 0, 160, 160);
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
    const img = await decodeImage(await withTimeout(api.takePhoto(), 4000));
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
        return cropToCanvas(img, best.crop, view.flip, best.turn);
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

async function takePicture() {
  if (busy) return;
  if (!ready()) {
    toast('카메라를 준비하고 있습니다');
    return;
  }
  busy = true;
  const mine = adv;
  const light = flash === 'shot' && caps.torch;
  let canvas = null;
  let item = null;
  try {
    if (light) {
      adv.torch = true;
      await pushAdv();
      await sleep(400); // 노출이 맞을 시간
    } else if (advRun) {
      await withTimeout(advRun, 1000).catch(() => {}); // 진행 중인 줌이 끝난 뒤 찍는다
    }
    if (!ready()) throw new Error('카메라가 꺼졌습니다');

    const date = new Date();
    const view = {
      w: video.videoWidth, h: video.videoHeight, aspect: aspect(), digital, flip: mirrored && settings.mirrorSave,
    };
    // 누른 순간의 프레임을 먼저 잡아 두고, 더 큰 센서 사진이 있으면 바꾼다
    canvas = cropToCanvas(video, coverCrop(view.w, view.h, view.aspect, view.digital), view.flip);
    navigator.vibrate?.(15);
    video.classList.remove('blink');
    void video.offsetWidth;
    video.classList.add('blink');

    const better = await sensorCanvas(view, canvas);
    if (better) {
      release(canvas);
      canvas = better;
    }
    const thumb = makeThumb(canvas, canvas.width, canvas.height);
    const blob = await withExif(await toJpeg(canvas), date);
    item = await addShot(blob, thumb, date);
  } catch (err) {
    console.error(err);
    toast(`촬영 실패: ${err.message}`);
  } finally {
    release(canvas);
    if (light && mine === adv) {
      adv.torch = false;
      pushAdv();
    }
    busy = false;
  }
  if (item && settings.autoShare) await share([item], true);
}

/* ---------- 동영상 ---------- */

const pickMime = () => [
  'video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm',
].find((m) => MediaRecorder.isTypeSupported?.(m)) || '';

function startRecording() {
  if (rec || busy) return;
  if (!ready()) {
    toast('카메라를 준비하고 있습니다');
    return;
  }
  const a = aspect();
  const full = coverCrop(video.videoWidth, video.videoHeight, a);
  const { w, h } = outputSize(full, { maxSide: VIDEO_MAX_SIDE, even: true });
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { alpha: false });
  const flip = mirrored && settings.mirrorSave;
  const me = { aspect: a, canvas, active: true, wake: null };

  const draw = () => {
    if (video.readyState < 2 || !video.videoWidth) return;
    drawCrop(ctx, video, coverCrop(video.videoWidth, video.videoHeight, a, digital), w, h, flip);
  };
  const loop = () => {
    if (!me.active) return;
    draw();
    if (video.requestVideoFrameCallback) video.requestVideoFrameCallback(loop);
    else requestAnimationFrame(loop);
  };

  try {
    draw();
    me.thumb = makeThumb(canvas, w, h);
    let out = stream;
    if (canvas.captureStream) {
      out = canvas.captureStream(30);
      me.canvasTrack = out.getVideoTracks()[0];
      stream.getAudioTracks().forEach((t) => out.addTrack(t));
    } else {
      toast('이 브라우저는 크롭 녹화를 지원하지 않아 원본 비율로 저장됩니다', 5000);
    }
    const mimeType = pickMime();
    const recorder = new MediaRecorder(out, {
      ...(mimeType && { mimeType }), videoBitsPerSecond: 12_000_000, audioBitsPerSecond: 128_000,
    });
    const chunks = [];
    recorder.ondataavailable = (e) => { if (e.data?.size) chunks.push(e.data); };
    recorder.onerror = (e) => {
      console.error(e.error || e);
      toast('녹화 중 오류가 났습니다');
      stopRecording();
    };
    me.done = new Promise((resolve) => {
      recorder.onstop = () => {
        finishRecording(me, chunks, recorder.mimeType || mimeType).catch((err) => {
          console.error(err);
          toast('동영상을 저장하지 못했습니다');
        }).then(resolve);
      };
    });
    me.recorder = recorder;
    recorder.start();
  } catch (err) {
    me.active = false;
    me.canvasTrack?.stop();
    release(canvas);
    console.error(err);
    toast('이 기기에서는 녹화를 시작할 수 없습니다');
    return;
  }

  me.date = new Date();
  me.t0 = performance.now();
  me.timer = setInterval(() => { $('recTime').textContent = clock(performance.now() - me.t0); }, 250);
  $('recTime').textContent = clock(0);
  rec = me;
  loop();
  navigator.vibrate?.(15);
  navigator.wakeLock?.request('screen').then((lock) => {
    if (me.active) me.wake = lock;
    else lock.release();
  }).catch(() => {});
  render();
}

async function stopRecording() {
  const me = rec;
  if (!me) return;
  if (me.recorder.state !== 'inactive') me.recorder.stop();
  // 화면이 꺼지면 onstop 이 늦게 올 수 있으므로 무한정 기다리지 않는다
  await withTimeout(me.done, 5000).catch(() => endRecording(me));
}

function endRecording(me) {
  if (!me.active) return;
  me.active = false;
  clearInterval(me.timer);
  me.canvasTrack?.stop();
  me.wake?.release().catch(() => {});
  if (rec === me) rec = null;
  render();
}

async function finishRecording(me, chunks, mime) {
  endRecording(me);
  release(me.canvas);
  const type = (mime || chunks[0]?.type || 'video/mp4').split(';')[0];
  const blob = new Blob(chunks, { type });
  if (!blob.size) throw new Error('빈 녹화');
  await addShot(blob, me.thumb, me.date);
}

/* ---------- 촬영 목록과 저장 ---------- */

let shots = []; // 오래된 것부터
let onlyInMemory = false; // 보관에 실패해 새로고침하면 사라지는 항목이 있다

async function addShot(blob, thumb, date) {
  const isVideo = blob.type.startsWith('video/');
  const ext = isVideo ? (blob.type === 'video/webm' ? 'webm' : 'mp4') : 'jpg';
  const last = shots.at(-1)?.id || 0;
  const item = {
    id: Math.max(date.getTime(), last + 1),
    name: `${isVideo ? 'VID' : 'IMG'}_${stamp(date)}_${String(date.getMilliseconds()).padStart(3, '0')}.${ext}`,
    type: blob.type,
    time: date.getTime(),
    blob,
    thumb,
    shared: false,
  };
  shots.push(item);
  renderThumb();
  try {
    await store.put(item);
  } catch (err) {
    console.warn('보관 실패', err);
    onlyInMemory = true;
    toast('임시 보관 공간이 부족합니다. 앱을 닫기 전에 지금 저장하세요.', 6000);
  }
  return item;
}

function renderThumb() {
  const last = shots.at(-1);
  const img = $('btnThumb').querySelector('img');
  if (last) img.src = last.thumb;
  img.hidden = !last;
  const n = shots.filter((s) => !s.shared).length;
  $('badge').textContent = n > 99 ? '99+' : n;
  $('badge').hidden = !n;
  $('btnThumb').disabled = !!rec || !last;
  $('btnThumb').setAttribute('aria-label', n ? `최근 촬영 보기, 저장 안 한 항목 ${n}개` : '최근 촬영 보기');
}

const toFile = (s) => new File([s.blob], s.name, { type: s.type, lastModified: s.time });

function canShare(files) {
  try {
    return !!navigator.share && !!navigator.canShare?.({ files });
  } catch {
    return false;
  }
}

// 주의: navigator.share 는 누른 순간에 바로 불러야 하므로 그 앞에 await 를 두지 않는다
async function share(items, auto = false) {
  let batch = items.slice(0, SHARE_BATCH);
  let files = batch.map(toFile);
  while (files.length > 1 && !canShare(files)) {
    batch = batch.slice(0, Math.ceil(batch.length / 2));
    files = files.slice(0, batch.length);
  }
  if (canShare(files)) {
    try {
      await navigator.share({ files });
    } catch (err) {
      if (err.name === 'AbortError') return;
      console.warn('share', err);
      toast(auto ? '왼쪽 아래 사진을 눌러 저장하세요' : `공유 창을 열지 못했습니다: ${err.message}`);
      return;
    }
  } else {
    // 여러 파일을 한꺼번에 내려받으면 막히므로 하나씩 처리한다
    batch = batch.slice(0, 1);
    const url = URL.createObjectURL(files[0]);
    const a = document.createElement('a');
    a.href = url;
    a.download = files[0].name;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    if (isIOS) {
      // 내려받기로는 사진 앱에 들어가지 않으므로 저장한 것으로 치지 않는다
      toast('공유 창을 쓸 수 없습니다. 사진을 길게 눌러 사진 앱에 저장하세요.', 6000);
      return;
    }
  }
  await markShared(batch);
}

async function markShared(batch) {
  for (const s of batch) s.shared = true;
  const old = shots.filter((s) => s.shared).slice(0, -KEEP_SHARED);
  shots = shots.filter((s) => !old.includes(s));
  renderThumb();
  if (!$('viewer').hidden) renderViewer();
  await Promise.all([
    ...batch.filter((s) => !old.includes(s)).map((s) => store.put(s)),
    ...old.map((s) => store.remove(s.id)),
  ]).catch((err) => console.warn('보관 상태 갱신 실패', err));
}

/* ---------- 보기 화면 ---------- */

let viewing = null;
let viewUrl = '';
let viewShown = null;

function renderViewer() {
  if (!shots.includes(viewing)) viewing = shots.at(-1);
  if (!viewing) {
    closeViewer();
    return;
  }
  const i = shots.indexOf(viewing);
  if (viewShown !== viewing) {
    clearMedia();
    viewShown = viewing;
    viewUrl = URL.createObjectURL(viewing.blob);
    const isVideo = viewing.type.startsWith('video/');
    const el = document.createElement(isVideo ? 'video' : 'img');
    if (isVideo) {
      el.controls = true;
      el.playsInline = true;
      el.setAttribute('playsinline', '');
      el.preload = 'metadata';
      el.poster = viewing.thumb;
    } else {
      el.alt = '촬영한 사진';
    }
    el.src = viewUrl;
    $('viewerMedia').append(el);
  }
  const unsaved = shots.filter((s) => !s.shared).length;
  $('vInfo').textContent = `${i + 1} / ${shots.length} (${viewing.shared ? '공유함' : '저장 전'})`;
  $('vSaveAll').textContent = `모두 저장 (${unsaved})`;
  $('vSaveAll').hidden = unsaved < 2;
  $('vPrev').disabled = i === 0;
  $('vNext').disabled = i === shots.length - 1;
}

function clearMedia() {
  const el = $('viewerMedia').firstElementChild;
  if (el?.tagName === 'VIDEO') {
    el.pause();
    el.removeAttribute('src');
    el.load();
  }
  el?.remove();
  if (viewUrl) URL.revokeObjectURL(viewUrl);
  viewUrl = '';
  viewShown = null;
}

function closeViewer() {
  clearMedia();
  viewing = null;
  $('viewer').hidden = true;
  if (stream && track.muted) restart(); // 동영상 재생이 카메라를 멈춘 경우
}

function step(d) {
  viewing = shots[clamp(shots.indexOf(viewing) + d, 0, shots.length - 1)];
  renderViewer();
}

$('btnThumb').addEventListener('click', () => {
  viewing = shots.at(-1);
  $('viewer').hidden = false;
  renderViewer();
});
$('vClose').addEventListener('click', closeViewer);
$('vPrev').addEventListener('click', () => step(-1));
$('vNext').addEventListener('click', () => step(1));
$('vSave').addEventListener('click', () => share([viewing]));
$('vSaveAll').addEventListener('click', () => share(shots.filter((s) => !s.shared)));
$('vDelete').addEventListener('click', () => {
  const s = viewing;
  if (!s.shared && !confirm('아직 저장하지 않은 항목입니다. 삭제할까요?')) return;
  const i = shots.indexOf(s);
  shots = shots.filter((x) => x !== s);
  viewing = shots[Math.min(i, shots.length - 1)];
  store.remove(s.id).catch((err) => console.warn('삭제 실패', err));
  renderThumb();
  renderViewer();
});

/* ---------- 버튼 ---------- */

$('btnShutter').addEventListener('click', () => {
  if (mode === 'photo') takePicture();
  else if (rec) stopRecording();
  else startRecording();
});

$('btnFlip').addEventListener('click', () => {
  if (rec || busy) return;
  facing = facing === 'environment' ? 'user' : 'environment';
  lens = 'main';
  zoom = 1;
  restart();
});

$('btnVideo').addEventListener('click', () => {
  if (rec || busy) return;
  mode = mode === 'photo' ? 'video' : 'photo';
  showSheet(false); // 이어서 마이크 안내가 나올 수 있고, 다음에 할 일은 촬영이다
  render();
  restart();
});

$('btnFlash').addEventListener('click', () => {
  if (busy) return;
  const order = mode === 'photo' ? ['off', 'shot', 'torch'] : ['off', 'torch'];
  flash = order[(order.indexOf(flash) + 1) % order.length];
  adv.torch = flash === 'torch';
  pushAdv();
  render();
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
toggle('btnAuto', () => { settings.autoShare = !settings.autoShare; });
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
$('btnMore').addEventListener('click', () => { if (!rec) showSheet(true); });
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
  if (dragFrom === null || e.clientY - dragFrom < $('sheet').offsetHeight * 0.12) return;
  dragFrom = null;
  dragged = true;
  showSheet(false);
});
for (const type of ['pointerup', 'pointercancel']) window.addEventListener(type, () => { dragFrom = null; });
$('sheet').addEventListener('click', (e) => {
  if (dragged) e.stopPropagation();
  dragged = false;
}, true);

/* ---------- 시작과 복귀 ---------- */

// 회전하면 스트림 크기가 뒤늦게 바뀌므로 비디오 쪽 이벤트도 함께 본다
video.addEventListener('loadedmetadata', layout);
video.addEventListener('resize', layout);
// iOS 는 다른 소리나 영상이 재생되면 미리보기를 멈추기도 한다
video.addEventListener('pause', () => {
  if (stream && !document.hidden) video.play().catch(() => {});
});
new ResizeObserver(layout).observe($('app'));
new ResizeObserver(layout).observe($('middle'));

screen.orientation?.addEventListener?.('change', layout);

document.addEventListener('visibilitychange', () => {
  if (!document.hidden) {
    // 홈 화면 앱은 며칠씩 떠 있으므로 돌아올 때마다 새 버전을 확인하고, 받아 둔 것이 있으면 적용한다
    if (updated && !rec && !busy && !onlyInMemory && $('viewer').hidden) {
      location.reload();
      return;
    }
    worker?.update().catch(() => {});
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
  const known = new Set(shots.map((s) => s.id));
  shots = [...saved.filter((s) => !known.has(s.id)), ...shots];
  renderThumb();
}).catch((err) => console.warn('보관함 열기 실패', err));

render();
restart();
