// QR 코드 읽기를 화면과 따로 돌려 미리보기가 끊기지 않게 한다
import { readQR } from './qr.js';

addEventListener('message', ({ data: { data, w, h } }) => {
  const gray = new Uint8Array(w * h);
  for (let i = 0, p = 0; i < gray.length; i++, p += 4) gray[i] = (data[p] * 77 + data[p + 1] * 150 + data[p + 2] * 29) >> 8;
  let text = null;
  try { text = readQR(gray, w, h); } catch { /* 망가진 코드는 없는 것으로 친다 */ }
  postMessage(text);
});
