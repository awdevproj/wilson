// Copied to the project root as middleware.ts — HAND-WRITTEN PROTECTED
// MODULE, do not regenerate. Next.js requires middleware at the project
// root; the real logic lives in the protected lib/modules/i18n/middleware.

export { localeMiddleware as middleware } from "@/lib/modules/i18n/middleware";

export const config = {
  matcher: ["/((?!_next|api|.*\\..*).*)"],
};
