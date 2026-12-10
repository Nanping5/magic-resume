import { createServer } from "node:http";
import { createReadStream, existsSync, realpathSync, statSync } from "node:fs";
import { extname, isAbsolute, normalize, relative, resolve } from "node:path";
import { pipeline, Readable } from "node:stream";
import { pathToFileURL } from "node:url";

const clientDir = resolve(process.cwd(), "dist/client");
const port = Number(process.env.PORT || 3000);
const host = process.env.HOSTNAME || "0.0.0.0";

export const MIME_TYPES = {
  ".cjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".gif": "image/gif",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".otf": "font/otf",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8",
  ".ttf": "font/ttf",
  ".wasm": "application/wasm",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".xml": "application/xml; charset=utf-8"
};

export function getContentType(filePath) {
  const extension = extname(filePath).toLowerCase();
  return MIME_TYPES[extension] || "application/octet-stream";
}

function toHeaders(nodeHeaders, remoteAddress) {
  const headers = new Headers();
  for (const [key, value] of Object.entries(nodeHeaders)) {
    if (typeof value === "undefined") continue;
    // Strip any client-spoofed internal IP header before injecting real socket IP.
    if (key.toLowerCase() === "x-nam-client-ip") continue;
    if (Array.isArray(value)) {
      for (const item of value) headers.append(key, item);
    } else {
      headers.set(key, value);
    }
  }
  if (remoteAddress) {
    headers.set("x-nam-client-ip", String(remoteAddress).replace(/^::ffff:/i, ""));
  }
  return headers;
}

export function resolveStaticFile(pathname, rootDir = clientDir) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  if (!decoded || decoded.includes("\0")) return null;
  if (!existsSync(rootDir)) return null;

  let realRoot;
  try {
    realRoot = realpathSync(rootDir);
  } catch {
    return null;
  }

  const normalized = normalize(decoded).replace(/^[/\\]+/, "");
  const candidatePath = resolve(realRoot, normalized);
  const prelimRel = relative(realRoot, candidatePath);
  if (!prelimRel || prelimRel.startsWith("..") || isAbsolute(prelimRel)) return null;
  if (!existsSync(candidatePath)) return null;

  let realFile;
  try {
    realFile = realpathSync(candidatePath);
  } catch {
    return null;
  }

  const realRel = relative(realRoot, realFile);
  if (!realRel || realRel.startsWith("..") || isAbsolute(realRel)) return null;

  try {
    const stats = statSync(realFile);
    if (!stats.isFile()) return null;
  } catch {
    return null;
  }

  return realFile;
}

function tryServeStatic(req, res, url) {
  if (req.method !== "GET" && req.method !== "HEAD") return false;
  const landing = /^\/(zh|en)(\/|\.html)?$/.exec(url.pathname);
  const landingFile = landing ? resolveStaticFile(`/${landing[1]}.html`) : null;
  if (landingFile && landing[2]) {
    res.statusCode = landing[2] === ".html" ? 301 : 307;
    res.setHeader("Location", `/${landing[1]}${url.search}`);
    res.end();
    return true;
  }
  if (!url.pathname || url.pathname.endsWith("/")) return false;
  const filePath = landingFile || resolveStaticFile(url.pathname);
  if (!filePath) return false;

  res.statusCode = 200;
  res.setHeader("Content-Type", getContentType(filePath));
  if (landingFile) {
    // Always revalidate entry HTML so deployments can replace hashed assets.
    res.setHeader("Cache-Control", "public, max-age=0, must-revalidate");
  } else if (url.pathname.startsWith("/assets/") ||
      /^\/fonts\/(resume|ui)\/[^/]+\.[a-f0-9]{12}\.woff2$/.test(url.pathname) ||
      /^\/(images|template-snapshots\/(zh|en))\/[^/]+\.[a-f0-9]{12}\.webp$/.test(url.pathname)) {
    res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
  } else {
    res.setHeader("Cache-Control", "public, max-age=3600");
  }
  if (url.pathname.startsWith("/fonts/resume/")) {
    res.setHeader("Access-Control-Allow-Origin", "*");
  }

  if (req.method === "HEAD") {
    res.end();
    return true;
  }

  const fileStream = createReadStream(filePath);
  pipeline(fileStream, res, (err) => {
    if (err && err.code !== "ERR_STREAM_PREMATURE_CLOSE") {
      console.error("Static stream error:", err.message);
      if (!res.headersSent) {
        res.statusCode = 500;
        res.end("Internal Server Error");
      } else if (!res.destroyed) {
        res.destroy();
      }
    }
  });
  return true;
}

export function bindRequestAbortController(res) {
  const controller = new AbortController();
  const onClose = () => {
    if (!res.writableEnded) {
      controller.abort();
    }
  };
  res.once("close", onClose);
  const cleanup = () => {
    if (typeof res.off === "function") {
      res.off("close", onClose);
    } else if (typeof res.removeListener === "function") {
      res.removeListener("close", onClose);
    }
  };
  return { signal: controller.signal, cleanup };
}

function appendSetCookie(res, value) {
  const existing = res.getHeader("set-cookie");
  if (!existing) {
    res.setHeader("set-cookie", value);
    return;
  }
  if (Array.isArray(existing)) {
    res.setHeader("set-cookie", [...existing, value]);
    return;
  }
  res.setHeader("set-cookie", [String(existing), value]);
}

async function startServer() {
  const { default: serverEntry } = await import("./dist/server/server.js");

  const server = createServer(async (req, res) => {
    try {
      const hostHeader = req.headers.host || `localhost:${port}`;
      const trustProxy = (process.env.TRUST_PROXY || "false").trim().toLowerCase();
      const allowForwardedProto =
        trustProxy === "true" ||
        trustProxy === "1" ||
        trustProxy === "cloudflare" ||
        trustProxy === "reverse-proxy" ||
        trustProxy === "x-real-ip";
      const rawProto = allowForwardedProto
        ? (req.headers["x-forwarded-proto"] || "http").toString().split(",")[0].trim().toLowerCase()
        : "http";
      const protocol = rawProto === "https" ? "https" : "http";

      let url;
      try {
        url = new URL(req.url || "/", `${protocol}://${hostHeader}`);
        // Reject malformed percent-encoding early with 400 instead of 500.
        decodeURIComponent(url.pathname);
      } catch {
        res.statusCode = 400;
        res.setHeader("Content-Type", "text/plain; charset=utf-8");
        res.end("Bad Request");
        return;
      }

      if (tryServeStatic(req, res, url)) return;

      const method = (req.method || "GET").toUpperCase();
      const hasBody = method !== "GET" && method !== "HEAD";
      const { signal, cleanup: cleanupAbort } = bindRequestAbortController(res);
      const init = {
        method,
        headers: toHeaders(req.headers, req.socket?.remoteAddress),
        signal,
      };

      if (hasBody) {
        init.body = Readable.toWeb(req);
        init.duplex = "half";
      }

      const request = new Request(url, init);
      let response;
      try {
        response = await serverEntry.fetch(request);
      } catch (err) {
        cleanupAbort();
        if (signal.aborted && res.destroyed) {
          return;
        }
        throw err;
      }

      res.statusCode = response.status;
      response.headers.forEach((value, key) => {
        if (key.toLowerCase() === "set-cookie") {
          appendSetCookie(res, value);
        } else {
          res.setHeader(key, value);
        }
      });

      if (method === "HEAD" || !response.body) {
        cleanupAbort();
        res.end();
        return;
      }

      const bodyStream = Readable.fromWeb(response.body);
      pipeline(bodyStream, res, (err) => {
        cleanupAbort();
        if (err && err.code !== "ERR_STREAM_PREMATURE_CLOSE") {
          console.error("Response stream error:", err.message);
          if (!res.destroyed) {
            res.destroy();
          }
        }
      });
    } catch (error) {
      console.error("Server error:", error);
      if (!res.headersSent) {
        res.statusCode = 500;
        res.setHeader("Content-Type", "text/plain; charset=utf-8");
      }
      res.end("Internal Server Error");
    }
  }).listen(port, host, () => {
    console.log(`Server running at http://${host}:${port}`);
  });

  async function gracefulShutdown(signal) {
    console.log(`Received ${signal}, shutting down gracefully...`);
    const hooks = Array.isArray(globalThis.__namShutdownHooks)
      ? globalThis.__namShutdownHooks
      : [];
    server.close(async () => {
      for (const hook of hooks) {
        try {
          await hook();
        } catch (err) {
          console.error("Shutdown hook error:", err);
        }
      }
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 10_000).unref();
  }

  process.on("SIGTERM", () => void gracefulShutdown("SIGTERM"));
  process.on("SIGINT", () => void gracefulShutdown("SIGINT"));
}

function isDirectEntry() {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return pathToFileURL(realpathSync(resolve(entry))).href === import.meta.url;
  } catch {
    return pathToFileURL(resolve(entry)).href === import.meta.url;
  }
}

if (isDirectEntry()) {
  void startServer();
}
