// HUD 스타일 C 미니멀. 눈금 다섯 개짜리 작은 피치 사다리가 가운데 점을 지나 위아래로 움직인다.
// 지평선(0도)은 가운데 점이 지나갈 틈을 둔 긴 선, 위아래 10도는 짧은 선, 그 사이 5도는 점이다.
// 사다리가 가운데보다 아래에 있으면 카메라를 든 것이다. 수평을 향하면 지평선이 롤 막대에 합쳐지고
// 10도 선은 가운데 조준경의 모서리 사이 틈에 들어온다. 지평선이 범위를 벗어나면 그쪽 끝에 작은 꺾쇠만 남는다.
// 좌표와 길이의 단위는 미리보기 짧은 변의 1%, 원점은 프레임 가운데다

const PER_DEGREE = 1.1; // 피치 1도에 움직이는 거리. 10도 선이 고정된 조준경(반지름 12)의 모서리 선과 같은 높이에 온다
const REACH = 17.5; // 가운데에서 이만큼 벗어난 눈금은 보이지 않는다. 그 바로 밖의 꺾쇠까지 고정 배지(20.5부터)에 닿지 않는다
const SOFT = 5.5; // 그 끝에서 흐려지는 길이
const CORE = [3.4, 5.2]; // 가운데 점과 막대의 자리. 짧은 선과 점은 여기서 숨었다가 나온다
const HORIZON = [3.6, 8.4]; // 지평선의 가운데 틈과 바깥 끝
const RUNG = 2.4; // 10도 선 길이의 절반
const DOT = 0.3; // 5도 점의 반지름. 선 굵기의 절반이 더해진다
const LINE = 0.55; // 선 굵기. 롤 막대(1.8)보다 훨씬 가늘다
const CARET = [1.5, 1.3]; // 꺾쇠 너비의 절반과 높이

// 0~1 로 자른 부드러운 계단
const ease = (t) => {
  const k = Math.min(1, Math.max(0, t));
  return k * k * (3 - 2 * k);
};
const fix = (v) => +v.toFixed(2);

export default function draw({ pitch, locked, roll, width, height }) {
  if (!Number.isFinite(pitch)) return '';
  const reach = Math.min(REACH, Math.min(width, height) / 2 - 1) || REACH; // 설정의 작은 미리보기 그림에서도 안에서 사라지게
  const horizon = pitch * PER_DEGREE; // 카메라를 들면 지평선이 내려간다
  const shown = (y) => ease((reach - Math.abs(y)) / SOFT);
  const clear = (y) => ease((Math.abs(y) - CORE[0]) / (CORE[1] - CORE[0]));
  const mark = (opacity, shape) => (opacity < 0.01 ? '' : `<${shape} opacity="${fix(opacity)}"/>`);

  const level = shown(horizon);
  const y = fix(horizon);
  let marks = mark(level, `path d="M${-HORIZON[1]} ${y}H${-HORIZON[0]}M${HORIZON[0]} ${y}H${HORIZON[1]}"`);
  for (const degrees of [10, 5, -5, -10]) {
    const at = horizon - degrees * PER_DEGREE;
    marks += mark(shown(at) * clear(at) * level, degrees % 10
      ? `circle cy="${fix(at)}" r="${DOT}" fill="currentColor"`
      : `path d="M${-RUNG} ${fix(at)}H${RUNG}"`);
  }
  // 지평선이 범위 끝에서 사라지면 남은 눈금도 함께 사라지고, 그만큼 그쪽 끝의 꺾쇠가 나타난다
  const side = Math.sign(horizon);
  const tip = fix(side * (reach + 0.4));
  const open = fix(side * (reach + 0.4 - CARET[1]));
  marks += mark(1 - level, `path d="M${-CARET[0]} ${open}L0 ${tip}L${CARET[0]} ${open}"`);

  // 롤 막대와 나란히 돈다. 고정되면 밝고 조금 굵어진다
  return `<g transform="rotate(${fix(roll || 0)})" opacity="${locked ? 1 : 0.8}" fill="none" stroke="currentColor" stroke-width="${locked ? fix(LINE * 1.25) : LINE}" stroke-linecap="round" stroke-linejoin="round">${marks}</g>`;
}
