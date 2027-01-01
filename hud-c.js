// HUD 스타일 C 미니멀. 눈금 다섯 개짜리 작은 피치 사다리가 가운데 점을 지나 위아래로 움직인다.
// 지평선(0도)은 가운데 점이 지나갈 틈을 둔 긴 선, 위아래 10도는 짧은 선, 그 사이 5도는 점이다.
// 사다리가 가운데보다 아래에 있으면 카메라를 든 것이다. 수평을 향하면 지평선이 롤 막대에 합쳐지고
// 10도 선은 가운데 조준경의 모서리 사이 틈에 들어온다. 15도 넘게 기울이면 지평선은 그 자리에 멈춰 또렷하게 남고
// 바깥쪽에 꺾쇠가 켜져 더 기울었음을 알린다(v24). 눈금이 적고 짧아 밝은 배경에 묻히기 쉬우므로 선은 롤 막대의 절반보다 가늘되
// 다른 스타일보다는 굵고, styles.css 가 둘레에 어두운 테두리를 두른다. 같은 모양을 네이티브 HUDStyleC.swift 가 그린다.
// 좌표와 길이의 단위는 미리보기 짧은 변의 1%, 원점은 프레임 가운데다

const PER_DEGREE = 1.1; // 피치 1도에 움직이는 거리. 10도 선이 고정된 조준경(반지름 12)의 모서리 선과 같은 높이에 온다
const STOP = 15; // 지평선이 멈추는 피치(도). 더 기울여도 사다리는 그 자리에 남는다
const EDGE = 19.5; // 지평선 바깥쪽의 눈금이 사라지는 자리. 꺾쇠까지 고정 배지(20.5부터)에 닿지 않는다
const SOFT = 3; // 그 끝에서 흐려지는 길이. 멈춘 지평선(16.5)은 흐려지지 않는다
const CORE = [3.4, 5.2]; // 가운데 점과 막대의 자리. 짧은 선과 점은 여기서 숨었다가 나온다
const HORIZON = [3.6, 8.4]; // 지평선의 가운데 틈과 바깥 끝
const RUNG = 2.4; // 10도 선 길이의 절반
const DOT = 0.35; // 5도 점의 반지름. 선 굵기의 절반이 더해진다
const LINE = 0.8; // 선 굵기. 롤 막대(1.8)의 절반보다 가늘다
const CARET = [2, 1.6, 1.3]; // 꺾쇠 너비의 절반과 높이, 멈춘 지평선과의 사이
const MORE = 3; // 지평선이 멈춘 뒤 꺾쇠가 다 켜지기까지의 각도

// 0~1 로 자른 부드러운 계단
const ease = (t) => {
  const k = Math.min(1, Math.max(0, t));
  return k * k * (3 - 2 * k);
};
const fix = (v) => +v.toFixed(2);

export default function draw({ pitch, locked, roll, width, height }) {
  if (!Number.isFinite(pitch)) return '';
  // 설정의 작은 미리보기 그림처럼 프레임이 작으면 그 안에서 멈춘다
  const stop = Math.min(STOP * PER_DEGREE, Math.min(width, height) / 2 - 4) || STOP * PER_DEGREE;
  const edge = stop + EDGE - STOP * PER_DEGREE;
  const horizon = Math.min(stop, Math.max(-stop, pitch * PER_DEGREE)); // 카메라를 들면 지평선이 내려간다
  const shown = (y) => ease((edge - Math.abs(y)) / SOFT);
  const clear = (y) => ease((Math.abs(y) - CORE[0]) / (CORE[1] - CORE[0]));
  const mark = (opacity, shape) => (opacity < 0.01 ? '' : `<${shape} opacity="${fix(opacity)}"/>`);

  const y = fix(horizon);
  let marks = `<path d="M${-HORIZON[1]} ${y}H${-HORIZON[0]}M${HORIZON[0]} ${y}H${HORIZON[1]}"/>`;
  for (const degrees of [10, 5, -5, -10]) {
    const at = horizon - degrees * PER_DEGREE;
    marks += mark(shown(at) * clear(at), degrees % 10
      ? `circle cy="${fix(at)}" r="${DOT}" fill="currentColor"`
      : `path d="M${-RUNG} ${fix(at)}H${RUNG}"`);
  }
  // 지평선이 멈춘 뒤에도 더 기울이면 그쪽 바깥에 꺾쇠가 켜진다
  const side = Math.sign(pitch);
  const open = side * (stop + CARET[2]);
  marks += mark(ease((Math.abs(pitch) - stop / PER_DEGREE) / MORE),
    `path d="M${-CARET[0]} ${fix(open)}L0 ${fix(open + side * CARET[1])}L${CARET[0]} ${fix(open)}"`);

  // 롤 막대와 나란히 돈다. 고정되면 밝고 조금 굵어진다
  return `<g transform="rotate(${fix(roll || 0)})" opacity="${locked ? 1 : 0.9}" fill="none" stroke="currentColor" stroke-width="${locked ? fix(LINE * 1.25) : LINE}" stroke-linecap="round" stroke-linejoin="round">${marks}</g>`;
}
