// 기본 카메라 방식의 수평계. 세워 들면 기울기 선, 바닥이나 하늘을 향하면 십자선을 보인다.
// 게임 수평계를 켜면 기울기 선 대신 크고 굵은 조준경(.hud)을 보이고, 수평이 맞으면 고정한다
import { clamp, upVector, levelOf } from './lib.js';

const ASKED = 'duo-camera-motion'; // 방향 센서 권한을 물은 결과: granted 또는 denied
const SMOOTH = 70; // 떨림을 거르는 시간(ms)
const CROSS_RANGE = 12; // 십자선이 가운데에서 벗어나는 최대 거리(--u)
const NEAR = 3; // 조준경이 좁혀지기 시작하는 각도
const RELEASE = 1.5; // 게임 수평계의 고정이 풀리는 각도. 고정은 1도부터

// layer: #level, enabled(): 설정이 켜져 있는지, hint(): 첫 탭이 필요할 때 부른다.
// game(): 게임 수평계가 켜져 있는지, onLock(): 게임 수평계가 고정되는 순간 부른다
export function startLevel({ layer, enabled, hint, game, onLock }) {
  const line = layer.querySelector('.line');
  const base = layer.querySelector('.base');
  const cross = layer.querySelector('.cross');
  const hud = layer.querySelector('.hud');
  const bar = layer.querySelector('.bar');
  const deg = layer.querySelector('.deg');
  let up = null; // 거른 위쪽 방향
  let last = 0;
  let state = null;
  let locked = false;
  let degrees = 0; // 화면에 적은 각도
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
    if (playing && state.level && !locked) onLock();
    locked = playing && state.level;
  }

  function drawGame() {
    const off = Math.abs(state.off);
    layer.classList.toggle('near', off <= NEAR);
    // 눕혀 들면 글자까지 통째로 돌리고, 막대 길이는 그 방향의 미리보기 폭에 맞춘다
    hud.style.transform = `rotate(${state.base}deg)`;
    hud.style.setProperty('--span', state.base % 180 ? '100cqh' : '100cqw');
    hud.style.setProperty('--open', state.level ? 0 : clamp((off - 1) / (NEAR - 1), 0, 1).toFixed(3));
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
