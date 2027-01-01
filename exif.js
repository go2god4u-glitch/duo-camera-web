// JPEG 의 EXIF(APP1)를 읽고 쓴다. 아는 값만 쓰고, 모르는 값은 칸 자체를 만들지 않는다

const ASCII = 2;
const SHORT = 3;
const LONG = 4;
const RATIONAL = 5; // [분자, 분모]
const UNDEFINED = 7;

// 태그 번호 순서여야 한다
const MAIN = {
  Make: [0x010f, ASCII],
  Model: [0x0110, ASCII],
  Orientation: [0x0112, SHORT],
  Software: [0x0131, ASCII],
  DateTime: [0x0132, ASCII],
  ExifIFD: [0x8769, LONG],
};
const DETAIL = {
  ExposureTime: [0x829a, RATIONAL],
  FNumber: [0x829d, RATIONAL],
  ISOSpeedRatings: [0x8827, SHORT],
  ExifVersion: [0x9000, UNDEFINED],
  DateTimeOriginal: [0x9003, ASCII],
  DateTimeDigitized: [0x9004, ASCII],
  OffsetTime: [0x9010, ASCII],
  OffsetTimeOriginal: [0x9011, ASCII],
  OffsetTimeDigitized: [0x9012, ASCII],
  FocalLength: [0x920a, RATIONAL],
  FocalLengthIn35mmFilm: [0xa405, SHORT],
  LensMake: [0xa433, ASCII],
  LensModel: [0xa434, ASCII],
};
// 센서 사진에서 옮겨 오는 값. 위치와 방향은 옮기지 않는다
const KEPT = [
  'Make', 'Model', 'ExposureTime', 'FNumber', 'ISOSpeedRatings', 'FocalLength', 'FocalLengthIn35mmFilm', 'LensMake', 'LensModel',
];

const TIFF = 10; // FF E1, 길이 2, 'Exif\0\0' 다음
const text = new TextEncoder();
const p2 = (n) => String(n).padStart(2, '0');

function encode(type, value) {
  if (type === ASCII) return text.encode(`${value}\0`); // 렌즈 이름이 한글이면 UTF-8 로 들어간다
  if (type === UNDEFINED) return text.encode(value);
  const numbers = [value].flat();
  const out = new Uint8Array(numbers.length * (type === SHORT ? 2 : 4));
  const view = new DataView(out.buffer);
  numbers.forEach((n, i) => (type === SHORT ? view.setUint16(i * 2, n) : view.setUint32(i * 4, n)));
  return out;
}

// 표 하나를 at(TIFF 머리 기준)에 놓을 바이트로 만든다. 4바이트를 넘는 값은 표 바로 뒤에 둔다
function table(tags, values, at) {
  const rows = Object.keys(tags).filter((k) => values[k] !== undefined)
    .map((k) => ({ tag: tags[k][0], type: tags[k][1], data: encode(tags[k][1], values[k]) }));
  const even = (n) => n + n % 2;
  let end = 2 + rows.length * 12 + 4;
  const out = new Uint8Array(end + rows.reduce((n, r) => n + (r.data.length > 4 ? even(r.data.length) : 0), 0));
  const view = new DataView(out.buffer);
  view.setUint16(0, rows.length);
  rows.forEach(({ tag, type, data }, i) => {
    const row = 2 + i * 12;
    view.setUint16(row, tag);
    view.setUint16(row + 2, type);
    view.setUint32(row + 4, data.length / { [SHORT]: 2, [LONG]: 4, [RATIONAL]: 8 }[type] || data.length);
    if (data.length <= 4) {
      out.set(data, row + 8);
    } else {
      view.setUint32(row + 8, at + end);
      out.set(data, end);
      end += even(data.length);
    }
  });
  return out;
}

// info 에는 기기나 센서 사진이 실제로 알려 준 값만 넣는다
export function exifSegment(d, info = {}) {
  const date = `${d.getFullYear()}:${p2(d.getMonth() + 1)}:${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`;
  const off = -d.getTimezoneOffset();
  const zone = `${off < 0 ? '-' : '+'}${p2(Math.floor(Math.abs(off) / 60))}:${p2(Math.abs(off) % 60)}`;
  const values = {
    ...info,
    Orientation: 1, // 캔버스에 이미 바로 세워 그렸다
    Software: 'DuoCamera',
    DateTime: date,
    ExifVersion: '0232',
    DateTimeOriginal: date,
    DateTimeDigitized: date,
    OffsetTime: zone,
    OffsetTimeOriginal: zone,
    OffsetTimeDigitized: zone,
    ExifIFD: 0,
  };
  const first = 8;
  values.ExifIFD = first + table(MAIN, values, first).length;
  const main = table(MAIN, values, first);
  const detail = table(DETAIL, values, values.ExifIFD);

  const out = new Uint8Array(TIFF + first + main.length + detail.length);
  const view = new DataView(out.buffer);
  view.setUint16(0, 0xffe1);
  view.setUint16(2, out.length - 2);
  out.set(text.encode('Exif\0\0MM\0*'), 4);
  view.setUint32(TIFF + 4, first);
  out.set(main, TIFF + first);
  out.set(detail, TIFF + values.ExifIFD);
  return out;
}

const bytes = async (blob, from, to) => new Uint8Array(await blob.slice(from, to).arrayBuffer());

// 그림 앞에 붙은 APP 조각들의 자리 [{ from, to, exif }]. JPEG 이 아니면 null
async function segments(blob) {
  const head = await bytes(blob, 0, 2);
  if (head[0] !== 0xff || head[1] !== 0xd8) return null;
  const list = [];
  for (let from = 2; ;) {
    const b = await bytes(blob, from, from + 10);
    if (b.length < 10 || b[0] !== 0xff || b[1] < 0xe0 || b[1] > 0xef) return list;
    const to = from + 2 + b[2] * 256 + b[3];
    list.push({ from, to, exif: b[1] === 0xe1 && String.fromCharCode(...b.slice(4)) === 'Exif\0\0' });
    from = to;
  }
}

// 브라우저가 넣어 둔 EXIF 가 있으면 빼고 우리 것을 맨 앞에 넣는다. 그림은 다시 압축하지 않는다
export async function withExif(jpeg, date, info) {
  const list = await segments(jpeg);
  if (!list) return jpeg;
  const kept = list.filter((s) => !s.exif).map((s) => jpeg.slice(s.from, s.to));
  return new Blob([jpeg.slice(0, 2), exifSegment(date, info), ...kept, jpeg.slice(list.at(-1)?.to ?? 2)], { type: 'image/jpeg' });
}

// 촬영 정보(KEPT)를 읽는다. 없거나 깨졌으면 그 값만 빠진다
export async function readExif(blob) {
  const found = {};
  try {
    const at = (await segments(blob))?.find((s) => s.exif);
    if (!at) return found;
    const data = await bytes(blob, at.from + TIFF, at.to);
    const view = new DataView(data.buffer);
    const little = view.getUint16(0) === 0x4949;
    const u16 = (p) => view.getUint16(p, little);
    const u32 = (p) => view.getUint32(p, little);
    const walk = (tags, start) => {
      const names = new Map(Object.entries(tags).map(([name, [tag, type]]) => [tag, { name, type }]));
      for (let i = 0; i < u16(start); i++) {
        const row = start + 2 + i * 12;
        const known = names.get(u16(row));
        if (!known || u16(row + 2) !== known.type) continue;
        const { name, type } = known;
        const count = u32(row + 4);
        if (type === ASCII) {
          const from = count > 4 ? u32(row + 8) : row + 8;
          const value = new TextDecoder().decode(data.subarray(from, from + count)).replace(/\0[^]*$/, '').trim();
          if (value) found[name] = value;
        } else if (type === SHORT) {
          if (u16(row + 8)) found[name] = u16(row + 8);
        } else if (type === LONG) {
          found[name] = u32(row + 8);
        } else if (type === RATIONAL) {
          const value = [u32(u32(row + 8)), u32(u32(row + 8) + 4)];
          if (value[0] && value[1]) found[name] = value;
        }
      }
    };
    walk(MAIN, u32(4));
    if (found.ExifIFD) walk(DETAIL, found.ExifIFD);
  } catch (err) {
    console.warn('EXIF', err);
  }
  return Object.fromEntries(KEPT.filter((k) => found[k] !== undefined).map((k) => [k, found[k]]));
}
