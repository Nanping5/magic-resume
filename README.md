<div align="center">

# Nam Resume (Nam简历)

[![License](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](https://opensource.org/licenses/Apache-2.0)
![TanStack Start](https://img.shields.io/badge/TanStack_Start-latest-black)
![TypeScript](https://img.shields.io/badge/TypeScript-5-blue)

[简体中文](./README.zh-CN.md) | English

</div>

Nam Resume is a cloud-synced AI resume platform built with TanStack Start, React, Tailwind CSS, Tiptap, and SQLite. It provides per-account isolated cloud resume storage, curated professional templates, an AI writing assistant powered by ResumeSkills, PDF/image/Markdown resume import, and self-hosted Chromium PDF/PNG export.

## Screenshots

![Nam Resume Editor](./public/web-shot.png)

## Features

- **Account-Isolated Cloud Storage**: Username/password authentication with raster CAPTCHA, HttpOnly JWT sessions, token revocation on sign-out, optimistic concurrency locking, and SQLite persistence.
- **Live WYSIWYG Editor & Templates**: 9 built-in resume templates with custom theme colors, typography, spacing, section ordering, auto-one-page fitting, and real-time A4 pagination guides.
- **AI Writing Assistant & Polish**: Built-in Official AI slot support (with daily input/output/request quotas) plus BYOK support for OpenAI, Anthropic, Gemini, DeepSeek, Qwen, and Doubao.
- **Multi-Format Import**: Import from PDF (native PDF, MinerU v4 OCR pipeline, or rendered page images), resume screenshots, Markdown, or JSON.
- **Multi-Format Export**: Self-hosted headless Chromium server-side PDF & long-image export, plus JSON and Markdown export.
- **Bilingual & Responsive**: Full Chinese (`zh`) and English (`en`) UI with responsive desktop and mobile workbenches.

## Tech Stack

- TanStack Start / TanStack Router / Vite
- React 18, TypeScript, Tailwind CSS, Framer Motion, Shadcn/ui
- Tiptap rich text editor, Zustand state management
- Node.js `node:sqlite`, Puppeteer/Chromium, Sharp

## Quick Start

1. Install dependencies:

```bash
pnpm install
```

2. Configure environment variables:

```bash
cp .env.example .env
# Set JWT_SECRET to a strong random secret (at least 32 characters)
```

3. Start the development server:

```bash
pnpm dev
```

4. Open `http://localhost:3000`.

## Build & Production Deployment

```bash
pnpm build
pnpm start
```

### Docker Compose

1. Create `.env` from `.env.example` and configure a strong `JWT_SECRET` (required in production) plus optional Official AI / MinerU / reverse-proxy variables (`TRUST_PROXY`, `TRUST_PROXY_HOPS`, `VITE_SITE_URL`).
2. Start the container:

```bash
docker compose up -d --build
```

When deploying behind Nginx/Caddy/Cloudflare HTTPS reverse proxies, set `TRUST_PROXY=reverse-proxy` (or `cloudflare` / `x-real-ip`) and configure your proxy to overwrite untrusted `X-Forwarded-Proto` / `X-Real-IP` headers.

### AI Provider Networking

- Server-side outbound requests validate destination URLs and resolved IPs against private/loopback/link-local/metadata ranges (SSRF protection).
- For self-hosted local OpenAI-compatible gateways during private deployments, explicitly set `ALLOW_PRIVATE_AI_ENDPOINTS=true` (this does not weaken MinerU or image-proxy public-endpoint enforcement).
- See [docs/pdf-import.md](./docs/pdf-import.md) for PDF & MinerU import setup details.

## Verification & Testing

```bash
pnpm exec tsc --noEmit --incremental false
pnpm test:ai
pnpm build
pnpm test:mobile
```

## License

Apache-2.0. Based on open-source Magic Resume.
