/* Browser-direct gateway client (feature-flagged).
 *
 * When NEXT_PUBLIC_ANYVOICE_GATEWAY_URL is set, the heavy/sensitive AnyVoice API
 * calls go straight from the browser to the gateway facade over Tailscale
 * (…/v1/apps/anyvoice/*), bypassing the Vercel proxy — so the voice API can be
 * tailnet-only while the UI stays public. When the env is unset, anyvoiceFetch
 * is a transparent pass-through to the existing Vercel routes (zero behavior
 * change), which is the default.
 *
 * Auth: a short OAuth-gated mint endpoint (/api/gateway-token) hands the
 * authenticated browser the apps/anyvoice-scoped bearer token. It is kept in
 * memory only (never localStorage), and refreshed once on a 401. The facade is
 * tailnet-only, so the token is unusable off the tailnet (tailnet + token =
 * double gate).
 *
 * Only the paths the facade actually exposes are redirected; anything else
 * (e.g. /api/runs, /api/voice-profile?profileId, audio <audio src>) falls
 * through to the Vercel route unchanged. The facade path mapping mirrors the
 * gateway's gatewayFacadePath() and scripts/smoke-production-boundary.mjs —
 * keep the three in sync.
 */

const GATEWAY_BASE = (process.env.NEXT_PUBLIC_ANYVOICE_GATEWAY_URL || "").replace(/\/+$/, "");

export function isGatewayDirect(): boolean {
  return Boolean(GATEWAY_BASE);
}

/**
 * Map an internal Vercel API path to the facade path, or null when the facade
 * does not serve it (caller then uses the Vercel route). Query strings are
 * ignored for matching and re-appended by anyvoiceFetch.
 */
export function facadePathFor(internalPath: string): string | null {
  const pathname = internalPath.split("?")[0].replace(/\/+$/, "");
  if (pathname === "/api/voice-profile/profiles") return "/profiles";
  if (pathname === "/api/voice-profile/enroll/youtube") return "/enroll/youtube";
  if (pathname === "/api/clone/stream" || pathname === "/api/local-worker/clone/stream") return "/clone/stream";
  const profile = pathname.match(/^\/api\/voice-profile\/profiles\/([^/]+)$/);
  if (profile) return `/profiles/${profile[1]}`;
  const audio = pathname.match(/^\/api\/runs\/([^/]+)\/audio$/);
  if (audio) return `/runs/${audio[1]}/audio`;
  return null;
}

let tokenPromise: Promise<string> | null = null;

/** Mint (and cache) the apps/anyvoice bearer token from the OAuth-gated route. */
async function gatewayToken(force = false): Promise<string> {
  if (force) tokenPromise = null;
  if (!tokenPromise) {
    tokenPromise = (async () => {
      const res = await fetch("/api/gateway-token", { cache: "no-store" });
      if (!res.ok) throw new Error(`gateway-token ${res.status}`);
      const payload = (await res.json().catch(() => ({}))) as { token?: string };
      if (!payload.token) throw new Error("gateway-token: missing token");
      return payload.token;
    })().catch((err) => {
      tokenPromise = null; // let the next call retry the mint
      throw err;
    });
  }
  return tokenPromise;
}

/**
 * Drop-in replacement for fetch() against the AnyVoice API. Routes
 * facade-eligible paths browser-direct (bearer + one 401 refresh); everything
 * else falls through to the Vercel route unchanged.
 */
export async function anyvoiceFetch(internalPath: string, init: RequestInit = {}): Promise<Response> {
  const facade = isGatewayDirect() ? facadePathFor(internalPath) : null;
  if (!facade) return fetch(internalPath, init);

  const q = internalPath.indexOf("?");
  const query = q === -1 ? "" : internalPath.slice(q);
  const url = `${GATEWAY_BASE}${facade}${query}`;
  const call = (token: string) =>
    fetch(url, { ...init, headers: { ...(init.headers || {}), Authorization: `Bearer ${token}` } });

  const res = await call(await gatewayToken());
  if (res.status !== 401) return res;
  return call(await gatewayToken(true)); // token may have rotated — refresh once
}

/**
 * Resolve a playable/downloadable URL for an `/api/runs/{id}/audio` path. In
 * gateway-direct mode an `<audio src>` / download link can't carry a bearer, so
 * we fetch the bytes (bearer + 401-refresh) and hand back a `blob:` object URL;
 * otherwise the Vercel path is returned unchanged. The caller owns revoking any
 * `blob:` URL it stops using (see useAudioSrc / downloadAudio).
 */
export async function audioObjectUrl(internalPath: string): Promise<string> {
  if (!isGatewayDirect()) return internalPath;
  const res = await anyvoiceFetch(internalPath);
  if (!res.ok) throw new Error(`audio fetch failed (${res.status})`);
  return URL.createObjectURL(await res.blob());
}

/** Trigger a browser download of an audio path (bearer-fetched in gateway-direct mode). */
export async function downloadAudio(internalPath: string, filename: string): Promise<void> {
  const url = await audioObjectUrl(internalPath);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
  if (url.startsWith("blob:")) setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
