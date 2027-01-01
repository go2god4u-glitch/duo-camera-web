// 미리보기의 밝기를 재고 QR 코드를 찾는다
import { coverCrop } from './lib.js';

const INTERVAL = 250;
const SIDE = 640; // QR 코드를 찾을 그림의 긴 변
const SMALL = 32; // 밝기를 잴 그림의 한 변

// view(): 지금 화면 { aspect, digital }, 쉬어야 하면 null. wantCode(): QR 코드를 찾을지
// onLight(평균 밝기 0~255), onCode(글자 또는 null)
export function startScene({ video, view, wantCode, onLight, onCode }) {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
  let worker = null;
  let broken = false;
  let waiting = false;

  const pixels = (crop, w, h) => {
    canvas.width = w;
    canvas.height = h;
    ctx.drawImage(video, crop.x, crop.y, crop.w, crop.h, 0, 0, w, h);
    return ctx.getImageData(0, 0, w, h).data;
  };

  function open() {
    worker = new Worker(new URL('./qr-worker.js', import.meta.url), { type: 'module' });
    worker.onmessage = (e) => {
      waiting = false;
      if (view() && wantCode()) onCode(e.data);
    };
    worker.onerror = (e) => {
      e.preventDefault();
      console.warn('QR 코드 인식을 끕니다', e.message);
      broken = true;
      worker.terminate();
    };
  }

  function tick() {
    const v = view();
    if (!v) return;
    const crop = coverCrop(video.videoWidth, video.videoHeight, v.aspect, v.digital);
    const small = pixels(crop, SMALL, SMALL);
    let sum = 0;
    for (let i = 0; i < small.length; i += 4) sum += small[i] * 0.3 + small[i + 1] * 0.59 + small[i + 2] * 0.11;
    onLight(sum / (SMALL * SMALL));

    if (!wantCode() || broken || waiting) return;
    if (!worker) open();
    const k = Math.min(1, SIDE / Math.max(crop.w, crop.h));
    const w = Math.round(crop.w * k);
    const h = Math.round(crop.h * k);
    const data = pixels(crop, w, h);
    waiting = true;
    worker.postMessage({ data, w, h }, [data.buffer]);
  }

  setInterval(() => {
    try {
      tick();
    } catch (err) {
      console.warn('장면 분석', err);
    }
  }, INTERVAL);
}
