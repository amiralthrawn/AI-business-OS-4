import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

// V3: every product page needs a signed-in session (the `aibos_session`
// cookie, lib/api.ts). Without one, go to the sign-in page and come back after.
// The token itself is verified by the backend on every API call; this only
// avoids rendering pages that would all answer "please sign in".
// NEXT_PUBLIC_AUTH_MODE=legacy (the bundled demo) keeps the V2 open access.
// V4 open access (NEXT_PUBLIC_OPEN_ACCESS, on unless "false"): a visitor
// without a session goes to /start, which opens a fresh company for them
// (no email or password) and lands in the configuration phase.
const PUBLIC_PATHS = ["/login", "/signup", "/invitation", "/start", "/boutique"];
const OPEN_ACCESS = process.env.NEXT_PUBLIC_OPEN_ACCESS !== "false";

export function proxy(request: NextRequest) {
  if (process.env.NEXT_PUBLIC_AUTH_MODE === "legacy") return NextResponse.next();
  const { pathname, search } = request.nextUrl;
  if (PUBLIC_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`))) return NextResponse.next();
  if (request.cookies.get("aibos_session")?.value) return NextResponse.next();
  const login = new URL(OPEN_ACCESS ? "/start" : "/login", request.url);
  login.searchParams.set("next", `${pathname}${search}`);
  return NextResponse.redirect(login);
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)"],
};
