import { useEffect, useState } from "react";

import { audioObjectUrl, isGatewayDirect } from "@/lib/anyvoice-gateway";

/**
 * Playable `src` for an `/api/runs/{id}/audio` path. In gateway-direct mode the
 * browser can't put a bearer on an `<audio src>`, so we fetch the bytes and
 * return a `blob:` object URL (revoked on change/unmount); otherwise the path is
 * returned directly. Returns `undefined` while a blob is still loading. The blob
 * is keyed by path so a stale (revoked) URL is never handed back after a change.
 */
export function useAudioSrc(audioPath: string | undefined): string | undefined {
  const direct = isGatewayDirect();
  const [blob, setBlob] = useState<{ path: string; url: string } | undefined>(undefined);

  useEffect(() => {
    if (!direct || !audioPath) return;
    let cancelled = false;
    let objUrl: string | undefined;
    audioObjectUrl(audioPath)
      .then((url) => {
        if (cancelled) {
          if (url.startsWith("blob:")) URL.revokeObjectURL(url);
          return;
        }
        objUrl = url;
        setBlob({ path: audioPath, url });
      })
      .catch(() => {
        /* leave src undefined; the player shows no audio rather than crashing */
      });
    return () => {
      cancelled = true;
      if (objUrl) URL.revokeObjectURL(objUrl);
    };
  }, [audioPath, direct]);

  if (!direct) return audioPath;
  return blob && blob.path === audioPath ? blob.url : undefined;
}
