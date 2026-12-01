import { describe, expect, it } from 'vitest';
import { quoteJson, quoteShellSingle, quoteToml, quoteYaml } from '@/lib/guide/quote';

describe('quoteShellSingle', () => {
  it('普通值原样包裹', () => {
    expect(quoteShellSingle('sk-abc123')).toBe(`'sk-abc123'`);
  });

  it('单引号转义为闭合-转义-重开', () => {
    // 结果仍是「一整个被单引号包裹的字面量」，但内部的 ' 不会跳出引号
    expect(quoteShellSingle("sk-a'b")).toBe(`'sk-a'\\''b'`);
  });

  it('多个单引号全部转义', () => {
    // 每个 ' 换成 '\''，再套外层引号：'' → ''\'''\'''
    expect(quoteShellSingle("''")).toBe(`''\\'''\\'''`);
  });

  it('双引号、反斜杠、$、反引号在单引号内是字面量，不转义', () => {
    expect(quoteShellSingle('a"b\\c$d`e')).toBe(`'a"b\\c$d\`e'`);
  });

  it('空字符串产出空字面量', () => {
    expect(quoteShellSingle('')).toBe(`''`);
  });

  it('转义后的结果能被 sh 正确还原（模拟解析）', () => {
    const raw = "it's a 'test' $HOME";
    const quoted = quoteShellSingle(raw);
    // sh 单引号语义：去掉首尾引号，把 '\'' 还原成 '
    const restored = quoted.slice(1, -1).replaceAll(`'\\''`, `'`);
    expect(restored).toBe(raw);
  });
});

describe('quoteToml', () => {
  it('普通值原样包裹双引号', () => {
    expect(quoteToml('https://api.example.com/v1')).toBe('"https://api.example.com/v1"');
  });

  it('反斜杠与双引号转义', () => {
    expect(quoteToml('a\\b"c')).toBe('"a\\\\b\\"c"');
  });

  it('换行与控制字符转义', () => {
    expect(quoteToml('a\nb\tc')).toBe('"a\\nb\\tc"');
  });

  it('单引号在 TOML 双引号内是字面量', () => {
    expect(quoteToml("it's")).toBe(`"it's"`);
  });
});

describe('quoteJson', () => {
  it('走 JSON.stringify，产出合法 JSON 字符串', () => {
    expect(quoteJson('sk-abc')).toBe('"sk-abc"');
    expect(quoteJson('a"b\\c')).toBe('"a\\"b\\\\c"');
  });

  it('结果可被 JSON.parse 还原', () => {
    const raw = 'key"with\\both\'quotes';
    expect(JSON.parse(quoteJson(raw))).toBe(raw);
  });
});

describe('quoteYaml', () => {
  it('普通标识符不加引号', () => {
    expect(quoteYaml('sk-abc123')).toBe('sk-abc123');
  });

  it('以 - 开头的值必须加引号', () => {
    expect(quoteYaml('-abc')).toBe("'-abc'");
  });

  it('含冒号、井号的值加单引号', () => {
    expect(quoteYaml('a: b')).toBe("'a: b'");
    expect(quoteYaml('a #b')).toBe("'a #b'");
  });

  it('含换行的值必须双引号 + 转义（单引号表达不了真实换行）', () => {
    expect(quoteYaml('a\nb')).toBe('"a\\nb"');
  });

  it('空字符串加引号，避免被解析成 null', () => {
    expect(quoteYaml('')).toBe("''");
  });

  it('YAML 保留字加引号，避免被当成布尔/空值', () => {
    for (const reserved of ['true', 'false', 'null', 'yes', 'no', 'on', 'off', '~']) {
      expect(quoteYaml(reserved)).toBe(`'${reserved}'`);
    }
  });

  it('内部单引号用两个单引号转义', () => {
    expect(quoteYaml("it's: x")).toBe("'it''s: x'");
  });

  it('首尾空格需要加引号才会被保留', () => {
    expect(quoteYaml(' a ')).toBe("' a '");
  });
});
