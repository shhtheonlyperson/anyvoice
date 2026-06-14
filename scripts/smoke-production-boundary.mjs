#!/usr/bin/env node

const SITE_URL = cleanUrl(process.env.ANYVOICE_SITE_URL || "https://voice.theonlyperson.com");
const WORKER_URL = cleanUrl(process.env.ANYVOICE_WORKER_URL || "");
const WORKER_TOKEN = (process.env.ANYVOICE_WORKER_TOKEN || "").trim();
const GATEWAY_ANYVOICE_URL = cleanUrl(process.env.GATEWAY_ANYVOICE_URL || "");
const GATEWAY_ANYVOICE_TOKEN = (process.env.GATEWAY_ANYVOICE_TOKEN || "").trim();
const HOT_WORKER_URL = cleanUrl(process.env.ANYVOICE_HOT_WORKER_URL || "http://127.0.0.1:8765");
const AUDIO_JOB_ID = (process.env.ANYVOICE_SMOKE_JOB_ID || "").trim();
const AUTH_SECRET = (process.env.ANYVOICE_SMOKE_AUTH_SECRET || process.env.AUTH_SECRET || "").trim();
const AUTH_EMAIL = (process.env.ANYVOICE_SMOKE_AUTH_EMAIL || "shh@theonlyperson.com").trim();

const results = [];

function cleanUrl(value) {
  return String(value || "").trim().replace(/\/+$/, "");
}

function joinUrl(base, path) {
  const url = new URL(`${base}/`);
  const basePath = url.pathname.replace(/\/+$/, "");
  url.pathname = `${basePath}${path.startsWith("/") ? path : `/${path}`}`;
  return url.toString();
}

function isGatewayAnyVoiceUrl(base) {
  try {
    return new URL(base).pathname.replace(/\/+$/, "") === "/v1/apps/anyvoice";
  } catch {
    return false;
  }
}

function workerPath(base, rawPath) {
  if (!isGatewayAnyVoiceUrl(base)) return joinUrl(base, rawPath);
  if (rawPath === "/api/voice-profile/profiles") return joinUrl(base, "/profiles");
  if (rawPath === "/api/local-worker/clone/stream") return joinUrl(base, "/clone/stream");
  const audio = rawPath.match(/^\/api\/runs\/([^/]+)\/audio$/);
  if (audio) return joinUrl(base, `/runs/${audio[1]}/audio`);
  return joinUrl(base, rawPath);
}

async function check(name, fn) {
  const started = Date.now();
  try {
    const detail = await fn();
    results.push({ name, ok: true, ms: Date.now() - started, detail });
  } catch (error) {
    results.push({
      name,
      ok: false,
      ms: Date.now() - started,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

async function request(url, init = {}) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), Number(process.env.ANYVOICE_SMOKE_TIMEOUT_MS || 15000));
  try {
    return await fetch(url, { ...init, signal: controller.signal, redirect: init.redirect || "manual" });
  } finally {
    clearTimeout(timeout);
  }
}

function requireStatus(res, allowed) {
  if (!allowed.includes(res.status)) {
    throw new Error(`unexpected status ${res.status}`);
  }
}

async function authSessionCookie() {
  if (!AUTH_SECRET) return "";
  const { encode } = await import("@auth/core/jwt");
  const cookieName = SITE_URL.startsWith("https://") ? "__Secure-authjs.session-token" : "authjs.session-token";
  const token = await encode({
    token: {
      name: "AnyVoice Smoke",
      email: AUTH_EMAIL,
      sub: "anyvoice-smoke",
    },
    secret: AUTH_SECRET,
    salt: cookieName,
    maxAge: 60,
  });
  return `${cookieName}=${token}`;
}

await check("site auth providers", async () => {
  const res = await request(joinUrl(SITE_URL, "/api/auth/providers"), { redirect: "follow" });
  requireStatus(res, [200]);
  const json = await res.json();
  if (!json.google) throw new Error("google provider missing");
  return { status: res.status, providers: Object.keys(json) };
});

await check("site csrf", async () => {
  const res = await request(joinUrl(SITE_URL, "/api/auth/csrf"), { redirect: "follow" });
  requireStatus(res, [200]);
  const json = await res.json();
  if (!json.csrfToken) throw new Error("csrf token missing");
  return { status: res.status, csrfLength: String(json.csrfToken).length };
});

await check("site homepage gate", async () => {
  const res = await request(`${SITE_URL}/`);
  requireStatus(res, [200, 307, 308]);
  return { status: res.status, location: res.headers.get("location") };
});

if (AUTH_SECRET) {
  await check("site authenticated profiles proxy", async () => {
    const cookie = await authSessionCookie();
    const res = await request(joinUrl(SITE_URL, "/api/voice-profile/profiles"), {
      headers: { Cookie: cookie },
      redirect: "manual",
    });
    requireStatus(res, [200]);
    const json = await res.json();
    if (!Array.isArray(json.profiles)) throw new Error("profiles array missing");
    return { status: res.status, profileCount: json.profiles.length };
  });
}

if (HOT_WORKER_URL) {
  await check("local hot worker health", async () => {
    const res = await request(joinUrl(HOT_WORKER_URL, "/health"), { redirect: "follow" });
    requireStatus(res, [200]);
    const json = await res.json();
    return { ok: json.ok === true, modelLoaded: json.modelLoaded === true };
  });
}

async function checkAnyVoiceFacade(label, baseUrl, token) {
  if (!baseUrl || !token) {
    results.push({ name: label, ok: false, ms: 0, error: "missing URL or token" });
    return;
  }

  await check(`${label} provider/profile`, async () => {
    const providerUrl = isGatewayAnyVoiceUrl(baseUrl)
      ? joinUrl(baseUrl, "/provider-status")
      : workerPath(baseUrl, "/api/voice-profile/profiles");
    const res = await request(providerUrl, { headers: { Authorization: `Bearer ${token}` }, redirect: "follow" });
    requireStatus(res, [200]);
    const text = await res.text();
    return { status: res.status, contentType: res.headers.get("content-type"), bodyBytes: text.length };
  });

  await check(`${label} rejects bad token`, async () => {
    const profileUrl = isGatewayAnyVoiceUrl(baseUrl)
      ? joinUrl(baseUrl, "/profiles")
      : workerPath(baseUrl, "/api/voice-profile/profiles");
    const res = await request(profileUrl, { headers: { Authorization: "Bearer definitely-wrong" } });
    requireStatus(res, [401, 403, 404]);
    return { status: res.status };
  });

  if (AUDIO_JOB_ID) {
    await check(`${label} audio range`, async () => {
      const audioUrl = isGatewayAnyVoiceUrl(baseUrl)
        ? joinUrl(baseUrl, `/runs/${encodeURIComponent(AUDIO_JOB_ID)}/audio`)
        : workerPath(baseUrl, `/api/runs/${encodeURIComponent(AUDIO_JOB_ID)}/audio`);
      const res = await request(audioUrl, {
        headers: { Authorization: `Bearer ${token}`, Range: "bytes=0-15" },
        redirect: "follow",
      });
      requireStatus(res, [200, 206, 404]);
      return {
        status: res.status,
        contentType: res.headers.get("content-type"),
        contentRange: res.headers.get("content-range"),
      };
    });
  }
}

await checkAnyVoiceFacade("configured worker", WORKER_URL, WORKER_TOKEN);
if (GATEWAY_ANYVOICE_URL || GATEWAY_ANYVOICE_TOKEN) {
  await checkAnyVoiceFacade("gateway anyvoice", GATEWAY_ANYVOICE_URL, GATEWAY_ANYVOICE_TOKEN);
}

const failed = results.filter((row) => !row.ok);
for (const row of results) {
  const marker = row.ok ? "PASS" : "FAIL";
  const data = row.ok ? row.detail : { error: row.error };
  console.log(`${marker} ${row.name} ${row.ms}ms ${JSON.stringify(data)}`);
}

if (failed.length) {
  console.error(`AnyVoice production boundary smoke failed: ${failed.length}/${results.length}`);
  process.exit(1);
}

console.log(`AnyVoice production boundary smoke passed: ${results.length}/${results.length}`);
