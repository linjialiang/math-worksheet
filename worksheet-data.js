/*
 * 试卷静态数据与种子短码映射
 * 维护提示：调整默认题量、章节配置、短码维度时，只需要修改本文件。
 */
(function(){
  'use strict';

  const WATERMARK_TEXT = '龙港市玄达科技';
  const DEFAULT_SEED = 20261111;
  const RANGE_PRESETS = ['5','10','20','50','99'];
  const OP_LABEL = {'+':'＋','-':'－','*':'×','/':'÷'};

  const BASE_SECTIONS = [
    {key:'basic',  name:'基础练习', count:85, N:20, ops:['+','-'], maxL:2, maxR:1, randomN:false, mixed:false, opBlank:false, compare:false},
    {key:'solid',  name:'巩固练习', count:9,  N:20, ops:['+','-'], maxL:3, maxR:1, randomN:false, mixed:true,  opBlank:true,  compare:false},
    {key:'extend', name:'拓展练习', count:6,  N:20, ops:['+','-'], maxL:3, maxR:3, randomN:true,  mixed:true,  opBlank:true,  compare:true}
  ];

  const cloneSections = overrides => BASE_SECTIONS.map(s => Object.assign({ on:true }, s, {
    ops: s.ops.slice()
  }, overrides ? overrides(s) : {}));

  const DEFAULT_COUNTS = { basic:85, solid:9, extend:6 };
  const COUNT_PRESETS = {};
  RANGE_PRESETS.forEach(N => { COUNT_PRESETS[N] = DEFAULT_COUNTS; });
  const SEC_COLS = { basic:5, solid:3, extend:2 };
  const SECTION_DEFS = cloneSections();

  /* ---------------- 短码可用的算术运算子组合 ----------------
     覆盖 4 个运算子的全部 15 种非空组合（+− 为默认）。 */
  const OPS_SETS = [
    ['+','-'],
    ['+'], ['-'], ['*'], ['/'],
    ['+','*'], ['+','/'], ['-','*'], ['-','/'], ['*','/'],
    ['+','-','*'], ['+','-','/'], ['+','*','/'], ['-','*','/'],
    ['+','-','*','/']
  ];

  /* ---------------- 短码映射 ----------------
     只覆盖 1 页、满 100 题的标准卷：
     基础 = 右侧主块 R + 左侧括号 10 + 左侧圆圈 10，R = 80 - 5n；
     巩固 = 3n，拓展 = 2n，n = 0..6。
     三节统一使用同一范围和同一算术运算子组合。
     维度：7 模板 × 5 范围 × 15 运算子 × 巩固填空 2 × 拓展选项 16 = 16800，
     用固定 3 位 Base32 短码。 */
  const SEED_SHORT = {
    settingsLength: 3,
    countTemplates: [
      { right:80, left:10, circle:10, basic:100, solid:0,  extend:0,  solidOn:false, extendOn:false },
      { right:75, left:10, circle:10, basic:95,  solid:3,  extend:2,  solidOn:true,  extendOn:true  },
      { right:70, left:10, circle:10, basic:90,  solid:6,  extend:4,  solidOn:true,  extendOn:true  },
      { right:65, left:10, circle:10, basic:85,  solid:9,  extend:6,  solidOn:true,  extendOn:true  },
      { right:60, left:10, circle:10, basic:80,  solid:12, extend:8,  solidOn:true,  extendOn:true  },
      { right:55, left:10, circle:10, basic:75,  solid:15, extend:10, solidOn:true,  extendOn:true  },
      { right:50, left:10, circle:10, basic:70,  solid:18, extend:12, solidOn:true,  extendOn:true  }
    ],
    ranges: [5, 10, 20, 50, 99],
    ops: OPS_SETS,
    // 短码里的可变选项维度（顺序即二进制位顺序）
    extendShapeOrder: ['randomN', 'mixed', 'opBlank', 'compare'],
    sectionDefaults: {
      basic:  { maxL:2, maxR:1, randomN:false, mixed:false, opBlank:false, compare:false },
      solid:  { maxL:3, maxR:1, randomN:false, mixed:true,  opBlank:true,  compare:false },
      extend: { maxL:3, maxR:3, randomN:true,  mixed:true,  opBlank:true,  compare:true  }
    }
  };

  window.WORKSHEET_DATA = {
    WATERMARK_TEXT,
    DEFAULT_SEED,
    RANGE_PRESETS,
    OP_LABEL,
    SECTION_DEFS,
    DEFAULT_COUNTS,
    COUNT_PRESETS,
    SEC_COLS,
    SEED_SHORT
  };
})();
