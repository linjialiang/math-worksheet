/*
 * 种子编解码：W2 = 设置代码 + 随机号 + 校验
 * 标准 100 题卷使用固定 2 位短码；其他设置退回 17 位完整设置段。
 * 兼容旧版 1 位预设短码、W1 完整种子和纯数字种子。
 */
(function(){
  'use strict';

  const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  const V1 = 'W1', V2 = 'W2';
  const SETTINGS_LEN = 17;
  const SHORT_SETTINGS_LEN = 2;
  const RANDOM_LEN = 7;
  const CHECK_LEN_W1 = 3;
  const CHECK_LEN_W2 = 2;
  const TOTAL_W1 = SETTINGS_LEN + RANDOM_LEN + CHECK_LEN_W1;
  const TOTAL_W2_LEGACY_SHORT = 1 + RANDOM_LEN + CHECK_LEN_W2;
  const TOTAL_W2_SHORT = SHORT_SETTINGS_LEN + RANDOM_LEN + CHECK_LEN_W2;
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
  let presetByCode = null;
  function preparePresets(presets){
    if(presetSource === presets) return;
    presetSource = presets;
    presetByCode = new Map();
    (presets || []).forEach(p => presetByCode.set(p.code, p));
  }

  function clonePreset(p){
    return {
      pages: p.pages,
      sections: (p.sections || []).map(s => Object.assign({}, s, { ops: (s.ops || []).slice() }))
    };
  }

  const SHAPE_KEYS = ['maxL','maxR','randomN','mixed','opBlank','compare'];

  // 标准 100 题卷 -> 固定 2 位短码；不满足条件返回 null（走 17 位完整设置段）
  function encodeShortSettings(data, shortMap){
    if(!shortMap) return null;
    const templates = shortMap.countTemplates || [];
    const ranges = shortMap.ranges || [];
    const opsList = shortMap.ops || [];
    const defaults = shortMap.sectionDefaults || {};
    if(!templates.length || !ranges.length || !opsList.length) return null;

    const src = data || {};
    if(clampInt(src.pages | 0 || 1, 1, 5) !== 1) return null;

    const sections = src.sections || [];
    const find = key => sections.find(x => x && x.key === key);
    const b = find('basic'), s = find('solid'), e = find('extend');
    if(!b || !s || !e || b.on === false) return null;

    const ti = templates.findIndex(t =>
      (b.count | 0) === t.basic &&
      (s.count | 0) === t.solid &&
      (e.count | 0) === t.extend &&
      (s.on !== false) === !!t.solidOn &&
      (e.on !== false) === !!t.extendOn
    );
    if(ti < 0) return null;

    const N = clampInt(b.N | 0, 2, 99);
    const ri = ranges.indexOf(N);
    if(ri < 0 || (s.N | 0) !== N || (e.N | 0) !== N) return null;

    const mask = opsToMask(b.ops);
    if(opsToMask(s.ops) !== mask || opsToMask(e.ops) !== mask) return null;
    const oi = opsList.findIndex(o => opsToMask(o) === mask);
    if(oi < 0) return null;

    const pairs = [['basic', b], ['solid', s], ['extend', e]];
    for(const [key, section] of pairs){
      const d = defaults[key];
      if(!d) return null;
      for(const k of SHAPE_KEYS){
        if(k === 'maxL' || k === 'maxR'){
          if((section[k] | 0) !== d[k]) return null;
        }else if((section[k] !== false) !== !!d[k]){
          return null;
        }
      }
    }

    let idx = ti;
    idx = idx * ranges.length + ri;
    idx = idx * opsList.length + oi;
    return encodeBase32(BigInt(idx), SHORT_SETTINGS_LEN);
  }

  function decodeShortSettings(token, shortMap){
    if(!shortMap) return null;
    const templates = shortMap.countTemplates || [];
    const ranges = shortMap.ranges || [];
    const opsList = shortMap.ops || [];
    const defaults = shortMap.sectionDefaults || {};
    if(!templates.length || !ranges.length || !opsList.length) return null;

    const bits = decodeBase32(token);
    if(bits === null) return null;
    const idx = Number(bits);
    if(!Number.isSafeInteger(idx)) return null;
    if(idx < 0 || idx >= templates.length * ranges.length * opsList.length) return null;

    let rest = idx;
    const oi = rest % opsList.length; rest = Math.floor(rest / opsList.length);
    const ri = rest % ranges.length; rest = Math.floor(rest / ranges.length);
    const ti = rest;
    if(ti >= templates.length) return null;

    const t = templates[ti];
    const N = ranges[ri];
    const ops = (opsList[oi] || []).slice();
    if(!ops.length) return null;

    const mk = (key, count, on) => Object.assign(
      { key, on, count, N, ops: ops.slice() },
      defaults[key] || {}
    );
    return {
      pages: 1,
      sections: [
        mk('basic', t.basic, true),
        mk('solid', t.solid, !!t.solidOn),
        mk('extend', t.extend, !!t.extendOn)
      ]
    };
  }

  function build(data, presets, shortMap){
    preparePresets(presets);
    const src = data || {};
    const shortToken = encodeShortSettings(src, shortMap);
    const token = shortToken || encodeBase32(packSettings(src), SETTINGS_LEN);
    const randomCode = encodeBase32(BigInt((Number(src.seed) || 0) >>> 0), RANDOM_LEN);
    const checkCode = encodeBase32(BigInt(checksum10(V2 + token + randomCode)), CHECK_LEN_W2);
    return V2 + '-' + token + '-' + randomCode + '-' + checkCode;
  }

  function parse(value, presets, shortMap){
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
    const legacyShort = body.length === TOTAL_W2_LEGACY_SHORT;
    const short = body.length === TOTAL_W2_SHORT;
    if(!legacyShort && !short && body.length !== TOTAL_W2_FULL) return null;
    const tokenLen = legacyShort ? 1 : (short ? SHORT_SETTINGS_LEN : SETTINGS_LEN);
    const token = body.slice(0, tokenLen);
    const randomCode = body.slice(tokenLen, tokenLen + RANDOM_LEN);
    const checkCode = body.slice(tokenLen + RANDOM_LEN);
    const rBits = decodeBase32(randomCode);
    const cBits = decodeBase32(checkCode);
    if(rBits === null || cBits === null) return null;
    if(rBits >= (1n << 32n)) return null;
    if(Number(cBits) !== checksum10(V2 + token + randomCode)) return null;

    if(legacyShort){
      const preset = presetByCode.get(token);
      if(!preset) return null;
      const cloned = clonePreset(preset);
      return { kind:'full', pages: cloned.pages, sections: cloned.sections, seed: Number(rBits) >>> 0, version:2, preset: preset.code };
    }

    if(short){
      const decoded = decodeShortSettings(token, shortMap);
      if(!decoded) return null;
      return { kind:'full', pages: decoded.pages, sections: decoded.sections, seed: Number(rBits) >>> 0, version:2 };
    }

    const sBits = decodeBase32(token);
    if(sBits === null || sBits >= (1n << BigInt(SETTINGS_BITS))) return null;
    const unpacked = unpackSettings(sBits);
    return { kind:'full', pages: unpacked.pages, sections: unpacked.sections, seed: Number(rBits) >>> 0, version:2 };
  }

  function split(value){
    if(value == null) return null;
    let raw = String(value).trim().toUpperCase().replace(/[^0-9A-Z]/g, '');
    if(!raw) return null;
    raw = raw.replace(/[IL]/g, '1').replace(/O/g, '0');

    if(/^\d+$/.test(raw)) return { kind:'random', raw };

    const valid = s => s.length > 0 && decodeBase32(s) !== null;

    if(raw.indexOf(V1) === 0){
      const body = raw.slice(V1.length);
      if(body.length !== TOTAL_W1) return null;
      const settings = body.slice(0, SETTINGS_LEN);
      const random = body.slice(SETTINGS_LEN, SETTINGS_LEN + RANDOM_LEN);
      const check = body.slice(SETTINGS_LEN + RANDOM_LEN);
      if(!valid(settings) || !valid(random) || !valid(check)) return null;
      return { kind:'full', version:V1, settings, random, check };
    }

    if(raw.indexOf(V2) === 0){
      const body = raw.slice(V2.length);
      const legacyShort = body.length === TOTAL_W2_LEGACY_SHORT;
      const short = body.length === TOTAL_W2_SHORT;
      if(!legacyShort && !short && body.length !== TOTAL_W2_FULL) return null;
      const tokenLen = legacyShort ? 1 : (short ? SHORT_SETTINGS_LEN : SETTINGS_LEN);
      const settings = body.slice(0, tokenLen);
      const random = body.slice(tokenLen, tokenLen + RANDOM_LEN);
      const check = body.slice(tokenLen + RANDOM_LEN);
      if(!valid(settings) || !valid(random) || !valid(check)) return null;
      return { kind:'full', version:V2, settings, random, check };
    }

    return null;
  }

  window.SeedCodec = { build, parse, split };
})();
