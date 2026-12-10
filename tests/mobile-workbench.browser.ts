import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { chromium, webkit } from "playwright";
import { initialResumeState } from "../src/config/initialResumeData";
import { closeDb } from "../src/lib/server/db";
import { createCaptchaChallenge } from "../src/lib/server/captcha";
import { handleRegisterRequest } from "../src/lib/server/auth";
import { resetJwtSecretCache } from "../src/lib/server/jwt";

const SYSTEM_CHROME_PATHS = [
  process.env.CHROME_PATH,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/usr/bin/google-chrome",
].filter((p): p is string => Boolean(p));

const artifacts = "node_modules/.cache/mobile-workbench";
await mkdir(artifacts, { recursive: true });

async function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

async function waitForServer(url: string, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${url}/zh`);
      if (res.ok) return;
    } catch {
      // Server still booting
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timed out waiting for server at ${url}`);
}

async function startTestServer(): Promise<{
  origin: string;
  username: string;
  password: string;
  cleanup: () => Promise<void>;
}> {
  if (process.env.TEST_BASE_URL) {
    const username = process.env.TEST_USERNAME;
    const password = process.env.TEST_PASSWORD;
    if (!username || !password) {
      throw new Error(
        "When TEST_BASE_URL is set, TEST_USERNAME and TEST_PASSWORD must also be provided."
      );
    }
    return {
      origin: process.env.TEST_BASE_URL.replace(/\/+$/, ""),
      username,
      password,
      cleanup: async () => {},
    };
  }

  if (!existsSync("dist/server/server.js") || !existsSync("dist/client")) {
    throw new Error("Build artifacts missing under dist/. Run `pnpm build` before `pnpm test:mobile`.");
  }

  const tempDir = await mkdtemp(join(tmpdir(), "nam-mobile-test-"));
  const dbPath = join(tempDir, "test.db");
  const jwtSecret = "mobile-browser-test-jwt-secret-32-chars!!";
  const username = "mobile_e2e_user";
  const password = "MobileTestPass123";

  // Seed a real user into the isolated temp SQLite database before booting server.mjs
  const prevDb = process.env.DATABASE_PATH;
  const prevJwt = process.env.JWT_SECRET;
  const prevRateLimit = process.env.RATE_LIMIT_DISABLED;
  try {
    process.env.DATABASE_PATH = dbPath;
    process.env.JWT_SECRET = jwtSecret;
    process.env.RATE_LIMIT_DISABLED = "true";
    resetJwtSecretCache();
    closeDb();

    const captcha = await createCaptchaChallenge({ includeCodeForTest: true });
    const regResp = await handleRegisterRequest(
      new Request("http://127.0.0.1/api/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username,
          password,
          confirmPassword: password,
          captchaId: captcha.captchaId,
          captchaCode: captcha._codeForTest,
        }),
      })
    );
    assert.equal(regResp.status, 201, "seeding test user must succeed");
  } finally {
    closeDb();
    resetJwtSecretCache();
    if (prevDb === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prevDb;
    if (prevJwt === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = prevJwt;
    if (prevRateLimit === undefined) delete process.env.RATE_LIMIT_DISABLED;
    else process.env.RATE_LIMIT_DISABLED = prevRateLimit;
  }

  const port = await findFreePort();
  const origin = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ["server.mjs"], {
    env: {
      ...process.env,
      NODE_ENV: "production",
      PORT: String(port),
      HOSTNAME: "127.0.0.1",
      DATABASE_PATH: dbPath,
      JWT_SECRET: jwtSecret,
      COOKIE_SECURE: "false",
      RATE_LIMIT_DISABLED: "true",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  try {
    await waitForServer(origin);
  } catch (error) {
    child.kill("SIGTERM");
    await rm(tempDir, { recursive: true, force: true });
    throw error;
  }

  return {
    origin,
    username,
    password,
    cleanup: async () => {
      child.kill("SIGTERM");
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          child.kill("SIGKILL");
          resolve();
        }, 3000);
        child.once("exit", () => {
          clearTimeout(timer);
          resolve();
        });
      });
      await rm(tempDir, { recursive: true, force: true });
    },
  };
}

function resolveBrowserLaunchOptions(engine: typeof chromium | typeof webkit):
  | { launchOptions: Record<string, unknown> }
  | { skipReason: string } {
  if (existsSync(engine.executablePath())) {
    return { launchOptions: {} };
  }
  if (engine.name() === "chromium") {
    const systemChrome = SYSTEM_CHROME_PATHS.find((candidate) => existsSync(candidate));
    if (systemChrome) {
      return { launchOptions: { executablePath: systemChrome } };
    }
  }
  return {
    skipReason: `Playwright ${engine.name()} browser binary is not installed (${engine.executablePath()})`,
  };
}

const serverCtx = await startTestServer();
test.after(async () => {
  await serverCtx.cleanup();
});

for (const engine of [chromium, webkit]) {
  test(
    `${engine.name()}: mobile workbench authenticates, keeps navigation in viewport, and syncs edits to cloud`,
    { timeout: 90_000 },
    async (t) => {
      const resolved = resolveBrowserLaunchOptions(engine);
      if ("skipReason" in resolved) {
        t.skip(resolved.skipReason);
        return;
      }

      const browser = await engine.launch(resolved.launchOptions);
      t.after(() => browser.close());
      const context = await browser.newContext({
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
      });
      const page = await context.newPage();
      const pageErrors: string[] = [];
      page.on("pageerror", (error) => pageErrors.push(error.message));

      // Authenticate via real /api/auth/login and create cloud resume via /api/resumes
      const loginResp = await context.request.post(`${serverCtx.origin}/api/auth/login`, {
        data: { username: serverCtx.username, password: serverCtx.password },
      });
      assert.equal(loginResp.status(), 200, "login must succeed");

      const resumeId = `mobile-wb-${engine.name()}-${Date.now()}`;
      const resumePayload = {
        ...structuredClone(initialResumeState),
        id: resumeId,
        createdAt: "2026-09-27T00:00:00.000Z",
        updatedAt: "2026-09-27T00:00:00.000Z",
        activeSection: "skills",
        skillContent: "<p>Scrollable resume content</p>".repeat(12),
      };
      const createResp = await context.request.post(`${serverCtx.origin}/api/resumes`, {
        data: resumePayload,
      });
      assert.equal(createResp.status(), 201, "creating cloud resume must succeed");

      // Set zh locale cookie for predictable Chinese tab labels
      await context.addCookies([
        { name: "NEXT_LOCALE", value: "zh", url: serverCtx.origin },
      ]);

      await page.goto(`${serverCtx.origin}/app/workbench/${resumeId}`);
      const contentButton = page.getByRole("button", { name: "内容", exact: true });
      await contentButton.waitFor({ timeout: 20_000 });
      assert.match(
        (await page.locator('meta[name="viewport"]').getAttribute("content")) || "",
        /viewport-fit=cover/
      );

      // Exercise normal, compact/keyboard-sized, short landscape, and narrow viewports
      // with explicit safe-area bottom insets (0 and 34).
      for (const viewport of [
        { width: 390, height: 844 },
        { width: 390, height: 660 },
        { width: 390, height: 360 },
        { width: 667, height: 375 },
        { width: 320, height: 568 },
      ]) {
        await page.setViewportSize(viewport);
        const isCompactHeight = viewport.height < 500;
        const expectedHeaderHeight = isCompactHeight ? 48 : 56;
        const expectedNavBaseHeight = isCompactHeight ? 49 : 65;

        for (const inset of [0, 34]) {
          await contentButton.evaluate((button, padding) => {
            button.parentElement!.parentElement!.style.paddingBottom = `${padding}px`;
          }, inset);
          for (const tab of ["内容", "样式", "预览"]) {
            await page.getByRole("button", { name: tab, exact: true }).click();
            await page.waitForTimeout(250);
            const layout = await contentButton.evaluate((button) => {
              const nav = button.parentElement!.parentElement!;
              const rect = nav.getBoundingClientRect();
              const main = document.querySelector("main")!.getBoundingClientRect();
              const header = document.querySelector("header")!.getBoundingClientRect();
              const buttons = Array.from(nav.querySelectorAll("button")).map((item) => {
                const box = item.getBoundingClientRect();
                return { top: box.top, bottom: box.bottom, left: box.left, right: box.right };
              });
              return {
                top: rect.top,
                bottom: rect.bottom,
                height: rect.height,
                mainBottom: main.bottom,
                headerHeight: header.height,
                viewportHeight: window.innerHeight,
                viewportWidth: window.innerWidth,
                locked: getComputedStyle(document.body).position,
                buttons,
              };
            });
            const scenario = `${engine.name()} ${viewport.width}x${viewport.height}, ${tab}, inset ${inset}: ${JSON.stringify(layout)}`;
            assert.ok(Math.abs(layout.bottom - layout.viewportHeight) < 1, scenario);
            assert.ok(Math.abs(layout.mainBottom - layout.viewportHeight) < 1, scenario);
            assert.ok(Math.abs(layout.height - (expectedNavBaseHeight + inset)) <= 1, scenario);
            assert.ok(Math.abs(layout.headerHeight - expectedHeaderHeight) <= 1, scenario);
            assert.equal(layout.locked, "fixed", scenario);
            for (const button of layout.buttons) {
              assert.ok(button.top >= layout.top - 0.5 && button.bottom <= layout.bottom - inset + 1, scenario);
              assert.ok(button.left >= -0.5 && button.right <= layout.viewportWidth + 0.5, scenario);
            }
          }
        }
      }
      await page.screenshot({ path: `${artifacts}/${engine.name()}-320.png` });

      // Edit content in Tiptap and verify it persists to cloud storage
      await page.setViewportSize({ width: 390, height: 660 });
      await contentButton.click();
      const editor = page.locator('.tiptap[contenteditable="true"]:visible').first();
      await editor.waitFor({ timeout: 10_000 });
      await editor.click();
      await page.keyboard.press("End");
      const putPromise = page.waitForResponse(
        (res) => res.url().includes(`/api/resumes/${resumeId}`) && res.request().method() === "PUT",
        { timeout: 10_000 }
      );
      await page.keyboard.type(" Mobile edit retained");
      const putResp = await putPromise;
      assert.equal(putResp.status(), 200, "cloud PUT must succeed after mobile edit");

      const cloudGet = await context.request.get(`${serverCtx.origin}/api/resumes/${resumeId}`);
      assert.equal(cloudGet.status(), 200);
      const cloudBody = (await cloudGet.json()) as { resume: { skillContent?: string } };
      assert.match(cloudBody.resume.skillContent || "", /Mobile edit retained/);

      // Switch to desktop viewport, verify preview mounts and navigating back unlocks body scroll
      await page.setViewportSize({ width: 1024, height: 768 });
      await contentButton.waitFor({ state: "hidden", timeout: 10_000 });
      await page.locator("#resume-preview").waitFor({ timeout: 10_000 });
      await page.locator("header").getByText(/^Nam简历$/).click();
      await page.waitForURL("**/app/dashboard/resumes", { timeout: 10_000 });
      await page.getByRole("heading", { name: "我的简历" }).waitFor({ timeout: 10_000 });
      assert.equal(
        await page.locator("body").evaluate((body) => body.classList.contains("workbench-body-lock")),
        false
      );
      assert.deepEqual(pageErrors, []);
    }
  );
}
