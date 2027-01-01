// HUD 스타일 B, 전투기 HUD. 가운데에 원과 날개로 된 비행 경로 표시를 두고, 5도마다 쌓인 피치 사다리가 그 양옆을 지나간다.
// 사다리는 롤 막대와 함께 기울고 카메라를 위로 들면 아래로 내려간다. 수평선 위는 실선, 아래는 점선이고,
// 수평선에서 멀수록 가로대가 수평선을 가리키는 화살 모양으로 더 꺾여서 숫자 없이도 기운 정도가 보인다.
// 고정되면 롤 막대가 원에 붙어 막대가 곧 날개가 된다. 길이 단위는 미리보기 짧은 변의 1%, 원점은 프레임 가운데다

const RAD = Math.PI / 180;
const SCALE = 1.5; // 피치 1도에 사다리가 움직이는 거리
const STEP = 5; // 가로대 간격(도). 10도마다 긴 가로대
const LAST = 85; // 마지막 가로대(도)
const GAP = 14.2; // 가로대의 안쪽 끝. 고정된 조준경(반지름 12)과 얼굴 자리를 비워 둔다
const LONG = 6.6; // 10도 가로대 한쪽의 길이
const SHORT = 3.6; // 5도 가로대 한쪽의 길이
const TAB = 1.6; // 10도 가로대의 안쪽 끝이 수평선 쪽으로 꺾인 길이
// 수평선 아래 가로대의 점선. 긴 가로대는 꺾인 끝과 첫 토막이 이어지고 세 토막으로 끝난다
const DASHES = { long: `${TAB + 1.4} 1.2 1.4 1.2 1.4 50`, short: '1.2 1.2' };
const HORIZON = [8.6, 21.4]; // 수평선 한쪽의 안쪽 끝과 바깥 끝. 롤 막대(22)보다 짧아서 피치가 0이면 막대에 겹친다
const CLEAR = 10; // 가운데에서 여기까지는 또렷하고
const REACH = 20; // 여기서 사라진다. 기본 자리의 LOCK 배지(20.5부터)에 닿지 않는다
const WING = 6.4; // 비행 경로 표시의 날개 끝. 고정 전 롤 막대의 안쪽 끝(7)에 닿지 않는다

const num = (v) => String(+v.toFixed(2));
const finite = (v, or) => (Number.isFinite(v) ? v : or);

// 가로대 하나. 안쪽 끝이 그 각도의 자리에 놓이고, 바깥 끝은 각도의 절반만큼 수평선에서 멀어지게 꺾인다
function rung(p, y, opacity) {
  const major = p % 10 === 0;
  const length = major ? LONG : SHORT;
  const away = p > 0 ? -1 : 1; // 수평선에서 멀어지는 쪽
  const cant = Math.abs(p) / 2 * RAD;
  const x = num(GAP + length * Math.cos(cant));
  const end = num(y + away * length * Math.sin(cant));
  // 꺾인 끝에서 시작해 안쪽 끝을 지나 바깥 끝으로 간다
  const inner = major ? `${num(y - away * TAB)}V${num(y)}` : num(y);
  const dash = p > 0 ? '' : ` stroke-dasharray="${major ? DASHES.long : DASHES.short}"`;
  return `<path opacity="${num(opacity)}"${dash} d="M${-GAP} ${inner}L-${x} ${end}M${GAP} ${inner}L${x} ${end}"/>`;
}

export default function draw({ pitch, locked, roll, width, height }) {
  const up = Math.max(-90, Math.min(90, finite(pitch, 0)));
  const reach = Math.max(CLEAR + 1, Math.min(REACH, finite(Math.min(width, height), 100) / 2 - 2));
  const fade = (y) => Math.min(1, (reach - Math.abs(y)) / (reach - CLEAR));

  let ladder = '';
  const horizon = num(up * SCALE);
  if (Math.abs(horizon) < reach) {
    ladder += `<path opacity="${num(fade(horizon))}" stroke-width=".6" d="M${-HORIZON[1]} ${horizon}H${-HORIZON[0]}M${HORIZON[0]} ${horizon}H${HORIZON[1]}"/>`;
  }
  const first = Math.max(-LAST, Math.ceil((up - reach / SCALE) / STEP) * STEP);
  const last = Math.min(LAST, Math.floor((up + reach / SCALE) / STEP) * STEP);
  for (let p = first; p <= last; p += STEP) {
    const y = (up - p) * SCALE;
    if (p && Math.abs(y) < reach) ladder += rung(p, y, fade(y));
  }

  // 비행 경로 표시. 롤 수평계의 가운데 점(반지름 2.2, 맥동하면 2.42)을 감싸는 원과 양 날개, 위쪽 꼬리.
  // 고정되면 굵어지고, 안쪽으로 자라난 롤 막대(4.2부터)가 원에 닿는다
  const ring = locked ? 3.4 : 3.3;
  const bold = locked ? 0.8 : 0.55;
  const edge = num(ring + bold / 2);
  const fin = locked ? 6.6 : 5.7;
  const mark = `<g opacity="${locked ? 1 : 0.9}" stroke-width="${bold}"><circle r="${ring}"/>`
    + `<path d="M${-WING} 0H-${edge}M${edge} 0H${WING}M0 -${edge}V${-fin}"/></g>`;

  return '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round">'
    + `<g opacity="${locked ? 1 : 0.85}" stroke-width=".5" transform="rotate(${num(finite(roll, 0))})">${ladder}</g>${mark}</g>`;
}
