import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

describe("facadePathFor", () => {
  it("maps facade-eligible paths and returns null for everything else", async () => {
    const { facadePathFor } = await import("@/lib/anyvoice-gateway");
    expect(facadePathFor("/api/voice-profile/profiles")).toBe("/profiles");
    expect(facadePathFor("/api/voice-profile/profiles/p_1")).toBe("/profiles/p_1");
    expect(facadePathFor("/api/voice-profile/enroll/youtube")).toBe("/enroll/youtube");
    expect(facadePathFor("/api/clone/stream")).toBe("/clone/stream");
    expect(facadePathFor("/api/local-worker/clone/stream")).toBe("/clone/stream");
    expect(facadePathFor("/api/runs/j1/audio")).toBe("/runs/j1/audio");
    // Query strings are ignored for matching.
    expect(facadePathFor("/api/voice-profile/profiles?x=1")).toBe("/profiles");
    // Not exposed by the facade → null (caller uses the Vercel route).
    expect(facadePathFor("/api/runs?limit=12")).toBeNull();
    expect(facadePathFor("/api/voice-profile?profileId=p")).toBeNull();
    expect(facadePathFor("/api/voice-profile/import")).toBeNull();
  });
});

describe("anyvoiceFetch", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it("is a transparent passthrough when the gateway env is unset", async () => {
    vi.resetModules();
    vi.stubEnv("NEXT_PUBLIC_ANYVOICE_GATEWAY_URL", "");
    const fetchMock = vi.fn(async () => new Response("[]", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const { anyvoiceFetch, isGatewayDirect } = await import("@/lib/anyvoice-gateway");
    expect(isGatewayDirect()).toBe(false);
    await anyvoiceFetch("/api/voice-profile/profiles", { cache: "no-store" });
    expect(fetchMock).toHaveBeenCalledWith("/api/voice-profile/profiles", { cache: "no-store" });
  });

  describe("gateway-direct mode", () => {
    const BASE = "https://gw.test/v1/apps/anyvoice";
    beforeEach(() => {
      vi.resetModules();
      vi.stubEnv("NEXT_PUBLIC_ANYVOICE_GATEWAY_URL", BASE);
    });

    it("mints a bearer token, calls the facade, and refreshes once on 401", async () => {
      const calls: Array<{ url: string; auth?: string }> = [];
      let mintCount = 0;
      let facadeCount = 0;
      const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
        const auth = (init?.headers as Record<string, string> | undefined)?.Authorization;
        calls.push({ url: String(url), auth });
        if (String(url) === "/api/gateway-token") {
          mintCount += 1;
          return new Response(JSON.stringify({ token: `tok${mintCount}` }), { status: 200 });
        }
        facadeCount += 1;
        return new Response("[]", { status: facadeCount === 1 ? 401 : 200 }); // stale token first
      });
      vi.stubGlobal("fetch", fetchMock);

      const { anyvoiceFetch } = await import("@/lib/anyvoice-gateway");
      const res = await anyvoiceFetch("/api/voice-profile/profiles", { cache: "no-store" });
      expect(res.status).toBe(200);
      expect(calls.map((c) => c.url)).toEqual([
        "/api/gateway-token",
        `${BASE}/profiles`,
        "/api/gateway-token",
        `${BASE}/profiles`,
      ]);
      expect(calls[1].auth).toBe("Bearer tok1");
      expect(calls[3].auth).toBe("Bearer tok2");
    });

    it("re-appends the query string onto the facade URL", async () => {
      const fetchMock = vi.fn(async (url: string) => {
        if (String(url) === "/api/gateway-token") return new Response(JSON.stringify({ token: "t" }), { status: 200 });
        return new Response("{}", { status: 200 });
      });
      vi.stubGlobal("fetch", fetchMock);
      const { anyvoiceFetch } = await import("@/lib/anyvoice-gateway");
      await anyvoiceFetch("/api/runs/j1/audio?format=wav", { headers: { Range: "bytes=0-1" } });
      expect(fetchMock).toHaveBeenCalledWith(`${BASE}/runs/j1/audio?format=wav`, {
        headers: { Range: "bytes=0-1", Authorization: "Bearer t" },
      });
    });

    it("passes unmapped paths through to the Vercel route even when gateway-direct", async () => {
      const fetchMock = vi.fn(async () => new Response("[]", { status: 200 }));
      vi.stubGlobal("fetch", fetchMock);
      const { anyvoiceFetch } = await import("@/lib/anyvoice-gateway");
      await anyvoiceFetch("/api/runs?limit=12");
      expect(fetchMock).toHaveBeenCalledWith("/api/runs?limit=12", {});
    });
  });
});

describe("audioObjectUrl / downloadAudio", () => {
  const origCreate = URL.createObjectURL;
  const origRevoke = URL.revokeObjectURL;
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    URL.createObjectURL = origCreate;
    URL.revokeObjectURL = origRevoke;
    vi.resetModules();
  });

  it("returns the path unchanged when the gateway env is unset", async () => {
    vi.resetModules();
    vi.stubEnv("NEXT_PUBLIC_ANYVOICE_GATEWAY_URL", "");
    const { audioObjectUrl } = await import("@/lib/anyvoice-gateway");
    expect(await audioObjectUrl("/api/runs/j1/audio")).toBe("/api/runs/j1/audio");
  });

  it("bearer-fetches the facade audio and returns a blob URL in gateway-direct mode", async () => {
    vi.resetModules();
    vi.stubEnv("NEXT_PUBLIC_ANYVOICE_GATEWAY_URL", "https://gw.test/v1/apps/anyvoice");
    const calls: Array<{ url: string; auth?: string }> = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      const auth = (init?.headers as Record<string, string> | undefined)?.Authorization;
      calls.push({ url: String(url), auth });
      if (String(url) === "/api/gateway-token") return new Response(JSON.stringify({ token: "tok" }), { status: 200 });
      return new Response("AUDIO", { status: 200 });
    }));
    URL.createObjectURL = vi.fn(() => "blob:fake-123") as typeof URL.createObjectURL;

    const { audioObjectUrl } = await import("@/lib/anyvoice-gateway");
    const out = await audioObjectUrl("/api/runs/j1/audio");
    expect(out).toBe("blob:fake-123");
    expect(calls.map((c) => c.url)).toEqual([
      "/api/gateway-token",
      "https://gw.test/v1/apps/anyvoice/runs/j1/audio",
    ]);
    expect(calls[1].auth).toBe("Bearer tok");
  });

  it("downloadAudio fetches the wav and clicks a download anchor with the filename", async () => {
    vi.resetModules();
    vi.stubEnv("NEXT_PUBLIC_ANYVOICE_GATEWAY_URL", "https://gw.test/v1/apps/anyvoice");
    const fetched: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      fetched.push(String(url));
      if (String(url) === "/api/gateway-token") return new Response(JSON.stringify({ token: "tok" }), { status: 200 });
      return new Response("WAV", { status: 200 });
    }));
    URL.createObjectURL = vi.fn(() => "blob:dl-1") as typeof URL.createObjectURL;
    URL.revokeObjectURL = vi.fn() as typeof URL.revokeObjectURL;
    let clickedDownload: string | null = null;
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      clickedDownload = this.getAttribute("download");
    });

    const { downloadAudio } = await import("@/lib/anyvoice-gateway");
    await downloadAudio("/api/runs/j1/audio?format=wav", "my-voice.wav");
    expect(clickSpy).toHaveBeenCalledOnce();
    expect(clickedDownload).toBe("my-voice.wav");
    expect(fetched).toContain("https://gw.test/v1/apps/anyvoice/runs/j1/audio?format=wav");
  });
});
