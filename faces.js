// 미리보기 속 얼굴을 따라가는 노란 상자
import { SIZE, iou, keepBest } from './blazeface.js';
import { clamp, coverCrop } from './lib.js';

const INTERVAL = 100; // 1초에 10번까지
// 조각의 자리(0~1). 가운데부터 보고, 이웃한 조각은 서로 겹친다
const SPOTS = [[0.5, 0.5], [0.5, 0], [0, 0.5], [1, 0], [0.5, 1], [0, 0], [1, 0.5], [0, 1], [1, 1]];
const KEEP = 450; // 이만큼(ms) 안 보이면 상자를 지운다
const SMALL = 0.17; // 전체 화면에서 이보다 작은 얼굴은 놓치기 쉬워 따로 확대해 본다
const STICK = 1.25; // 다른 얼굴이 이만큼 더 나아야 타겟을 바꾼다
const TILE = 0.5; // 작은 얼굴을 찾으려고 확대해 보는 조각의 크기(짧은 변 기준)

// layer: 상자를 담을 요소. view(): 지금 찾을 화면 { aspect, digital, mirrored }, 쉬어야 하면 null
// onTarget(): 검출할 때마다 타겟 얼굴의 상자 { x, y, w } 를 알린다. 가운데 좌표는 0~1, w 는 화면 너비 기준. 없으면 null
export function startFaces({ video, layer, view, onTarget }) {
  const canvas = document.createElement('canvas');
  canvas.width = SIZE * 2;
  canvas.height = SIZE;
  const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: false });
  let tracks = []; // { x, y, w, h, hits, seen, el } 좌표는 크롭의 짧은 변을 1 로 본 값
  let target = null;
  let turn = 0;
  let spot = 0;
  let shape = '';

  const clear = () => {
    for (const t of tracks) t.el.remove();
    tracks = [];
    target = null;
    onTarget(null);
  };

  // 크고 가운데에 가까운 얼굴이 타겟이다. 비슷한 얼굴 사이를 오가지 않게 한번 고른 얼굴을 우선한다
  function choose(W, H) {
    const worth = (t) => t.w * (1 - 0.5 * Math.hypot(t.x + t.w / 2 - W / 2, t.y + t.h / 2 - H / 2) / Math.hypot(W / 2, H / 2))
      * (t === target ? STICK : 1);
    target = tracks.filter((t) => t.box).sort((a, b) => worth(b) - worth(a))[0] || null;
    for (const t of tracks) t.el.classList.toggle('target', t === target);
    onTarget(target && target.box);
  }

  // 첫 조각은 언제나 전체, 둘째는 따라가던 작은 얼굴 주변과 화면 곳곳을 번갈아 본다
  function regions(W, H) {
    const side = Math.max(W, H);
    const list = [{ x: (W - side) / 2, y: (H - side) / 2, side }];
    const small = tracks.filter((t) => t.w < SMALL * side);
    turn++;
    if (small.length && turn % 2) {
      const x0 = Math.min(...small.map((t) => t.x));
      const y0 = Math.min(...small.map((t) => t.y));
      const x1 = Math.max(...small.map((t) => t.x + t.w));
      const y1 = Math.max(...small.map((t) => t.y + t.h));
      const s = Math.max((x1 - x0) * 1.4, (y1 - y0) * 1.4, ...small.map((t) => t.w * 4));
      list.push({ x: (x0 + x1 - s) / 2, y: (y0 + y1 - s) / 2, side: s });
    } else {
      const [u, v] = SPOTS[spot++ % SPOTS.length];
      list.push({ x: u * (W - TILE), y: v * (H - TILE), side: TILE });
    }
    return list;
  }

  function grab(crop, k, list) {
    ctx.imageSmoothingQuality = 'medium';
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    list.forEach((r, n) => {
      // 조각이 크롭을 벗어난 부분은 검게 둔다
      const x0 = Math.max(0, r.x);
      const y0 = Math.max(0, r.y);
      const w = Math.min(crop.w / k, r.x + r.side) - x0;
      const h = Math.min(crop.h / k, r.y + r.side) - y0;
      const s = SIZE / r.side;
      ctx.drawImage(video, crop.x + x0 * k, crop.y + y0 * k, w * k, h * k, n * SIZE + (x0 - r.x) * s, (y0 - r.y) * s, w * s, h * s);
    });
    return ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  }

  function follow(found, now, W, H, mirrored) {
    const fresh = [];
    for (const f of found) {
      const old = tracks.filter((t) => !fresh.includes(t))
        .map((t) => ({ t, near: iou(t, f) })).sort((a, b) => b.near - a.near)[0];
      if (old?.near > 0.15) {
        const { t } = old;
        for (const key of ['x', 'y', 'w', 'h']) t[key] += (f[key] - t[key]) * 0.7;
        t.hits++;
        t.seen = now;
        fresh.push(t);
      } else {
        const t = { ...f, hits: 1, seen: now, el: document.createElement('div') };
        tracks.push(t);
        fresh.push(t);
      }
    }
    tracks = tracks.filter((t) => {
      if (now - t.seen <= KEEP) return true;
      t.el.remove();
      return false;
    });
    for (const t of tracks) {
      if (t.hits < 2) continue; // 한 번만 스친 것은 얼굴로 치지 않는다
      // 검출기는 이마와 턱 사이만 잡으므로 머리를 감싸도록 조금 키운다
      const s = Math.max(t.w, t.h) * 1.2;
      const x = t.x + t.w / 2 - s / 2;
      const y = t.y + t.h * 0.46 - s / 2;
      const left = mirrored ? W - x - s : x;
      t.box = { x: (left + s / 2) / W, y: (y + s / 2) / H, w: s / W };
      Object.assign(t.el.style, {
        left: `${left / W * 100}%`, top: `${y / H * 100}%`,
        width: `${s / W * 100}%`, height: `${s / H * 100}%`,
      });
      if (!t.el.parentNode) layer.append(t.el);
    }
    choose(W, H);
  }

  let worker = null;
  let answer = null;
  const ask = (message, transfer) => new Promise((resolve, reject) => {
    answer = (data) => (data.error ? reject(new Error(data.error)) : resolve(data));
    worker.postMessage(message, transfer);
  });

  async function start() {
    worker = new Worker(new URL('./face-worker.js', import.meta.url), { type: 'module' });
    await new Promise((resolve, reject) => {
      answer = (data) => (data.ready ? resolve() : reject(new Error(data.error)));
      worker.onmessage = (e) => answer(e.data);
      worker.onerror = (e) => {
        e.preventDefault();
        reject(new Error(e.message || '얼굴 검출기를 열지 못했습니다'));
      };
    });
    worker.onerror = (e) => {
      e.preventDefault();
      answer({ error: e.message || '얼굴 검출 오류' });
    };
  }

  async function tick() {
    const v = view();
    if (!v) {
      clear();
      return 250;
    }
    if (!worker) await start();
    const began = performance.now();
    const crop = coverCrop(video.videoWidth, video.videoHeight, v.aspect, v.digital);
    if (!(crop.w > 0 && crop.h > 0)) return 250;
    const k = Math.min(crop.w, crop.h);
    const W = crop.w / k;
    const H = crop.h / k;
    const now = [video.srcObject?.id, v.aspect, v.mirrored].join();
    if (now !== shape) clear(); // 카메라나 비율이 바뀌면 처음부터
    shape = now;

    const list = regions(W, H);
    const data = grab(crop, k, list);
    const { found } = await ask({ data, minScores: [0.5, 0.65] }, [data.buffer]);
    const after = view();
    if (!after || [video.srcObject?.id, after.aspect, after.mirrored].join() !== shape) return 0;
    // 기다리는 사이에 배율이 바뀌었으면 가운데를 기준으로 맞춘다
    const grow = after.digital / v.digital;
    const faces = keepBest(found.flatMap((boxes, n) => boxes.map((f) => ({
      score: f.score,
      x: (list[n].x + f.x * list[n].side - W / 2) * grow + W / 2,
      y: (list[n].y + f.y * list[n].side - H / 2) * grow + H / 2,
      w: f.w * list[n].side * grow,
      h: f.h * list[n].side * grow,
    })))).filter((f) => f.x + f.w / 2 > 0 && f.x + f.w / 2 < W && f.y + f.h / 2 > 0 && f.y + f.h / 2 < H);
    follow(faces, performance.now(), W, H, v.mirrored);
    const took = performance.now() - began;
    return clamp(INTERVAL - took, took * 0.5, INTERVAL); // 느린 기기에서는 쉬는 시간을 늘린다
  }

  (async () => {
    try {
      for (;;) {
        const wait = await tick();
        await new Promise((r) => setTimeout(r, wait));
      }
    } catch (err) {
      // 얼굴 상자만 없어지고 카메라는 그대로 쓴다
      console.warn('얼굴 인식을 끕니다', err);
      clear();
      worker?.terminate();
    }
  })();
}
