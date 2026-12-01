export function join(...parts) {
  return parts.filter(Boolean).join('/').replace(/\/{2,}/g, '/');
}
export function extname(p) {
  const m = /\.([a-z0-9]+)$/i.exec(String(p));
  return m ? `.${m[1]}` : '';
}
export function dirname(p) {
  return String(p).replace(/\/[^/]*$/, '');
}
export default { join, extname, dirname };
