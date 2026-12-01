/** 原生层已解压响应，这里只需保证接口存在（正常路径不会被调用） */
function passthrough() {
  return { on() { return this; }, pipe() { return this; }, resume() { return this; } };
}
export const createGunzip = passthrough;
export const createInflate = passthrough;
export const createBrotliDecompress = passthrough;
export default { createGunzip, createInflate, createBrotliDecompress };
