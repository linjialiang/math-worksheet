/*
 * 种子编解码：W2 = 设置代码 + 随机号 + 校验
 * 设置段只有两种：标准 100 题卷用固定 3 位短码，其余用 13 位完整设置段。
 * 张数不进入种子：题目统一按 5 张的规则生成，面板里的张数只决定展示/打印前几张。
 * 纯数字种子仍可作为“只更换随机号”的快捷输入；旧版 1 位/2 位短码、17 位完整段与 W1 种子不再支持。
 */
(function(){
  'use strict';

  const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  const VERSION = 'W2';
  const GEOMETRY_VERSION = 'W3';
  const SETTINGS_LEN = 13;
  const SHORT_SETTINGS_LEN = 3;
  const RANDOM_LEN = 7;
  const CHECK_LEN = 2;
  const TOTAL_SHORT = SHORT_SETTINGS_LEN + RANDOM_LEN + CHECK_LEN;
  const TOTAL_FULL = SETTINGS_LEN + RANDOM_LEN + CHECK_LEN;

  const SECTION_KEYS = ['basic','solid','extend'];
  const OPS_ORDER = ['+','-','*','/'];
  // 各节实际可变的字段；引擎锁死的形态字段不再写入种子（见 FIXED_SHAPE）
  const SECTION_FIELDS = {
    basic:  [['on',1], ['count',7], ['N',7], ['opsMask',4]],
    solid:  [['on',1], ['count',7], ['N',7], ['opsMask',4], ['opBlank',1]],
    extend: [['on',1], ['count',7], ['N',7], ['opsMask',4],
             ['randomN',1], ['mixed',1], ['opBlank',1], ['compare',1]]
  };
  const SETTINGS_BITS = SECTION_KEYS.reduce((a, key) =>
    a + SECTION_FIELDS[key].reduce((x, f) => x + f[1], 0), 0);

  // 引擎锁定 / 固定值：解码时直接补回，不占种子位数
  const FIXED_SHAPE = {
    basic:  { maxL:2, maxR:1, randomN:false, mixed:false, opBlank:false, compare:false },
    solid:  { maxL:3, maxR:1, randomN:false, mixed:true,  compare:false },
    extend: { maxL:3, maxR:3 }
  };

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
  const checksum10 = str => (hash(str) >>> 17) & 0x3ff;

  function packSettings(data){
    const sections = data.sections || [];
    const fields = [];
    SECTION_KEYS.forEach(key => {
      const s = sections.find(x => x.key === key) || {};
      fields.push([s.on !== false ? 1 : 0, 1]);
      fields.push([clampInt(s.count | 0, 0, 100), 7]);
      fields.push([clampInt((s.N | 0) || 20, 2, 99), 7]);
      fields.push([opsToMask(s.ops), 4]);
      if(key === 'solid') fields.push([s.opBlank ? 1 : 0, 1]);
      if(key === 'extend'){
        fields.push([s.randomN ? 1 : 0, 1]);
        fields.push([s.mixed ? 1 : 0, 1]);
        fields.push([s.opBlank ? 1 : 0, 1]);
        fields.push([s.compare ? 1 : 0, 1]);
      }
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
    const sections = [];
    SECTION_KEYS.forEach(key => {
      const o = {
        key,
        on: !!read(1),
        count: clampInt(read(7), 0, 100),
        N: clampInt(read(7), 2, 99),
        ops: maskToOps(read(4))
      };
      Object.assign(o, FIXED_SHAPE[key]);
      if(key === 'solid') o.opBlank = !!read(1);
      if(key === 'extend'){
        o.randomN = !!read(1);
        o.mixed = !!read(1);
        o.opBlank = !!read(1);
        o.compare = !!read(1);
      }
      sections.push(o);
    });
    return { sections };
  }

  const SHAPE_KEYS = ['maxL','maxR','randomN','mixed','opBlank','compare'];

  // 标准 100 题卷 -> 固定 3 位短码；不满足条件返回 null（走 13 位完整设置段）
  // 维度：巩固「运算子填空」2 种 + 拓展四个选项 16 种，总量 7×5×15×2×16 = 16800
  function encodeShortSettings(data, shortMap){
    if(!shortMap) return null;
    const templates = shortMap.countTemplates || [];
    const ranges = shortMap.ranges || [];
    const opsList = shortMap.ops || [];
    const defaults = shortMap.sectionDefaults || {};
    if(!templates.length || !ranges.length || !opsList.length) return null;

    const src = data || {};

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

    const extOrder = shortMap.extendShapeOrder || ['randomN','mixed','opBlank','compare'];
    const extMax = 1 << extOrder.length;

    const pairs = [['basic', b], ['solid', s], ['extend', e]];
    for(const [key, section] of pairs){
      const d = defaults[key];
      if(!d) return null;
      for(const k of SHAPE_KEYS){
        if(k === 'maxL' || k === 'maxR'){
          if((section[k] | 0) !== d[k]) return null;
        }else if(key === 'solid' && k === 'opBlank'){
          continue;                      // 巩固：运算子填空进入短码维度
        }else if(key === 'extend' && extOrder.indexOf(k) >= 0){
          continue;                      // 拓展：四个选项进入短码维度
        }else if((section[k] !== false) !== !!d[k]){
          return null;
        }
      }
    }

    const solidBit = s.opBlank === false ? 0 : 1;
    let extBits = 0;
    extOrder.forEach(k => { extBits = (extBits << 1) | (e[k] !== false ? 1 : 0); });

    let idx = ti;
    idx = idx * ranges.length + ri;
    idx = idx * opsList.length + oi;
    idx = idx * 2 + solidBit;
    idx = idx * extMax + extBits;
    return encodeBase32(BigInt(idx), SHORT_SETTINGS_LEN);
  }

  function decodeShortSettings(token, shortMap){
    if(!shortMap) return null;
    const templates = shortMap.countTemplates || [];
    const ranges = shortMap.ranges || [];
    const opsList = shortMap.ops || [];
    const defaults = shortMap.sectionDefaults || {};
    if(!templates.length || !ranges.length || !opsList.length) return null;

    const extOrder = shortMap.extendShapeOrder || ['randomN','mixed','opBlank','compare'];
    const extMax = 1 << extOrder.length;

    const bits = decodeBase32(token);
    if(bits === null) return null;
    const idx = Number(bits);
    if(!Number.isSafeInteger(idx)) return null;
    if(idx < 0 || idx >= templates.length * ranges.length * opsList.length * 2 * extMax) return null;

    let rest = idx;
    const extBits = rest % extMax; rest = Math.floor(rest / extMax);
    const solidBit = rest % 2; rest = Math.floor(rest / 2);
    const oi = rest % opsList.length; rest = Math.floor(rest / opsList.length);
    const ri = rest % ranges.length; rest = Math.floor(rest / ranges.length);
    const ti = rest;
    if(ti >= templates.length) return null;

    const t = templates[ti];
    const N = ranges[ri];
    const ops = (opsList[oi] || []).slice();
    if(!ops.length) return null;

    const extShape = {};
    extOrder.forEach((k, i) => { extShape[k] = ((extBits >> (extOrder.length - 1 - i)) & 1) === 1; });

    const mk = (key, count, on, extra) => Object.assign(
      { key, on, count, N, ops: ops.slice() },
      defaults[key] || {},
      extra || {}
    );
    return {
      sections: [
        mk('basic', t.basic, true),
        mk('solid', t.solid, !!t.solidOn, { opBlank: !!solidBit }),
        mk('extend', t.extend, !!t.extendOn, extShape)
      ]
    };
  }

  function build(data, shortMap){
    const src = data || {};
    // 图形理解卷没有可变章节设置，只需把卷种和随机号写进种子。
    // 保留 W2 的完整兼容性，避免旧算术卷种子失效。
    if(src.paper === 'geometry'){
      const randomCode = encodeBase32(BigInt((Number(src.seed) || 0) >>> 0), RANDOM_LEN);
      const token = 'G';
      const checkCode = encodeBase32(BigInt(checksum10(GEOMETRY_VERSION + token + randomCode)), CHECK_LEN);
      return GEOMETRY_VERSION + '-' + token + '-' + randomCode + '-' + checkCode;
    }
    const token = encodeShortSettings(src, shortMap)
      || encodeBase32(packSettings(src), SETTINGS_LEN);
    const randomCode = encodeBase32(BigInt((Number(src.seed) || 0) >>> 0), RANDOM_LEN);
    const checkCode = encodeBase32(BigInt(checksum10(VERSION + token + randomCode)), CHECK_LEN);
    return VERSION + '-' + token + '-' + randomCode + '-' + checkCode;
  }

  function parse(value, shortMap){
    if(value == null) return null;
    let raw = String(value).trim().toUpperCase().replace(/[^0-9A-Z]/g, '');
    if(!raw) return null;
    raw = raw.replace(/[IL]/g, '1').replace(/O/g, '0');

    if(/^\d+$/.test(raw)){
      const n = Number(raw);
      if(!Number.isSafeInteger(n) || n < 0 || n > 4294967295) return null;
      return { kind:'random', seed: n >>> 0 };
    }

    if(raw.indexOf(GEOMETRY_VERSION) === 0){
      const body = raw.slice(GEOMETRY_VERSION.length);
      if(body.length !== 1 + RANDOM_LEN + CHECK_LEN || body[0] !== 'G') return null;
      const randomCode = body.slice(1, 1 + RANDOM_LEN), checkCode = body.slice(1 + RANDOM_LEN);
      const rBits = decodeBase32(randomCode), cBits = decodeBase32(checkCode);
      if(rBits === null || cBits === null || rBits >= (1n << 32n)) return null;
      if(Number(cBits) !== checksum10(GEOMETRY_VERSION + 'G' + randomCode)) return null;
      return { kind:'full', paper:'geometry', sections:[], seed:Number(rBits) >>> 0, version:3 };
    }
    if(raw.indexOf(VERSION) !== 0) return null;
    const body = raw.slice(VERSION.length);
    const short = body.length === TOTAL_SHORT;
    if(!short && body.length !== TOTAL_FULL) return null;
    const tokenLen = short ? SHORT_SETTINGS_LEN : SETTINGS_LEN;
    const token = body.slice(0, tokenLen);
    const randomCode = body.slice(tokenLen, tokenLen + RANDOM_LEN);
    const checkCode = body.slice(tokenLen + RANDOM_LEN);
    const rBits = decodeBase32(randomCode);
    const cBits = decodeBase32(checkCode);
    if(rBits === null || cBits === null) return null;
    if(rBits >= (1n << 32n)) return null;
    if(Number(cBits) !== checksum10(VERSION + token + randomCode)) return null;

    if(short){
      const decoded = decodeShortSettings(token, shortMap);
      if(!decoded) return null;
      return { kind:'full', sections: decoded.sections, seed: Number(rBits) >>> 0, version:2 };
    }

    const sBits = decodeBase32(token);
    if(sBits === null || sBits >= (1n << BigInt(SETTINGS_BITS))) return null;
    const unpacked = unpackSettings(sBits);
    return { kind:'full', sections: unpacked.sections, seed: Number(rBits) >>> 0, version:2 };
  }

  function split(value){
    if(value == null) return null;
    let raw = String(value).trim().toUpperCase().replace(/[^0-9A-Z]/g, '');
    if(!raw) return null;
    raw = raw.replace(/[IL]/g, '1').replace(/O/g, '0');

    if(/^\d+$/.test(raw)) return { kind:'random', raw };

    const valid = s => s.length > 0 && decodeBase32(s) !== null;

    if(raw.indexOf(GEOMETRY_VERSION) === 0){
      const body = raw.slice(GEOMETRY_VERSION.length);
      if(body.length !== 1 + RANDOM_LEN + CHECK_LEN || body[0] !== 'G') return null;
      const settings = body.slice(0, 1), random = body.slice(1, 1 + RANDOM_LEN), check = body.slice(1 + RANDOM_LEN);
      if(!valid(settings) || !valid(random) || !valid(check)) return null;
      return { kind:'full', version:GEOMETRY_VERSION, settings, random, check };
    }
    if(raw.indexOf(VERSION) !== 0) return null;
    const body = raw.slice(VERSION.length);
    const short = body.length === TOTAL_SHORT;
    if(!short && body.length !== TOTAL_FULL) return null;
    const tokenLen = short ? SHORT_SETTINGS_LEN : SETTINGS_LEN;
    const settings = body.slice(0, tokenLen);
    const random = body.slice(tokenLen, tokenLen + RANDOM_LEN);
    const check = body.slice(tokenLen + RANDOM_LEN);
    if(!valid(settings) || !valid(random) || !valid(check)) return null;
    return { kind:'full', version:VERSION, settings, random, check };
  }

  window.SeedCodec = { build, parse, split };
})();
