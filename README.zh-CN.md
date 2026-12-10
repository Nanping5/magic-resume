<div align="center">

# Nam简历 (Nam Resume)

[![License](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](https://opensource.org/licenses/Apache-2.0)
![TanStack Start](https://img.shields.io/badge/TanStack_Start-latest-black)
![TypeScript](https://img.shields.io/badge/TypeScript-5-blue)

简体中文 | [English](./README.md)

</div>

Nam简历是一个支持云端账号隔离与 AI 写作助手的现代化在线简历平台，基于 TanStack Start、React、Tailwind CSS、Tiptap 与 SQLite 构建，提供实时预览、多套专业模板、PDF/图片/Markdown 智能导入以及服务端无头 Chromium 高保真导出。

## 项目截图

![Nam简历编辑工作台](./public/web-shot.png)

## 核心特性

- **账号隔离云端存储**：支持用户名/密码注册登录、光栅化图形验证码、HttpOnly JWT 会话、登出即时吊销令牌、多标签页乐观锁防覆盖及旧版本地简历一键迁移上云。
- **实时预览与专业模板**：内置 9 套简历模板，支持主题色、字体、排版间距、模块排序、智能一页自适应以及实时 A4 分页参考线。
- **AI 写作助手与润色**：支持服务端官方免费 AI（带按用户与全局的输入/输出 Token 及请求次数配额），同时支持 OpenAI、Anthropic、Gemini、DeepSeek、通义千问、豆包等自定义 API Key。
- **多格式简历导入**：支持原生 PDF、MinerU v4 OCR 精准解析、简历截图多图识别、Markdown 与 JSON 导入。
- **高保真多格式导出**：支持服务端 Chromium PDF/长图导出、JSON 备份导出与 Markdown 导出。
- **双语与响应式**：完整支持简体中文与英文界面，适配桌面端与移动端工作台。

## 技术栈

- TanStack Start / TanStack Router / Vite
- React 18、TypeScript、Tailwind CSS、Framer Motion、Shadcn/ui
- Tiptap 富文本编辑器、Zustand 状态管理
- Node.js `node:sqlite`、Puppeteer / Chromium、Sharp

## 快速开始

1. 安装依赖：

```bash
pnpm install
```

2. 配置环境变量：

```bash
cp .env.example .env
# 请将 JWT_SECRET 修改为至少 32 位的强随机密钥
```

3. 启动本地开发服务器：

```bash
pnpm dev
```

4. 浏览器访问 `http://localhost:3000`。

## 构建与生产部署

```bash
pnpm build
pnpm start
```

### Docker Compose 部署

1. 复制 `.env.example` 为 `.env`，设置强随机 `JWT_SECRET`，并按需配置官方 AI、MinerU 与反代参数（`TRUST_PROXY`、`TRUST_PROXY_HOPS`、`VITE_SITE_URL`）。
2. 启动容器：

```bash
docker compose up -d --build
```

若前置 Nginx / Caddy / Cloudflare HTTPS 反向代理，请将 `TRUST_PROXY` 设置为 `reverse-proxy`（或 `cloudflare` / `x-real-ip`），并确保反代层覆写不可信的 `X-Forwarded-Proto` 与 `X-Real-IP` 请求头。

### AI 服务端网络与导入说明

- 服务端对外请求均执行 SSRF 防护与 DNS IP 绑定，默认禁止访问回环、内网、链路本地与云元数据地址。
- 私有化部署访问内网兼容网关时，可显式配置 `ALLOW_PRIVATE_AI_ENDPOINTS=true`（该选项不会放宽 MinerU 或图片代理的公网地址校验）。
- PDF 与 MinerU 导入配置详见 [docs/pdf-import.md](./docs/pdf-import.md)。

## 测试与验证

```bash
pnpm exec tsc --noEmit --incremental false
pnpm test:ai
pnpm build
pnpm test:mobile
```

## 开源协议

Apache-2.0（基于开源项目 Magic Resume 二次开发）。
