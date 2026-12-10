# 简历导入与 MinerU 识别加速配置

## 一、导入方式与模型配置

在「AI 服务商」页面配置模型（或启用服务端官方免费 AI）后，可在「我的简历 → 导入简历」中使用以下方式：

- **导入 JSON**：直接解析本应用导出的 `.json` 配置文件，无需 AI。
- **导入 Markdown**：直接上传 `.md`/`.markdown` 或粘贴正文，由文本模型结构化为简历。
- **导入 PDF**：支持最多 10 页、原文件 ≤ 20 MB、请求体 ≤ 16 MB 的 PDF（不支持加密或损坏文件）。
- **导入图片简历**：支持 PNG / JPG / JPEG / WebP，单张 ≤ 10 MB，最多 5 张，总请求体 ≤ 16 MB。

内置模型参考：

| 服务商   | 内置模型                                                |
| -------- | ------------------------------------------------------- |
| OpenAI   | GPT-5.6 Sol、GPT-5.6 Terra、GPT-5.6 Luna                |
| 千问     | Qwen 3.8 Max、Qwen 3.7 Plus、Qwen 3.8 Flash             |
| Gemini   | Gemini 3.8 Flash、Gemini 3.1 Pro、Gemini 3.1 Flash-Lite |
| Claude   | Claude Sonnet 5、Claude Opus 5、Claude Haiku 4.5        |
| DeepSeek | DeepSeek V4 Pro、V4 Flash                               |
| 豆包     | Doubao Seed 2.1 Pro、Seed 2.0 Lite、Seed 1.6 Vision     |

---

## 二、MinerU v4 优先识别与自动回退机制

默认情况下，PDF（`image` 模式）需先在浏览器端用 PDF.js 渲染每页为高清图片，再将多模态图片上传给视觉大模型；图片简历同样直接走视觉大模型。视觉 token 开销较大且推理耗时较长。

启用 **MinerU v4 精准解析 API**（文档：`https://mineru.net/apiManage/docs`）后，服务端将自动启用两阶段优先识别链路：

1. **阶段 1（MinerU 文档/图片 OCR 与版面识别）**：
   - 客户端在 PDF 导入时直接上传原始 PDF（跳过浏览器 PDF.js 2× 渲染与编码开销），图片简历直接上传校验后的原图。
   - 服务端调用 `POST /api/v4/file-urls/batch` 申请预签名上传地址 → `PUT` 裸二进制上传至 OSS（不附带 `Content-Type` 或 Bearer Token）→ 自适应轮询 `GET /api/v4/extract-results/batch/{batch_id}` → 限流下载结果 ZIP 并在内存中安全提取 `full.md`。
2. **阶段 2（复用现有纯文本结构化链路）**：
   - 将提取出的 Markdown 交给现有 `MARKDOWN_IMPORT_PROMPT` 纯文本模型（官方 AI 优先复用 `textModel`）完成字段抽取，再通过统一的 `validateResume` 校验、预览弹窗确认与入库流程，完全兼容既有数据结构。

### 自动回退条件（不阻断导入）

当发生以下任意情况时，系统会记录脱敏告警日志并**自动无感切换回现有识别方案**（原生 PDF 协议与图片简历在同一次请求内由服务端直接回退；`image`-only PDF 模型由服务端返回 `mineruFallbackRequired` 信号，客户端自动转为 PDF.js 渲染图片并携带 `skipMineru: true` 重试）：

- `MINERU_ENABLED` 未开启，或 `MINERU_API_KEY` / `MINERU_BASE_URL` 缺失/非法；
- MinerU 鉴权失败（`401`/`403`/`A0202`/`A0211`）、限流（`429`/`-60009`）或配额耗尽（`-60018`）；
- MinerU 申请上传链接、OSS `PUT` 上传、结果轮询或 ZIP 下载网络异常或超过 `MINERU_TIMEOUT_MS` 超时预算；
- MinerU 任务返回 `state: "failed"`、缺少 `full_zip_url`、ZIP 损坏/超限或提取的 Markdown 为空/字符不足；
- 基于 MinerU 提取文本进行阶段 2 结构化时模型返回空结果（`emptyOutput`）或结构无效（`invalidOutput`）。

### MinerU 环境变量配置

密钥仅配置在服务端环境变量中，**不会暴露给前端**（`/api/ai-official/status` 仅返回布尔值 `mineruEnabled`）：

```env
MINERU_ENABLED=true
MINERU_API_KEY=your-mineru-api-token
MINERU_BASE_URL=https://mineru.net
MINERU_MODEL_VERSION=vlm        # 可选 vlm（默认，版面与图片精度高）或 pipeline（轻量传统管线）
MINERU_LANGUAGE=ch              # 默认 ch，支持 en / japan / korean 等
MINERU_TIMEOUT_MS=25000         # 整体超时预算（5000 ~ 90000 ms），超时立即触发自动回退
MINERU_POLL_INTERVAL_MS=500     # 初始轮询间隔（50 ~ 5000 ms），自适应上限 max(1000, pollIntervalMs * 2) ms
```

### 安全与限额说明

- **MinerU 官方限制（v4 精准解析，目前免费）**：单文件 ≤ 200 MB、≤ 200 页，单批次 ≤ 50 文件；提交限速 50 文件/分钟，查询限速 1,000 次/分钟；单账号每日高优解析额度 1,000 页（超出后降级排队）、每日文件上限 5,000 个。
- **应用侧安全防线**：
  - 所有 MinerU API 地址及返回的预签名上传/下载 URL 均经过 SSRF 校验（禁止访问回环、私网与云元数据 IP，禁止重定向）；
  - 上传至 MinerU 的文件名脱敏为 `resume-N.<ext>`，不透传用户原始姓名文件；
  - 日志严格剥离 API Key、OSS 预签名查询参数与简历原文；
  - ZIP 解压纯内存执行，限制下载包 ≤ 20 MB、解压后 Markdown ≤ 2 MB，防止路径穿越与 ZIP 炸弹。

---

## 三、测试与验证

使用 Node.js 20.19+ 或 22.12+：

```sh
pnpm test:ai
pnpm build
```

自动化测试覆盖 MinerU 正常解析、ZIP 安全解压、配置与凭据校验、超时/限流/任务失败/空内容自动回退，以及原生 PDF、图片、Markdown 原有导入流程回归。
