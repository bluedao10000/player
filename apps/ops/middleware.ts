import { NextRequest, NextResponse } from "next/server";
import { addSecurityHeaders, authorize, editorRequestHeaders, eventStreamCacheControl } from "./src/server/access";

export async function middleware(request: NextRequest) {
  const access = await authorize(request, {
    CF_ACCESS_TEAM_DOMAIN: process.env.CF_ACCESS_TEAM_DOMAIN,
    CF_ACCESS_AUD: process.env.CF_ACCESS_AUD,
    OPS_ACCESS_TOKEN: process.env.OPS_ACCESS_TOKEN,
    OPS_BASIC_EDITOR_EMAIL: process.env.OPS_BASIC_EDITOR_EMAIL,
    OPS_ORIGIN: process.env.OPS_ORIGIN,
    OPS_DEMO: process.env.OPS_DEMO,
    METRICS_TOKEN: process.env.METRICS_TOKEN,
    CRON_SECRET: process.env.CRON_SECRET,
    OPS_METRICS_CRON_SECRET: process.env.OPS_METRICS_CRON_SECRET,
  }, true);
  if (access instanceof Response) return access;

  const response = NextResponse.next({ request: { headers: editorRequestHeaders(request, access) } });
  addSecurityHeaders(response.headers);
  const path = request.nextUrl.pathname;
  if (path.startsWith("/api/")) {
    response.headers.set("Cache-Control", path === "/api/chat" ? eventStreamCacheControl : "private, no-store");
  }
  return response;
}

export const config = { matcher: ["/:path*"] };
