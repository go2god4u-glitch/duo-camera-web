// 얼굴 검출을 화면과 따로 돌려 미리보기가 끊기지 않게 한다
import { SIZE, parseModel, detect } from './blazeface.js';

const loading = fetch(new URL('./models/blazeface.bin', import.meta.url)).then(async (res) => {
  if (!res.ok) throw new Error(`얼굴 모델 ${res.status}`);
  return parseModel(await res.arrayBuffer());
});
loading.then(() => postMessage({ ready: true }), (err) => postMessage({ error: err.message }));

// data: 가로로 이어 붙인 SIZE x SIZE RGBA 그림들, minScores: 그림마다 필요한 점수
addEventListener('message', async ({ data: { data, minScores } }) => {
  try {
    const model = await loading;
    const row = SIZE * minScores.length * 4;
    postMessage({
      found: minScores.map((min, n) => {
        const input = new Float32Array(SIZE * SIZE * 3);
        for (let y = 0, o = 0; y < SIZE; y++) {
          for (let x = 0, i = y * row + n * SIZE * 4; x < SIZE; x++, i += 4) {
            input[o++] = data[i] / 127.5 - 1;
            input[o++] = data[i + 1] / 127.5 - 1;
            input[o++] = data[i + 2] / 127.5 - 1;
          }
        }
        return detect(model, input, min);
      }),
    });
  } catch (err) {
    postMessage({ error: err.message });
  }
});
