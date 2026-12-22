import nextCoreWebVitals from 'eslint-config-next/core-web-vitals';
import nextTypescript from 'eslint-config-next/typescript';

// eslint-config-next@16 原生导出 flat config 数组（`Linter.Config[]`），
// 不需要再用 FlatCompat 按 eslintrc 格式桥接——桥接会在校验阶段
// JSON.stringify 配置对象时撞上插件间的循环引用而直接崩溃。
const config = [
  {
    ignores: [
      '.next/**',
      'node_modules/**',
      'coverage/**',
      'local-stack/**',
      'next-env.d.ts',
      '*.tsbuildinfo',
    ],
  },
  ...nextCoreWebVitals,
  ...nextTypescript,
  {
    files: ['tests/**/*.ts', 'tests/**/*.tsx', 'tests/helpers/**/*.ts'],
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
      // 用例里常用 `const { X, ...rest } = base` 故意剔除某字段来验证缺失校验
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', ignoreRestSiblings: true },
      ],
    },
  },
];

export default config;
