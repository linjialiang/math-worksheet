/*
 * 种子编解码：W2 = 设置代码 + 随机号 + 校验
 * 设置代码优先使用 worksheet-data.js 中的 1 位预设代码；
 * 自定义设置退回 17 位完整设置段。兼容旧版 W1 完整种子和纯数字种子。
 */
(function(){
  'use strict';

  const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  const V1 = 'W1', V2 = 'W2';
  const SETTINGS_LEN = 17;
  const RANDOM_LEN = 7;
  const CHECK_LEN_W1 = 3;
  const CHECK_LEN_W2 = 2;
  const TOTAL_W1 = SETTINGS_LEN + RANDOM_LEN + CHECK_LEN_W1;
  const TOTAL_W2_SHORT = 1 + RANDOM_LEN + CHECK_LEN_W2;
  const TOTAL_W2_FULL = SETTINGS_LEN + RANDOM_LEN + CHECK_LEN_W2;

  const SECTION_KEYS = ['basic','solid','extend'];
  const OPS_ORDER = ['+','-','*','/'];
  const SECTION_FIELDS = [
    ['on',1], ['count',7], ['N',7], ['opsMask',4],
    ['maxL',2], ['maxR',2], ['randomN',1], ['mixed',1],
    ['opBlank',1], ['compare',1]
  ];
  const SETTINGS_BITS = 3 + SECTION_KEYS.length *
    SECTION_FIELDS.reduce((a, f) => a + f[1], 0);

  const clampInt = (v, lo, hi) => Math.max(lo, Math.min(hi, v | 0));

  function opsToMask(ops){
    let m = 0;
    (ops || []).forEach(o => {
      const i = OPS_ORDER.indexOf(o);
      if(i >= 0) m |= (1 << i);
    });
    return m || 3;
  }
  function maskToOps(mask){
    const out = OPS_ORDER.filter((_, i) => mask & (1 << i));
    return out.length ? out : ['+','-'];
  }
  function encodeBase32(bits, len){
    let v = bits, s = '';
    for(let i = 0; i < len; i++){
      s = ALPHABET[Number(v & 31n)] + s;
      v >>= 5n;
    }
    return s;
  }
  function decodeBase32(str){
    let v = 0n;
    for(const ch of str){
      let c = ch.toUpperCase();
      if(c === 'I' || c === 'L') c = '1';
      else if(c === 'O') c = '0';
      const i = ALPHABET.indexOf(c);
      if(i < 0) return null;
      v = (v << 5n) | BigInt(i);
    }
    return v;
  }
  function hash(str){
    let h = 2166136261;
    for(let i = 0; i < str.length; i++){
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }
  const checksum15 = str => (hash(str) >>> 17) & 0x7fff;
  const checksum10 = str => (hash(str) >>> 17) & 0x3ff;

  function packSettings(data){
    const sections = data.sections || [];
    const fields = [[clampInt((data.pages | 0) || 1, 1, 5) - 1, 3]];
    SECTION_KEYS.forEach(key => {
      const s = sections.find(x => x.key === key) || {};
      fields.push([s.on !== false ? 1 : 0, 1]);
      fields.push([clampInt(s.count | 0, 0, 100), 7]);
      fields.push([clampInt((s.N | 0) || 20, 2, 99), 7]);
      fields.push([opsToMask(s.ops), 4]);
      fields.push([clampInt((s.maxL | 0) || 1, 1, 3) - 1, 2]);
      fields.push([clampInt((s.maxR | 0) || 1, 1, 3) - 1, 2]);
      fields.push([s.randomN ? 1 : 0, 1]);
      fields.push([s.mixed ? 1 : 0, 1]);
      fields.push([s.opBlank ? 1 : 0, 1]);
      fields.push([s.compare ? 1 : 0, 1]);
    });
    let v = 0n;
    fields.forEach(([val, bits]) => {
      v = (v << BigInt(bits)) | BigInt(val & ((1 << bits) - 1));
    });
    return v;
  }

  function unpackSettings(v){
    let pos = 0;
    const read = n => {
      const shift = BigInt(SETTINGS_BITS - pos - n);
      const val = Number((v >> shift) & ((1n << BigInt(n)) - 1n));
      pos += n;
      return val;
    };
    const pages = clampInt(read(3) + 1, 1, 5);
    const sections = [];
    SECTION_KEYS.forEach(key => {
      sections.push({
        key,
        on: !!read(1),
        count: clampInt(read(7), 0, 100),
        N: clampInt(read(7), 2, 99),
        ops: maskToOps(read(4)),
        maxL: clampInt(read(2) + 1, 1, 3),
        maxR: clampInt(read(2) + 1, 1, 3),
        randomN: !!read(1),
        mixed: !!read(1),
        opBlank: !!read(1),
        compare: !!read(1)
      });
    });
    return { pages, sections };
  }

  let presetSource = null;
  let presetByBits = null;
  let presetByCode = null;
  function preparePresets(presets){
    if(presetSource === presets) return;
    presetSource = presets;
    presetByBits = new Map();
    presetByCode = new Map();
    (presets || []).forEach(p => {
      presetByBits.set(packSettings(p).toString(), p);
      presetByCode.set(p.code, p);
    });
  }

  function clonePreset(p){
    return {
      pages: p.pages,
      sections: (p.sections || []).map(s => Object.assign({}, s, { ops: (s.ops || []).slice() }))
    };
  }

  function build(data, presets){
    preparePresets(presets);
    const src = data || {};
    const bits = packSettings(src);
    const preset = presetByBits.get(bits.toString());
    const token = preset ? preset.code : encodeBase32(bits, SETTINGS_LEN);
    const randomCode = encodeBase32(BigInt((Number(src.seed) || 0) >>> 0), RANDOM_LEN);
    const checkCode = encodeBase32(BigInt(checksum10(V2 + token + randomCode)), CHECK_LEN_W2);
    return V2 + '-' + token + '-' + randomCode + '-' + checkCode;
  }

  function parse(value, presets){
    if(value == null) return null;
    preparePresets(presets);
    let raw = String(value).trim().toUpperCase().replace(/[^0-9A-Z]/g, '');
    if(!raw) return null;
    raw = raw.replace(/[IL]/g, '1').replace(/O/g, '0');

    if(/^\d+$/.test(raw)){
      const n = Number(raw);
      if(!Number.isSafeInteger(n) || n < 0 || n > 4294967295) return null;
      return { kind:'random', seed: n >>> 0 };
    }

    if(raw.indexOf(V1) === 0){
      const body = raw.slice(V1.length);
      if(body.length !== TOTAL_W1) return null;
      const settingsCode = body.slice(0, SETTINGS_LEN);
      const randomCode = body.slice(SETTINGS_LEN, SETTINGS_LEN + RANDOM_LEN);
      const checkCode = body.slice(SETTINGS_LEN + RANDOM_LEN);
      const sBits = decodeBase32(settingsCode);
      const rBits = decodeBase32(randomCode);
      const cBits = decodeBase32(checkCode);
      if(sBits === null || rBits === null || cBits === null) return null;
      if(sBits >= (1n << BigInt(SETTINGS_BITS))) return null;
      if(rBits >= (1n << 32n)) return null;
      if(Number(cBits) !== checksum15(V1 + settingsCode + randomCode)) return null;
      const unpacked = unpackSettings(sBits);
      return { kind:'full', pages: unpacked.pages, sections: unpacked.sections, seed: Number(rBits) >>> 0, version:1 };
    }

    if(raw.indexOf(V2) !== 0) return null;
    const body = raw.slice(V2.length);
    if(body.length !== TOTAL_W2_SHORT && body.length !== TOTAL_W2_FULL) return null;
    const short = body.length === TOTAL_W2_SHORT;
    const tokenLen = short ? 1 : SETTINGS_LEN;
    const token = body.slice(0, tokenLen);
    const randomCode = body.slice(tokenLen, tokenLen + RANDOM_LEN);
    const checkCode = body.slice(tokenLen + RANDOM_LEN);
    const rBits = decodeBase32(randomCode);
    const cBits = decodeBase32(checkCode);
    if(rBits === null || cBits === null) return null;
    if(rBits >= (1n << 32n)) return null;
    if(Number(cBits) !== checksum10(V2 + token + randomCode)) return null;

    if(short){
      const preset = presetByCode.get(token);
      if(!preset) return null;
      const cloned = clonePreset(preset);
      return { kind:'full', pages: cloned.pages, sections: cloned.sections, seed: Number(rBits) >>> 0, version:2, preset: preset.code };
    }

    const sBits = decodeBase32(token);
    if(sBits === null || sBits >= (1n << BigInt(SETTINGS_BITS))) return null;
    const unpacked = unpackSettings(sBits);
    return { kind:'full', pages: unpacked.pages, sections: unpacked.sections, seed: Number(rBits) >>> 0, version:2 };
  }

  window.SeedCodec = { build, parse };
})();
