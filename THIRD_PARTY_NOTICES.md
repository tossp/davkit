# 第三方来源与许可

## dav-mcp

本项目的 DAV 与内容编辑行为、部分测试场景参考并改写自本地 dav-mcp 核心，参考版本为 c57f624a5c1a26dd0608be6108d775ccb35e32d5。来源对象为 github.com/nikita-popov/dav-mcp，参考范围限 internal/dav、internal/ical、internal/vcard；不包含 MCP 层、配置或真实数据。以下保留该来源的完整许可。本项目自有代码采用 MITNC-1.0 许可证，见 LICENSE；本声明保留上游版权及完整许可，不将其版权归本项目所有。

```text
MIT License

Copyright (c) 2026 Nikita Popov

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

## npm 依赖

运行依赖 @xmldom/xmldom 使用 MIT 许可；开发依赖 TypeScript 使用 Apache-2.0 许可，@types/node 使用 MIT 许可。具体安装版本及传递依赖由 package-lock.json 记录，其许可保留在各依赖包中。
