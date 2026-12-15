# Third-Party Notices

Tarness 是在以下三个 MIT 协议开源项目基础上融合而成的衍生作品。本项目遵循各自上游的 MIT 许可条款，在此原样保留其版权声明。除 `@tarness/canvas` 与 `vendor/*` 之外，Tarness 自有代码按 Apache-2.0 授权。

## 1. DeepSeek Harness (dsh)

- 上游仓库：https://github.com/deepseek-ai/deepseek-harness
- 本仓库基线版本：v0.2.3-alpha.4（对应上游 git 历史，remote 名为 `upstream`）
- 许可协议：MIT

```
MIT License

Copyright (c) Hangzhou DeepSeek Artificial Intelligence Co., Ltd.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## 2. OMP Studio

- 上游仓库：https://github.com/the-snowpear/omp-studio
- 本仓库移植版本：v0.2.15（模块位于 `packages/workbench/` 与 `apps/workbench`、`apps/workbench-renderer`）
- 许可协议：MIT

```
MIT License

Copyright (c) 2026 snowpear and OMP Studio contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## 3. Infinite Canvas

- 上游仓库：https://github.com/basketikun/infinite-canvas
- 接入版本：`@basketikun/infinite-canvas` 1.0.0（仅桌面端接入，模块位于 `packages/canvas/canvas` 与 `apps/workbench/src/canvas-service.ts`）
- 许可协议：MIT

```
MIT License

Copyright (c) 2026 basketikun

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## 声明

- Tarness 由唐博科技独立维护，不是 DeepSeek AI 或 OMP Studio 的官方产品，与上游项目无隶属或背书关系。
- "DeepSeek" 及相关商标归杭州深度求索人工智能基础技术研究有限公司所有；"OMP Studio" 相关权益归其原作者所有。本项目仅在 MIT 许可允许的范围内使用上述代码。
