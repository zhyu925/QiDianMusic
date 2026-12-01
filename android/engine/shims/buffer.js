/** 最小 Buffer 实现：覆盖后端实际用到的 from / concat / byteLength / toString / equals */

export class Buf extends Uint8Array {
  static from(value, enc = 'utf8') {
    if (typeof value === 'string') {
      if (enc === 'base64') {
        const bin = atob(value);
        const out = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
        return new Buf(out);
      }
      if (enc === 'hex') {
        const out = new Uint8Array(Math.floor(value.length / 2));
        for (let i = 0; i < out.length; i++) out[i] = parseInt(value.slice(i * 2, i * 2 + 2), 16);
        return new Buf(out);
      }
      return new Buf(new TextEncoder().encode(value));
    }
    if (value instanceof ArrayBuffer) return new Buf(new Uint8Array(value));
    if (value == null) return new Buf(0);
    return new Buf(value);
  }

  static concat(list) {
    let total = 0;
    for (const b of list) total += b.length;
    const out = new Uint8Array(total);
    let off = 0;
    for (const b of list) {
      out.set(b, off);
      off += b.length;
    }
    return new Buf(out);
  }

  static byteLength(value) {
    return new TextEncoder().encode(String(value == null ? '' : value)).length;
  }

  static isBuffer(v) {
    return v instanceof Buf;
  }

  static alloc(n) {
    return new Buf(n);
  }

  toString(enc = 'utf8') {
    if (enc === 'base64' || enc === 'latin1' || enc === 'binary') {
      let s = '';
      for (let i = 0; i < this.length; i++) s += String.fromCharCode(this[i]);
      return enc === 'base64' ? btoa(s) : s;
    }
    if (enc === 'hex') {
      let s = '';
      for (let i = 0; i < this.length; i++) s += this[i].toString(16).padStart(2, '0');
      return s;
    }
    return new TextDecoder(enc === 'utf-8' ? 'utf-8' : enc).decode(this);
  }

  equals(other) {
    if (!other || this.length !== other.length) return false;
    for (let i = 0; i < this.length; i++) if (this[i] !== other[i]) return false;
    return true;
  }

  slice(...args) {
    return new Buf(super.slice(...args));
  }

  subarray(...args) {
    return new Buf(super.subarray(...args));
  }
}

export default Buf;
