/** esbuild inject：为浏览器运行时补齐后端用到的全局量 */
import { Buf } from './buffer.js';

export const Buffer = Buf;
export const process = {
  env: {
    QIDIAN_NO_LISTEN: '1',
    PORT: '38610',
  },
  platform: 'android',
  version: '',
};
export const __dirname = '/assets/web';
