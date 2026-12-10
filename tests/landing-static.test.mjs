import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

async function findFreePort() {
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

async function waitForReady(url) {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${url}/zh`);
      if (res.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

let origin = process.env.LANDING_TEST_URL;
let cleanup = async () => {};

if (!origin) {
  if (!existsSync("dist/server/server.js") || !existsSync("dist/client")) {
    throw new Error("dist/ missing. Run `pnpm build` first or pass LANDING_TEST_URL.");
  }
  const tempDir = await mkdtemp(join(tmpdir(), "nam-landing-test-"));
  const port = await findFreePort();
  origin = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ["server.mjs"], {
    env: {
      ...process.env,
      NODE_ENV: "production",
      PORT: String(port),
      HOSTNAME: "127.0.0.1",
      DATABASE_PATH: join(tempDir, "test.db"),
      JWT_SECRET: "landing-static-test-jwt-secret-32-chars!!",
      COOKIE_SECURE: "false",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  await waitForReady(origin);
  cleanup = async () => {
    child.kill("SIGTERM");
    await new Promise((resolve) => {
      const t = setTimeout(() => {
        child.kill("SIGKILL");
        resolve();
      }, 3000);
      child.once("exit", () => {
        clearTimeout(t);
        resolve();
      });
    });
    await rm(tempDir, { recursive: true, force: true });
  };
}

test.after(async () => {
  await cleanup();
});

for (const locale of ["zh", "en"]) {
  test(`${locale} landing page renders with correct lang and no editor preload`, async () => {
    const response = await fetch(`${origin}/${locale}?source=static-test`, {
      headers: { cookie: `NEXT_LOCALE=${locale === "zh" ? "en" : "zh"}` },
    });
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type") || "", /text\/html/);
    const html = await response.text();
    assert.match(html, new RegExp(`<html[^>]+lang="${locale}"`));
    assert.ok(!html.includes("__name("), "inline theme script must be self-contained");
    assert.ok(!html.includes("useResumeStore"), "landing must not preload resume data");
    assert.match(html, /rel="manifest" href="\/manifest\.webmanifest"/);
    const head = await fetch(`${origin}/${locale}`, { method: "HEAD" });
    assert.equal(head.status, 200);
  });
}

test("versioned landing image is cached, resized under 100KB, and full PNG is not used inline", async () => {
  const response = await fetch(`${origin}/zh`);
  const html = await response.text();
  const imagePath = html.match(/src="(\/assets\/editor-1280-[^"]+\.webp)"/)?.[1];
  assert.ok(imagePath, "expected hashed editor-1280 webp asset in landing HTML");
  assert.ok(!html.includes('src="/web-shot.png"'));
  const image = await fetch(`${origin}${imagePath}`);
  assert.equal(image.status, 200);
  assert.match(image.headers.get("cache-control") || "", /max-age=31536000.*immutable/);
  assert.match(image.headers.get("content-type") || "", /image\/webp/);
  assert.ok((await image.arrayBuffer()).byteLength < 100_000);
});

test("dynamic API, manifest, invalid locale /offerin, and removed third-party verification behave properly", async () => {
  const me = await fetch(`${origin}/api/auth/me`);
  assert.equal(me.status, 200);
  assert.deepEqual(await me.json(), { user: null });
  assert.match(me.headers.get("cache-control") || "", /no-store/);

  const resumes = await fetch(`${origin}/api/resumes`);
  assert.equal(resumes.status, 401);
  assert.match(resumes.headers.get("cache-control") || "", /no-store/);

  const manifest = await fetch(`${origin}/manifest.webmanifest`);
  assert.equal(manifest.status, 200);
  const manifestJson = await manifest.json();
  assert.ok(manifestJson.name);

  const badLocale = await fetch(`${origin}/offerin`);
  assert.equal(badLocale.status, 404, "/offerin invalid locale must return 404, not 200");

  const removedVerify = await fetch(`${origin}/baidu_verify_codeva-us6tyoiVto.html`);
  assert.equal(removedVerify.status, 404, "third-party Baidu verification file must be removed");

  const removedOrca = await fetch(`${origin}/api/orcarouter/exchange`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
  });
  assert.equal(removedOrca.status, 404, "removed OrcaRouter exchange route must return 404");

  const unknown = await fetch(`${origin}/nonexistent/performance-test`);
  assert.equal(unknown.status, 404, "unknown routes must not become a 200 SPA fallback");
});
