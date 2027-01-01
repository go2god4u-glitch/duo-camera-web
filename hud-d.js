// HUD 스타일 D: 측면 피치. 미리보기 양옆 가장자리의 세로 눈금을 따라 바늘이 지평선의 높이를 가리킨다.
// 가운데는 롤 수평계와 얼굴에 비워 둔다. 바늘은 롤 막대와 나란히 기울고, 롤이 고정되면 눈금에 등뼈가 그어진다.
// 길이 단위는 미리보기 짧은 변의 1%. 네이티브의 HUDStyleD.swift 와 값이 같아야 한다
import { clamp } from './lib.js';

const RANGE = 20; // 눈금이 나타내는 피치의 끝(도)
const STEP = 1.1; // 1도에 움직이는 거리. 눈금 전체 높이가 롤 막대의 길이(44)와 같다
const INSET = 3; // 프레임 옆 가장자리에서 눈금 뿌리까지
const ZERO = 4.6; // 0도 눈금의 길이. 다른 눈금보다 굵다
const TICKS = [1.5, 2.8, 1.5, 2.8]; // 5, 10, 15, 20도 눈금의 길이
const GAP = 0.8; // 0도 눈금과 바늘 끝 사이
// 오른쪽을 가리키는 바늘. 원점이 끝이고, 꼬리는 지평선처럼 가운데 쪽으로 가늘어진다
const NEEDLE = 'M0 0L-2.2-.85-11 0-2.2.85Z';
const MORE = [0, 12]; // 눈금 끝을 이만큼(도) 넘을 때마다 꺾쇠가 하나씩 켜진다
const FADE = 4; // 꺾쇠가 다 켜지기까지의 각도

const n = (v) => +v.toFixed(2);

export default function draw({ pitch, locked, roll, width, height }) {
  const tilt = Number.isFinite(pitch) ? pitch : 0;
  const turn = Number.isFinite(roll) ? roll : 0;
  const edge = width / 2 - INSET;
  // 낮은 프레임에서도 눈금과 꺾쇠가 다 들어가게 줄인다
  const step = clamp((height / 2 - 6) / (RANGE + 5), 0.5, STEP) || STEP;
  const end = RANGE * step;
  // 카메라를 들면(양수) 지평선이 내려간다. 눈금 밖으로 나가면 끝에 멈춘다
  const y = clamp(tilt, -RANGE, RANGE) * step;
  const down = tilt < 0 ? -1 : 1;
  const over = Math.abs(tilt) - RANGE;

  let ticks = '';
  let zero = '';
  let spine = '';
  let marks = '';
  for (const side of [-1, 1]) {
    const x = side * edge;
    const tick = (at, length) => `M${n(x)} ${n(at)}h${n(-side * length)}`;
    zero += tick(0, ZERO);
    TICKS.forEach((length, i) => {
      ticks += tick((i + 1) * -5 * step, length) + tick((i + 1) * 5 * step, length);
    });
    spine += `M${n(x)} ${n(-end)}v${n(end * 2)}`;
    const tip = side * (edge - ZERO - GAP);
    marks += `<path transform="translate(${n(tip)} ${n(y)}) rotate(${n(turn)})${side < 0 ? ' scale(-1 1)' : ''}" d="${NEEDLE}"/>`;
  }
  MORE.forEach((from, i) => {
    const show = clamp((over - from) / FADE, 0, 1);
    if (!show) return;
    const at = down * (end + 2.4 + i * 2.2);
    const bend = `l1.2 ${n(down * 1.1)} 1.2 ${n(down * -1.1)}`;
    marks += `<path opacity="${n(show)}" fill="none" stroke="currentColor" d="M${n(edge - 2.6)} ${n(at - down * 0.55)}${bend}M${n(0.2 - edge)} ${n(at - down * 0.55)}${bend}"/>`;
  });

  return `<g opacity="${locked ? 0.95 : 0.68}" fill="none" stroke="currentColor" stroke-width=".4" stroke-linecap="round" stroke-linejoin="round">`
    + `<path d="${ticks}"/><path stroke-width=".6" d="${zero}"/>${locked ? `<path d="${spine}"/>` : ''}`
    + `<g fill="currentColor" stroke="none">${marks}</g></g>`;
}
