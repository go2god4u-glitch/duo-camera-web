// 기본 카메라 방식의 수평계. 세워 들면 기울기 선, 바닥이나 하늘을 향하면 십자선을 보인다.
// 게임 수평계를 켜면 기울기 선 대신 크고 굵은 조준경(.hud)을 보이고, 수평이 맞으면 고정한다.
// 얼굴이 있으면(aim) 조준경이 가운데 대신 그 얼굴을 감싸고 따라간다
import { clamp, upVector, levelOf } from './lib.js';

const ASKED = 'duo-camera-motion'; // 방향 센서 권한을 물은 결과: granted 또는 denied
const SMOOTH = 70; // 떨림을 거르는 시간(ms)
const CROSS_RANGE = 12; // 십자선이 가운데에서 벗어나는 최대 거리(--u)
const NEAR = 3; // 조준경이 좁혀지기 시작하는 각도
const RELEASE = 1.5; // 게임 수평계의 고정이 풀리는 각도. 고정은 1도부터
const GLIDE = 120; // 조준경이 얼굴을 따라가는 시간(ms)
const LOST = 400; // 얼굴이 이만큼(ms) 안 보이면 조준경을 가운데로 돌린다
// 조준경의 자리와 크기. 단위는 미리보기 짧은 변의 1%(--s). lock: 고정됐을 때의 반지름, grow: 벌어지는 길이
const HOME = { x: 0, y: 0, lock: 12, grow: 9 };
const BADGE = { x: 0, y: 27, w: 17, h: 6.5 }; // 고정 배지의 기본 자리와 크기의 절반

// layer: #level, enabled(): 설정이 켜져 있는지, hint(): 첫 탭이 필요할 때 부른다.
// game(): 게임 수평계가 켜져 있는지, onLock(): 게임 수평계가 고정되는 순간 부른다
export function startLevel({ layer, enabled, hint, game, onLock }) {
  const line = layer.querySelector('.line');
  const base = layer.querySelector('.base');
  const cross = layer.querySelector('.cross');
  const hud = layer.querySelector('.hud');
  const bar = layer.querySelector('.bar');
  const scope = layer.querySelector('.scope');
  const deg = layer.querySelector('.deg');
  const badge = layer.querySelector('.lock');
  let up = null; // 거른 위쪽 방향
  let last = 0;
  let state = null;
  let locked = false;
  let degrees = 0; // 화면에 적은 각도
  let face = null; // 조준경을 맞춘 얼굴의 상자 { x, y, w }
  let seen = null; // 검출의 떨림을 거른 상자
  let lost = 0;
  let spot = null; // 지금 그린 조준경(HOME 과 같은 꼴)과 배지의 자리(bx, by). 안 보이면 null
  let drawn = 0;
  let frame = 0;
  let asking = null;
  let allowed = false;

  function draw() {
    frame = 0;
    const show = enabled() && up;
    layer.hidden = !show;
    if (!show) {
      state = null;
      locked = false;
      spot = null;
      return;
    }
    state = levelOf(up, screen.orientation?.angle ?? window.orientation ?? 0, state, game() ? RELEASE : undefined);
    const playing = game() && !state.flat;
    layer.classList.toggle('game', playing);
    layer.classList.toggle('flat', state.flat);
    layer.classList.toggle('on', state.level);
    if (state.flat) {
      const far = Math.hypot(state.x, state.y);
      const k = far ? clamp(far, 0, CROSS_RANGE) / far : 0;
      cross.style.transform = `translate(calc(var(--u) * ${(state.x * k).toFixed(2)}), calc(var(--u) * ${(state.y * k).toFixed(2)}))`;
    } else if (playing) {
      drawGame();
    } else {
      base.style.transform = `rotate(${state.base}deg)`;
      line.style.transform = `rotate(${(state.level ? state.base : state.angle).toFixed(2)}deg)`;
    }
    if (!playing) spot = null;
    if (playing && state.level && !locked) onLock();
    locked = playing && state.level;
  }

  // 조준경이 가야 할 자리. 조준경은 .hud 와 함께 눕으므로 화면 좌표를 거꾸로 돌려 준다
  function goal() {
    const s = Math.min(layer.clientWidth, layer.clientHeight) / 100;
    if (!face || !s) return { ...HOME, bx: BADGE.x, by: BADGE.y };
    const across = layer.clientWidth / s;
    const down = layer.clientHeight / s;
    const a = state.base * Math.PI / 180;
    const [dx, dy] = [(face.x - 0.5) * across, (face.y - 0.5) * down];
    const x = dx * Math.cos(a) + dy * Math.sin(a);
    const y = dy * Math.cos(a) - dx * Math.sin(a);
    const lock = Math.max(5, face.w * across / 2 * 1.06);
    const [bx, by] = placeBadge(x, y, lock, ...(state.base % 180 ? [down / 2, across / 2] : [across / 2, down / 2]));
    return { x, y, lock, grow: clamp(lock * 0.6, 4, HOME.grow), bx, by };
  }

  // 배지는 얼굴 아래, 위, 기본 자리 가운데 얼굴과 막대와 각도를 가리지 않는 첫 자리에 둔다
  function placeBadge(x, y, r, halfW, halfH) {
    const { w, h } = BADGE;
    const side = clamp(x, w + 1 - halfW, halfW - w - 1);
    const gap = r * 1.1 + h + 1.5; // 고정되면 조준경이 1.1배까지 맥동한다
    const fits = ([bx, by]) => Math.abs(by) < halfH - h - 1
      && Math.abs(by) > h + 2.5
      && !(Math.abs(bx) < w + 12 && Math.abs(by + 31) < h + 5)
      && !(Math.abs(bx - x) < w + r && Math.abs(by - y) < h + r);
    return [[side, y + gap], [side, y - gap], [BADGE.x, BADGE.y]].find(fits)
      || [side, clamp(y + gap, h + 1 - halfH, halfH - h - 1)];
  }

  function drawScope() {
    const to = goal();
    const now = performance.now();
    const k = 1 - Math.exp(-Math.min(now - drawn, 50) / GLIDE);
    drawn = now;
    let moving = false;
    if (spot) {
      for (const key in to) {
        const left = to[key] - spot[key];
        if (Math.abs(left) < 0.05) spot[key] = to[key];
        else {
          spot[key] += left * k;
          moving = true;
        }
      }
    } else spot = to;
    const at = (x, y) => `calc(var(--s) * ${x.toFixed(2)}) calc(var(--s) * ${y.toFixed(2)})`;
    scope.style.translate = at(spot.x, spot.y);
    scope.style.setProperty('--lock', spot.lock.toFixed(2));
    scope.style.setProperty('--grow', spot.grow.toFixed(2));
    badge.style.translate = at(spot.bx, spot.by);
    if (moving) refresh();
  }

  function drawGame() {
    const off = Math.abs(state.off);
    layer.classList.toggle('near', off <= NEAR);
    // 눕혀 들면 글자까지 통째로 돌리고, 막대 길이는 그 방향의 미리보기 폭에 맞춘다
    hud.style.transform = `rotate(${state.base}deg)`;
    hud.style.setProperty('--span', state.base % 180 ? '100cqh' : '100cqw');
    hud.style.setProperty('--open', state.level ? 0 : clamp((off - 1) / (NEAR - 1), 0, 1).toFixed(3));
    drawScope();
    bar.style.transform = `rotate(${state.level ? 0 : state.off.toFixed(2)}deg)`;
    // 0.1도 경계에서 숫자가 떨리지 않게 한다
    if (!deg.textContent || Math.abs(off - degrees) > 0.07) {
      degrees = off;
      deg.textContent = `${off.toFixed(1)}°`;
    }
  }
  const refresh = () => { frame ||= requestAnimationFrame(draw); };

  function onTurn(e) {
    if (e.beta === null || e.gamma === null || e.beta === undefined) return; // 센서가 없는 기기
    const now = performance.now();
    const next = upVector(e.beta, e.gamma);
    // 처음이거나 한동안 끊겼다 오면 거르지 않는다
    const k = up && now - last < 300 ? 1 - Math.exp(-(now - last) / SMOOTH) : 1;
    up = up ? up.map((v, i) => v + (next[i] - v) * k) : next;
    last = now;
    refresh();
  }

  const listen = (on) => {
    window[on ? 'addEventListener' : 'removeEventListener']('deviceorientation', onTurn);
    if (!on) up = null;
    refresh();
  };

  const sensor = window.DeviceOrientationEvent;
  const mustAsk = typeof sensor?.requestPermission === 'function';
  const remember = (answer) => {
    try { localStorage.setItem(ASKED, answer); } catch { /* 다음에 다시 묻는다 */ }
  };
  const remembered = () => {
    try { return localStorage.getItem(ASKED); } catch { return null; }
  };

  // 누른 순간에 바로 불러야 한다. 끝나면 허용 여부를 돌려준다
  function request() {
    asking ||= sensor.requestPermission().then((answer) => {
      allowed = answer === 'granted';
      remember(answer);
      if (enabled()) listen(allowed);
      return allowed;
    }).finally(() => { asking = null; });
    return asking;
  }

  const onFirstTap = () => {
    if (!enabled() || allowed) return;
    document.removeEventListener('click', onFirstTap, true);
    request().catch((err) => {
      console.warn('방향 센서', err);
      document.addEventListener('click', onFirstTap, true);
    });
  };

  async function start() {
    if (!sensor) return;
    if (!mustAsk) {
      allowed = true;
      listen(enabled());
      return;
    }
    // 이미 답한 적이 있으면 iOS 는 묻지 않고 바로 답한다. 아니면 거절되고 첫 탭을 기다린다
    if (await request().catch(() => null) !== null) return;
    if (remembered() === 'denied') return; // 거부한 사람에게 켤 때마다 묻지 않는다
    document.addEventListener('click', onFirstTap, true);
    if (enabled()) hint();
  }
  start();
  screen.orientation?.addEventListener?.('change', refresh);

  return {
    refresh,
    // 타겟 얼굴의 상자 { x, y, w }, 없으면 null. 검출 크기는 가만히 있어도 10% 가까이 떨려서
    // 작은 차이는 천천히 섞고, 그래도 충분히 달라졌을 때만 조준경을 옮긴다
    aim(box) {
      if (!box) {
        if (face) lost ||= setTimeout(() => { lost = 0; face = seen = null; refresh(); }, LOST);
        return;
      }
      clearTimeout(lost);
      lost = 0;
      const apart = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y), Math.abs(a.w - b.w) / 2) / b.w;
      const k = !seen ? 1 : apart(box, seen) > 0.15 ? 0.8 : 0.2;
      seen = seen ? { x: seen.x + (box.x - seen.x) * k, y: seen.y + (box.y - seen.y) * k, w: seen.w + (box.w - seen.w) * k } : box;
      if (face && apart(seen, face) < 0.05) return;
      face = seen;
      refresh();
    },
    // 설정을 켜고 끌 때(누른 순간) 부른다. 권한이 거부되어 켤 수 없으면 false
    async changed() {
      if (!sensor) return !enabled();
      if (enabled() && !allowed) return mustAsk ? request().catch(() => false) : false;
      listen(enabled());
      return true;
    },
    // 권한 창이 떠 있으면 닫힐 때까지 기다린다
    settled: () => (asking ? asking.catch(() => {}) : null),
  };
}
