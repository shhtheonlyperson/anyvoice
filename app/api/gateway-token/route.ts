import { NextResponse } from "next/server";
import { auth } from "@/auth";

// OAuth-gated token mint for browser-direct gateway access. Hands the
// authenticated browser the apps/anyvoice-scoped bearer token so it can call
// the tailnet facade (…/v1/apps/anyvoice/*) directly. The token is a
// server-only secret (never shipped in the client bundle), and the facade is
// tailnet-only, so a leaked token is unusable off the tailnet (tailnet + token
// = double gate). Static single-user token for v1; a short-lived signed JWT is
// the documented hardening follow-up.
//
// The middleware (proxy.ts) already OAuth-gates this route; the auth() check
// here is defense-in-depth.
export const dynamic = "force-dynamic";

export async function GET() {
  const session = await auth();
  if (!session?.user?.email) {
    return NextResponse.json({ status: "error", message: "unauthorized" }, { status: 401 });
  }
  const token = (process.env.ANYVOICE_GATEWAY_BROWSER_TOKEN || "").trim();
  if (!token) {
    return NextResponse.json(
      { status: "error", message: "ANYVOICE_GATEWAY_BROWSER_TOKEN is not configured" },
      { status: 503 },
    );
  }
  return NextResponse.json({ token }, { headers: { "cache-control": "no-store" } });
}
