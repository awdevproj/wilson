// LocaleSwitcher.tsx — HAND-WRITTEN PROTECTED MODULE. Do not regenerate.
// Shipped by Wilson for every multilingual project. Swaps the leading
// /<locale> segment of the current path for each configured language.
// Import and render it inside the header of app/[locale]/layout.tsx.

"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { LOCALES } from "./config";

export function LocaleSwitcher({ currentLocale }: { currentLocale: string }) {
  const pathname = usePathname();
  const rest = pathname.split("/").slice(2).join("/"); // drop "" and the locale segment

  return (
    <nav aria-label="Language" className="flex items-center gap-3 text-sm">
      {LOCALES.map((l) => {
        const href = `/${l.code}${rest ? `/${rest}` : ""}`;
        const active = l.code === currentLocale;
        return (
          <Link
            key={l.code}
            href={href}
            aria-current={active ? "page" : undefined}
            className={
              active
                ? "font-semibold underline underline-offset-4"
                : "opacity-70 hover:opacity-100 transition-opacity"
            }
          >
            {l.label}
          </Link>
        );
      })}
    </nav>
  );
}
