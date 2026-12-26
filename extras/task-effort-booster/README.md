# Task Effort Booster（Gemini Web Task 模式思考强度增强器）

`extras/task-effort-booster` 是配合 [`limuyo/GemBridge`](https://github.com/limuyo/GemBridge) 使用的轻量级浏览器油猴脚本（Userscript），用于在 Gemini Web 的 **Task（任务）模式**下将默认偏低的思考强度（`low`）提升至 `medium` 或 `high`。

---

## 为什么需要它？ / Why This Exists

- Gemini Web 在 **Task 模式**下默认发送 `low` 思考强度（effort），在复杂多步任务中容易出现推理不足。
- **`GemBridge` 是一个入站（Inbound）Remote MCP Server**，本身不接触你的 Google Cookie，也不会搭建反向代理去劫持网页请求。
- 因此将强度增强拆分为独立的客户端 Userscript：零后端侵入、不导出凭证、即开即用。

---

## 协议说明 / Wire Protocol Note

基于 `Mag1cFall/Gemini-Web2API` v0.2.4 逆向协议分析，Gemini Web 的思考强度在以下两处携带：

| 位置 | 字段 / 路径 | 说明 |
| --- | --- | --- |
| `processSession` URL `$httpHeaders` | `x-goog-ext-525001261-bin`（Base64 Protobuf） | **field 16**（varint） |
| `processSession` 请求体 `req0___data__` | `inner = msg[0][7][4][0]` | `inner[49] === 40` 表示 Task 模式；`inner[80]` 为思考强度 |

思考强度枚举值：

- `0` = `off`
- `1` = `low`
- `4` = `medium`
- `2` = `high`

> **注意**：`high` 对应数值 `2`，`medium` 对应 `4`，并非按数值大小递增。

---

## 3 步安装指南 / 3-Step Install Guide

1. **安装脚本管理器**：在浏览器中安装 [Tampermonkey](https://www.tampermonkey.net/) 或 [Violentmonkey](https://violentmonkey.github.io/)。
2. **安装本脚本**：打开本目录下的 `task-effort-booster.user.js`，在脚本管理器中导入/新建并保存启用。
3. **打开 Gemini Web 使用**：访问 `https://gemini.google.com`，点击页面**右下角悬浮胶囊（Pill）**选择 `High`（默认仅针对 Task 模式生效），随后在 Task 模式中使用 `@GemBridge` 即可。

---

## 如何验证是否生效 / How to Verify

1. 打开浏览器开发者工具（`F12`）→ 切换到 **Network（网络）** 面板。
2. 在 Filter 中输入 `processSession`。
3. 在 Gemini Web Task 模式下发送一条消息：
   - 观察页面右下角胶囊的**命中计数（hit counter）**是否递增；
   - 点击该 `processSession` 请求，查看 Query 中的 `%24httpHeaders`（解码后 `x-goog-ext-525001261-bin`）或 Payload 中的 `req0___data__`，确认 `inner[49] === 40` 且 `inner[80] === 2`（`high`）。

---

## 本地测试 / Running Unit Tests

核心编解码与补丁逻辑位于 `core.mjs`，使用 Node.js 内置 `node:test` 运行零依赖单元测试：

```bash
node --test extras/task-effort-booster/core.test.mjs
```

---

## 风险提示与免责声明 / Risk Disclaimer

- 本脚本在浏览器**客户端侧**拦截并改写发往 `geminiweb-pa.clients6.google.com` 的请求参数，属于非官方行为。
- 仅推荐在**小号 / 测试账号**上使用，请自行评估潜在的账号风控或服务条款（ToS）风险。
- 脚本采用 **fail-open（失败放行）** 设计：若遇到未知的 Protobuf 结构、截断字节或异常 JSON 请求体，会直接保留原始请求不抛出异常，避免阻塞正常对话。
