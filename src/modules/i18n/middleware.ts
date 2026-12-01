// middleware.ts — HAND-WRITTEN PROTECTED MODULE. Do not regenerate.
// Shipped by Wilson for every multilingual project. Redirects "/" and any
// path missing a known locale prefix to the best-matching locale (from
// Accept-Language, else the primary locale), preserving the rest of the
// path and query string.

import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { LOCALES, PRIMARY_LOCALE } from "./config";

export function localeMiddleware(request: NextRequest): NextResponse {
  const { pathname } = request.nextUrl;
  const hasLocale = LOCALES.some(
    (l) => pathname === `/${l.code}` || pathname.startsWith(`/${l.code}/`)
  );
  if (hasLocale) return NextResponse.next();

  const acceptLanguage = request.headers.get("accept-language") ?? "";
  const preferred = LOCALES.find((l) =>
    acceptLanguage.toLowerCase().includes(l.code.toLowerCase())
  );
  const locale = preferred?.code ?? PRIMARY_LOCALE;

  // .clone() preserves the search string; only pathname needs rewriting.
  const url = request.nextUrl.clone();
  url.pathname = `/${locale}${pathname === "/" ? "" : pathname}`;
  return NextResponse.redirect(url);
}
