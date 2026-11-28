export function packLines({ coordinates }) {
  const offsets = new Uint32Array(coordinates.length + 1);
  for (let i = 0; i < coordinates.length; i++)
    offsets[i + 1] = offsets[i] + coordinates[i].length;
  const coords = new Float64Array(offsets.at(-1) * 2);
  let k = 0;
  for (const line of coordinates)
    for (const [x, y] of line) {
      coords[k++] = x;
      coords[k++] = y;
    }
  return { coords, offsets };
}
export function unpackLines({ coords, offsets }) {
  if (
    !(coords instanceof Float64Array) ||
    !(offsets instanceof Uint32Array) ||
    !offsets.length ||
    offsets[0] !== 0 ||
    offsets.at(-1) * 2 !== coords.length
  )
    throw new Error("Invalid regional line buffers");
  const coordinates = [];
  for (let i = 1; i < offsets.length; i++) {
    if (offsets[i] < offsets[i - 1]) throw new Error("Invalid line offsets");
    const line = [];
    for (let j = offsets[i - 1]; j < offsets[i]; j++)
      line.push([coords[j * 2], coords[j * 2 + 1]]);
    coordinates.push(line);
  }
  return { type: "MultiLineString", coordinates };
}
export function lineTransfers({ coords, offsets }) {
  return [coords.buffer, offsets.buffer];
}
export function copyLines({ coords, offsets }) {
  return { coords: coords.slice(), offsets: offsets.slice() };
}
const faces = ["+X", "-X", "+Y", "-Y", "+Z", "-Z"];
export function packCells(cells) {
  const data = new Uint32Array(cells.length * 4);
  let k = 0;
  for (const { face, level, i, j } of cells) {
    data[k++] = faces.indexOf(face);
    data[k++] = level;
    data[k++] = i;
    data[k++] = j;
  }
  return data;
}
export function unpackCells(data) {
  if (!(data instanceof Uint32Array) || data.length % 4)
    throw new Error("Invalid regional cell buffer");
  const cells = [];
  for (let k = 0; k < data.length; k += 4) {
    const face = faces[data[k]],
      level = data[k + 1],
      i = data[k + 2],
      j = data[k + 3];
    if (!face) throw new Error("Invalid cube face");
    cells.push({
      face,
      level,
      i,
      j,
      key: face + ":" + level + ":" + i + ":" + j,
    });
  }
  return cells;
}
