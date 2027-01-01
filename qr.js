// QR 코드를 읽는다. Safari 에는 BarcodeDetector 가 없어서 직접 푼다. DOM 에 의존하지 않는다

/* ---------- 규격 표 ---------- */

const MAX_VERSION = 20; // 화면이나 종이에서 흔히 보는 크기까지만
// 오류 정정 단계(L M Q H)별, 버전 1~20 의 블록당 정정 바이트와 블록 수
const ECC = [
  [7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22, 24, 28, 30, 28, 28],
  [10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26],
  [13, 22, 18, 26, 18, 24, 18, 22, 20, 24, 28, 26, 24, 20, 30, 24, 28, 28, 26, 30],
  [17, 28, 22, 16, 22, 28, 26, 26, 24, 28, 24, 28, 22, 24, 24, 30, 28, 28, 26, 28],
];
const BLOCKS = [
  [1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8],
  [1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16],
  [1, 1, 2, 2, 4, 4, 6, 6, 8, 8, 8, 10, 12, 16, 12, 17, 16, 18, 21, 20],
  [1, 1, 2, 4, 4, 4, 5, 6, 8, 8, 11, 11, 16, 16, 18, 16, 19, 21, 25, 25],
];
const LEVEL = [1, 0, 3, 2]; // 형식 정보의 2비트를 위 표의 줄로
const MASKS = [
  (x, y) => (x + y) % 2, (x, y) => y % 2, (x) => x % 3, (x, y) => (x + y) % 3,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2, (x, y) => (x * y) % 2 + (x * y) % 3,
  (x, y) => ((x * y) % 2 + (x * y) % 3) % 2, (x, y) => ((x + y) % 2 + (x * y) % 3) % 2,
];
const ALNUM = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:';

function alignments(version) {
  if (version === 1) return [];
  const n = Math.floor(version / 7) + 2;
  const step = Math.ceil((version * 4 + 4) / (n * 2 - 2)) * 2;
  return [6, ...Array.from({ length: n - 1 }, (_, i) => version * 4 + 10 - (n - 2 - i) * step)];
}

/* ---------- 오류 정정 (리드 솔로몬) ---------- */

const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
for (let i = 0, x = 1; i < 255; i++) {
  EXP[i] = EXP[i + 255] = x;
  LOG[x] = i;
  x = (x << 1) ^ (x & 128 ? 0x11d : 0);
}
const mul = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);
const inv = (a) => EXP[255 - LOG[a]];
// 낮은 차수부터 늘어놓은 다항식의 값
const poly = (p, x) => p.reduceRight((s, c) => mul(s, x) ^ c, 0);

// block 을 고쳐서 돌려준다. 고칠 수 없으면 null
export function correct(block, ecc) {
  const word = [...block].reverse(); // word[i] 는 x^i 의 계수
  const syndromes = Array.from({ length: ecc }, (_, i) => poly(word, EXP[i]));
  if (syndromes.every((s) => !s)) return block;

  // 벌리캄프 매시: 오류 위치 다항식
  let sigma = [1];
  let old = [1];
  let count = 0;
  let gap = 1;
  let scale = 1;
  for (let n = 0; n < ecc; n++) {
    let d = 0;
    for (let i = 0; i <= count; i++) d ^= mul(sigma[i] || 0, syndromes[n - i]);
    if (!d) {
      gap++;
      continue;
    }
    const before = sigma;
    const k = mul(d, inv(scale));
    sigma = Array.from({ length: Math.max(sigma.length, old.length + gap) }, (_, i) => (sigma[i] || 0) ^ mul(k, old[i - gap] || 0));
    if (2 * count <= n) {
      count = n + 1 - count;
      old = before;
      scale = d;
      gap = 1;
    } else gap++;
  }
  if (count * 2 > ecc) return null;

  const spots = [];
  for (let i = 0; i < word.length; i++) if (!poly(sigma, EXP[(255 - i) % 255])) spots.push(i);
  if (spots.length !== count) return null;
  // 포니: 오류의 크기
  const omega = syndromes.map((_, i) => {
    let v = 0;
    for (let j = 0; j <= i; j++) v ^= mul(syndromes[i - j], sigma[j] || 0);
    return v;
  });
  const slope = sigma.map((c, i) => (i % 2 ? c : 0)).slice(1); // 형식 미분
  for (const i of spots) {
    const x = EXP[(255 - i) % 255];
    word[i] ^= mul(EXP[i], mul(poly(omega, x), inv(poly(slope, x))));
  }
  return Array.from({ length: ecc }, (_, i) => poly(word, EXP[i])).every((s) => !s) ? word.reverse() : null;
}

/* ---------- 칸에서 글자로 ---------- */

// 형식 정보 15비트: 앞 5비트가 단계와 마스크, 나머지는 검산용
const FORMATS = Array.from({ length: 32 }, (_, data) => {
  let rest = data << 10;
  for (let i = 14; i >= 10; i--) if (rest >> i & 1) rest ^= 0x537 << (i - 10);
  return (data << 10 | rest) ^ 0x5412;
});
function readFormat(at, size) {
  let a = 0;
  let b = 0;
  const put = (x1, y1, x2, y2) => {
    a = a << 1 | at(x1, y1);
    b = b << 1 | at(x2, y2);
  };
  for (let i = 0; i < 15; i++) {
    const side = i < 6 ? [i, 8] : i === 6 ? [7, 8] : i === 7 ? [8, 8] : i === 8 ? [8, 7] : [8, 14 - i];
    put(...side, ...(i < 7 ? [8, size - 1 - i] : [size - 15 + i, 8]));
  }
  let best = { off: 4 };
  for (const bits of [a, b]) {
    FORMATS.forEach((f, data) => {
      let off = 0;
      for (let d = f ^ bits; d; d &= d - 1) off++;
      if (off < best.off) best = { off, level: LEVEL[data >> 3], mask: data & 7 };
    });
  }
  return best.mask === undefined ? null : best;
}

// at(x, y): 검은 칸이면 1
export function readGrid(at, size) {
  const version = (size - 17) / 4;
  const format = readFormat(at, size);
  if (!format || version > MAX_VERSION) return null;

  const marks = alignments(version);
  const fixed = (x, y) => (x < 9 && y < 9) || (x < 9 && y >= size - 8) || (x >= size - 8 && y < 9) || x === 6 || y === 6
    || (version >= 7 && ((x >= size - 11 && y < 6) || (y >= size - 11 && x < 6)))
    || marks.some((cy, i) => Math.abs(y - cy) < 3 && marks.some((cx, j) => Math.abs(x - cx) < 3
      && !((!i && !j) || (!i && j === marks.length - 1) || (!j && i === marks.length - 1))));
  const mask = MASKS[format.mask];
  const bytes = [];
  let value = 0;
  let filled = 0;
  for (let right = size - 1, up = true; right > 0; right -= 2, up = !up) {
    if (right === 6) right = 5; // 세로 타이밍 줄은 건너뛴다
    for (let n = 0; n < size; n++) {
      const y = up ? size - 1 - n : n;
      for (const x of [right, right - 1]) {
        if (fixed(x, y)) continue;
        value = value << 1 | (at(x, y) ^ (mask(x, y) === 0 ? 1 : 0));
        if (++filled === 8) {
          bytes.push(value);
          value = filled = 0;
        }
      }
    }
  }

  // 섞여 있는 블록을 풀고 하나씩 고친다
  const count = BLOCKS[format.level][version - 1];
  const ecc = ECC[format.level][version - 1];
  const short = Math.floor(bytes.length / count) - ecc;
  const longer = bytes.length % count; // 뒤쪽 블록 몇 개는 데이터가 한 바이트 길다
  const blocks = Array.from({ length: count }, () => []);
  let next = 0;
  for (let i = 0; i <= short; i++) {
    for (let b = 0; b < count; b++) if (i < short || b >= count - longer) blocks[b].push(bytes[next++]);
  }
  for (let i = 0; i < ecc; i++) for (const b of blocks) b.push(bytes[next++]);
  const data = [];
  for (const b of blocks) {
    const good = correct(b, ecc);
    if (!good) return null;
    data.push(...good.slice(0, -ecc));
  }
  return readText(data, version);
}

const textOf = (bytes, label) => new TextDecoder(label, { fatal: true }).decode(Uint8Array.from(bytes));

function readText(data, version) {
  let pos = 0;
  const take = (n) => {
    let v = 0;
    for (; n > 0; n--, pos++) v = v * 2 + ((data[pos >> 3] ?? 0) >> (7 - (pos & 7)) & 1);
    return v;
  };
  const left = () => data.length * 8 - pos;
  const grow = version < 10 ? 0 : 1;
  let out = '';
  while (left() >= 4) {
    const kind = take(4);
    if (!kind) break;
    if (kind === 7) { // ECI: 거의 언제나 UTF-8 이므로 번호만 넘긴다
      const head = take(8);
      if (head & 128) take(head & 64 ? 16 : 8);
      continue;
    }
    if (kind === 5) continue; // FNC1
    if (kind === 9) {
      take(8);
      continue;
    }
    if (kind === 3) { // 여러 장으로 나뉜 코드의 순번
      take(16);
      continue;
    }
    const width = { 1: [10, 12], 2: [9, 11], 4: [8, 16], 8: [8, 10] }[kind]?.[grow];
    if (!width) return null;
    let n = take(width);
    if (kind === 1) {
      for (; n > 0; n -= 3) {
        const digits = Math.min(3, n);
        out += String(take([0, 4, 7, 10][digits])).padStart(digits, '0');
      }
    } else if (kind === 2) {
      for (; n > 1; n -= 2) {
        const v = take(11);
        out += (ALNUM[Math.floor(v / 45)] ?? '') + ALNUM[v % 45];
      }
      if (n) out += ALNUM[take(6)] ?? '';
    } else if (kind === 4) {
      if (n * 8 > left()) return null;
      const bytes = Array.from({ length: n }, () => take(8));
      try {
        out += textOf(bytes, 'utf-8');
      } catch {
        out += String.fromCharCode(...bytes);
      }
    } else {
      if (n * 13 > left()) return null;
      const bytes = Array.from({ length: n }, () => {
        const v = take(13);
        const c = (Math.floor(v / 0xc0) << 8) + v % 0xc0;
        const s = c + (c < 0x1f00 ? 0x8140 : 0xc140);
        return [s >> 8, s & 255];
      }).flat();
      try { out += textOf(bytes, 'shift_jis'); } catch { return null; }
    }
  }
  return out || null;
}

/* ---------- 그림에서 칸으로 ---------- */

// 주변 평균보다 어두운 점을 검다고 본다. 그늘이 져도 견딘다
function threshold(gray, W, H) {
  const sums = new Uint32Array((W + 1) * (H + 1));
  for (let y = 0; y < H; y++) {
    for (let x = 0, row = 0; x < W; x++) {
      row += gray[y * W + x];
      sums[(y + 1) * (W + 1) + x + 1] = sums[y * (W + 1) + x + 1] + row;
    }
  }
  const r = Math.round(Math.max(W, H) / 12);
  const out = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    const y0 = Math.max(0, y - r);
    const y1 = Math.min(H, y + r + 1);
    for (let x = 0; x < W; x++) {
      const x0 = Math.max(0, x - r);
      const x1 = Math.min(W, x + r + 1);
      const sum = sums[y1 * (W + 1) + x1] - sums[y0 * (W + 1) + x1] - sums[y1 * (W + 1) + x0] + sums[y0 * (W + 1) + x0];
      out[y * W + x] = gray[y * W + x] * (x1 - x0) * (y1 - y0) < sum * 0.92 ? 1 : 0;
    }
  }
  return out;
}

// 검흰검흰검이 1:1:3:1:1 이면 한 칸의 크기, 아니면 0
function ratio(runs) {
  const unit = (runs[0] + runs[1] + runs[2] + runs[3] + runs[4]) / 7;
  const off = unit * 0.6;
  return unit >= 1 && Math.abs(runs[2] - 3 * unit) < 3 * off
    && [0, 1, 3, 4].every((i) => Math.abs(runs[i] - unit) < off) ? unit : 0;
}

// (x, y) 를 지나는 (dx, dy) 방향의 줄에서 가운데를 다시 잰다
function across(bin, W, H, x, y, dx, dy) {
  const black = (k) => {
    const px = x + dx * k;
    const py = y + dy * k;
    return px >= 0 && py >= 0 && px < W && py < H ? bin[py * W + px] : -1;
  };
  const runs = [0, 0, 0, 0, 0];
  let end = 0;
  for (const dir of [-1, 1]) {
    let k = dir < 0 ? 0 : 1;
    for (let part = 0; part < 3; part++) {
      const want = part === 1 ? 0 : 1;
      for (; black(k * dir) === want; k++) runs[2 + part * dir]++;
    }
    if (dir > 0) end = k;
  }
  const unit = ratio(runs);
  return unit ? { at: end - runs[4] - runs[3] - runs[2] / 2 - 0.5, unit } : null;
}

// 세 모서리의 큰 네모 후보
function finders(bin, W, H) {
  const found = [];
  const step = Math.max(1, Math.floor(H / 400));
  for (let y = 0; y < H; y += step) {
    const runs = [];
    let from = 0;
    for (let x = 1; x <= W; x++) {
      if (x < W && bin[y * W + x] === bin[y * W + from]) continue;
      runs.push(x - from);
      if (bin[y * W + from] && runs.length >= 5 && ratio(runs.slice(-5))) {
        const cx = Math.floor(x - runs.at(-1) - runs.at(-2) - runs.at(-3) / 2);
        const v = across(bin, W, H, cx, y, 0, 1);
        const cy = v && Math.round(y + v.at);
        const h = v && across(bin, W, H, cx, cy, 1, 0);
        if (h && h.unit / v.unit < 2 && v.unit / h.unit < 2) {
          const p = { x: cx + h.at + 0.5, y: y + v.at + 0.5, unit: (h.unit + v.unit) / 2, hits: 1 };
          const same = found.find((f) => Math.hypot(f.x - p.x, f.y - p.y) < f.unit * 2);
          if (same) {
            for (const key of ['x', 'y', 'unit']) same[key] += (p[key] - same[key]) / (same.hits + 1);
            same.hits++;
          } else found.push(p);
        }
      }
      from = x;
    }
  }
  return found.sort((a, b) => b.hits - a.hits).slice(0, 10);
}

// 칸 좌표의 네 점 from 이 그림의 네 점 to 로 가는 투시 변환
function transform(from, to) {
  const rows = from.flatMap(([u, v], i) => {
    const { x, y } = to[i];
    return [[u, v, 1, 0, 0, 0, -u * x, -v * x, x], [0, 0, 0, u, v, 1, -u * y, -v * y, y]];
  });
  for (let c = 0; c < 8; c++) {
    let p = c;
    for (let r = c; r < 8; r++) if (Math.abs(rows[r][c]) > Math.abs(rows[p][c])) p = r;
    [rows[c], rows[p]] = [rows[p], rows[c]];
    if (Math.abs(rows[c][c]) < 1e-9) return null;
    for (let r = 0; r < 8; r++) {
      if (r === c) continue;
      const k = rows[r][c] / rows[c][c];
      for (let i = c; i < 9; i++) rows[r][i] -= k * rows[c][i];
    }
  }
  const m = rows.map((r, i) => r[8] / r[i]);
  return (u, v) => {
    const d = m[6] * u + m[7] * v + 1;
    return { x: (m[0] * u + m[1] * v + m[2]) / d, y: (m[3] * u + m[4] * v + m[5]) / d };
  };
}

function readCorners(bin, W, H, tl, tr, bl, size) {
  const pixel = (p) => {
    const x = Math.floor(p.x);
    const y = Math.floor(p.y);
    return x >= 0 && y >= 0 && x < W && y < H ? bin[y * W + x] : 0;
  };
  const read = (far, fx, fy) => {
    const map = transform([[3.5, 3.5], [size - 3.5, 3.5], [3.5, size - 3.5], [fx, fy]], [tl, tr, bl, far]);
    return map && readGrid((x, y) => pixel(map(x + 0.5, y + 0.5)), size);
  };
  const ax = { x: (tr.x - tl.x) / (size - 7), y: (tr.y - tl.y) / (size - 7) }; // 가로 한 칸
  const ay = { x: (bl.x - tl.x) / (size - 7), y: (bl.y - tl.y) / (size - 7) };
  const flat = { x: tr.x + bl.x - tl.x, y: tr.y + bl.y - tl.y };
  if (size > 21) {
    // 오른쪽 아래의 작은 네모를 찾아 비스듬히 본 것을 바로잡는다
    const guess = { x: flat.x - 3 * ax.x - 3 * ay.x, y: flat.y - 3 * ax.y - 3 * ay.y };
    const reach = Math.min(10, 4 + size / 10);
    const spots = [];
    for (let v = -reach; v <= reach; v += 0.5) {
      for (let u = -reach; u <= reach; u += 0.5) {
        const c = { x: guess.x + u * ax.x + v * ay.x, y: guess.y + u * ax.y + v * ay.y };
        if (!pixel(c)) continue;
        let score = 0;
        for (let j = -2; j <= 2; j++) {
          for (let i = -2; i <= 2; i++) {
            const want = Math.max(Math.abs(i), Math.abs(j)) === 1 ? 0 : 1;
            score += pixel({ x: c.x + i * ax.x + j * ay.x, y: c.y + i * ax.y + j * ay.y }) === want ? 1 : 0;
          }
        }
        if (score >= 21) spots.push({ ...c, score, off: Math.hypot(u, v) });
      }
    }
    spots.sort((a, b) => b.score - a.score || a.off - b.off);
    const top = spots.filter((s) => s.score === spots[0].score && Math.hypot(s.x - spots[0].x, s.y - spots[0].y) < 2 * Math.hypot(ax.x, ax.y));
    if (top.length) {
      const mid = { x: top.reduce((s, p) => s + p.x, 0) / top.length, y: top.reduce((s, p) => s + p.y, 0) / top.length };
      const text = read(mid, size - 6.5, size - 6.5);
      if (text) return text;
    }
  }
  return read(flat, size - 3.5, size - 3.5);
}

// gray: 밝기 W x H. 읽은 글자를 돌려주고, 없으면 null
export function readQR(gray, W, H) {
  const bin = threshold(gray, W, H);
  const list = finders(bin, W, H);
  const sets = [];
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      for (let k = j + 1; k < list.length; k++) {
        const three = [list[i], list[j], list[k]];
        const units = three.map((p) => p.unit);
        if (Math.max(...units) > Math.min(...units) * 1.8) continue;
        // 가장 긴 변의 맞은편이 왼쪽 위 모서리다
        const far = (n) => Math.hypot(three[(n + 1) % 3].x - three[(n + 2) % 3].x, three[(n + 1) % 3].y - three[(n + 2) % 3].y);
        const n = [0, 1, 2].sort((a, b) => far(b) - far(a))[0];
        const tl = three[n];
        let [tr, bl] = [three[(n + 1) % 3], three[(n + 2) % 3]];
        if ((tr.x - tl.x) * (bl.y - tl.y) - (tr.y - tl.y) * (bl.x - tl.x) < 0) [tr, bl] = [bl, tr];
        const a = Math.hypot(tr.x - tl.x, tr.y - tl.y);
        const b = Math.hypot(bl.x - tl.x, bl.y - tl.y);
        const bend = Math.abs(far(n) / Math.hypot(a, b) - 1) + Math.abs(Math.log(a / b));
        if (bend > 0.7) continue;
        // 기울어 있으면 가로로 잰 칸이 실제보다 크게 나온다
        const turn = Math.atan2(tr.y - tl.y, tr.x - tl.x);
        const unit = (units[0] + units[1] + units[2]) / 3 * Math.max(Math.abs(Math.cos(turn)), Math.abs(Math.sin(turn)));
        sets.push({ tl, tr, bl, bend, version: ((a + b) / 2 / unit + 7 - 17) / 4 });
      }
    }
  }
  sets.sort((a, b) => a.bend - b.bend);
  for (const { tl, tr, bl, version } of sets.slice(0, 6)) {
    const near = [0, 1, -1, 2, -2].map((d) => Math.round(version) + d).filter((v) => v >= 1 && v <= MAX_VERSION);
    for (const v of near) {
      const text = readCorners(bin, W, H, tl, tr, bl, v * 4 + 17);
      if (text) return text;
    }
  }
  return null;
}
