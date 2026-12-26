# Task Effort Booster（Gemini Web Task 模式思考强度增强器）

`extras/task-effort-booster` 是配合 [`limuyo/GemBridge`](https://github.com/limuyo/GemBridge) 使用的轻量级客户端增强工具，用于在 Gemini Web 的 **Task（任务）模式**下将默认偏低的思考强度（`low`）提升至 `medium` 或 `high`。**GemBridge MCP Python 核心 100% 未改动。**

---

## 最简免油猴用法（推荐）

无需安装油猴（Tampermonkey / Violentmonkey）：

1. **直接拖入扩展包（一次永久生效）**：
   - 打开 `edge://extensions` 或 `chrome://extensions` → 开启 **开发人员模式（Developer Mode）** → 拖入或点击「加载已解压的扩展程序」选中 `extras/task-effort-booster/extension` 文件夹。
   - 访问 `https://gemini.google.com`，点击页面**右下角悬浮胶囊（Pill）**选择 `High`（默认仅针对 Task 模式生效）。
2. **（可选）把入口挂进 GemBridge 原生 `/ui` 控制台**：
   ```bash
   python extras/task-effort-booster/enable_in_ui.py
   ```
   重启 `gembridge up` 后，在 `http://127.0.0.1:8787/ui` 首页直接出现 **「⚡ Task 思考强度设置 (Gemini Web) → 设置引导」** 栏位（随时可用 `python extras/task-effort-booster/enable_in_ui.py --remove` 一键还原）。

---

## 油猴脚本用法（Tampermonkey / Violentmonkey）

如果你已经装了脚本管理器，也可以直接导入 `task-effort-booster.user.js` 启用，功能与扩展版完全一致。

---

## 协议说明

| 位置 | 字段 / 路径 | 说明 |
| --- | --- | --- |
| `processSession` URL `$httpHeaders` | `x-goog-ext-525001261-bin`（Base64 Protobuf） | **field 16**（varint） |
| `processSession` 请求体 `req0___data__` | `inner = msg[0][7][4][0]` | `inner[49] === 40` 表示 Task 模式；`inner[80]` 为思考强度 |

思考强度枚举值：`0` = `Off` · `1` = `Low` · `4` = `Medium` · `2` = `High`（`High` 为 `2`，`Medium` 为 `4`）。

---

## 本地测试与风险提示

```bash
node --test extras/task-effort-booster/core.test.mjs
```

- 客户端侧改写请求参数属于非官方行为，推荐仅在**小号 / 测试账号**使用。
- 采用 **fail-open（失败放行）** 设计，遇到异常格式会保留原始请求，不影响正常对话。
