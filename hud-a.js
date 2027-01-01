// HUD 스타일 A: 여객기 HUD. 롤 수평계 위에 참고용 피치 사다리와 갈매기 날개 모양 항공기 기호를 얹는다.
// 사다리는 롤 막대와 함께 기울고, 카메라를 들면 내려가고 숙이면 올라간다. 지평선보다 위의 눈금은 실선, 아래는 점선이고
// 눈금의 바깥쪽 끝은 지평선 쪽으로 꺾인다. 지평선은 꺾임 없는 조금 굵은 선이라 피치가 0이면 롤 막대 뒤에 숨는다.
// 길이 단위는 미리보기 짧은 변의 1%. 같은 모양을 네이티브 HUDStyleA.swift 가 그린다. 숫자를 고치면 함께 고친다.
// 색은 currentColor 뿐이라 어두운 테두리가 없다. 밝은 배경에서는 svg 에 조준경과 같은 drop-shadow 를 주면 잘 보인다
const GAIN = 1.7; // 피치 1도에 사다리가 움직이는 거리. 1배 렌즈에서 지평선이 실제 지평선과 거의 겹친다
const STEP = 10; // 눈금 간격(도). 피치가 0이면 위아래 눈금이 고정된 조준경의 바로 바깥(17)에 놓인다
const REACH = 21; // 사다리가 보이는 범위. 중앙에서 이만큼 멀어지면 사라진다. LOCK 배지는 20.5부터다
const FADE = 4; // 사라지기 전에 흐려지는 구간
const IN = 10.6; // 눈금의 안쪽 끝. 항공기 기호의 바깥이고, 고정된 조준경의 세로 획(10.3~12) 뒤에서 시작한다
const OUT = 19.5; // 눈금의 바깥쪽 끝. 롤 막대의 끝(22)보다 안쪽
const BEND = 1.8; // 눈금 끝이 지평선 쪽으로 꺾인 길이
const DASH = 1.7; // 점선 한 토막의 길이
const SKIP = 1.9; // 점선 토막 사이. 세 토막이 눈금 하나를 채운다
// 항공기 기호. 가운데 점이 동체이고 날개가 위로 꺾여 올라갔다가 수평으로 뻗는다. 고정된 조준경 안쪽(10.3)에 들어간다
const WING = { tip: 8.6, knee: 4.9, rise: 3.4 };

const f = (v) => +v.toFixed(2);

// 눈금 하나의 왼쪽과 오른쪽. n 은 지평선에서 몇 번째 눈금인지(위가 양수), y 는 사다리 안에서의 높이
function rung(n, y) {
  let d = '';
  for (const s of [-1, 1]) {
    const at = (x) => f(s * x);
    if (n === 0) d += `M${at(IN)} ${f(y)}H${at(OUT)}`;
    else if (n > 0) d += `M${at(IN)} ${f(y)}H${at(OUT)}v${BEND}`;
    else {
      d += `M${at(OUT)} ${f(y - BEND)}V${f(y)}H${at(OUT - DASH)}`;
      for (let x = OUT - DASH - SKIP; x > IN; x -= DASH + SKIP) d += `M${at(x)} ${f(y)}H${at(Math.max(x - DASH, IN))}`;
    }
  }
  return d;
}

// width, height 는 쓰지 않는다. 사다리와 기호가 중앙 근처에만 있어 프레임 밖으로 나가지 않는다
export default function draw({ pitch, locked, roll, width, height }) {
  const tilt = Number.isFinite(pitch) ? Math.min(90, Math.max(-90, pitch)) : 0;
  const turn = Number.isFinite(roll) ? roll : 0;
  let ladder = '';
  const span = REACH / GAIN;
  for (let n = Math.ceil((tilt - span) / STEP); n <= Math.floor((tilt + span) / STEP); n++) {
    if (Math.abs(n * STEP) >= 90) continue; // 천정과 바닥에는 눈금이 없다
    const y = (tilt - n * STEP) * GAIN;
    const fade = Math.min(1, (REACH - Math.abs(y)) / FADE);
    if (fade < 0.02) continue;
    ladder += `<path d="${rung(n, y)}" stroke-width="${n ? 0.6 : 0.9}" opacity="${f(fade)}"/>`;
  }
  const { tip, knee, rise } = WING;
  return '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round">'
    + `<g transform="rotate(${f(turn)})" opacity="${locked ? 0.9 : 0.75}">${ladder}</g>`
    + `<path d="M${-tip} ${-rise}H${-knee}L0 0L${knee} ${-rise}H${tip}" stroke-width="${locked ? 1.2 : 1}" opacity="${locked ? 1 : 0.9}"/>`
    + '</g>';
}
