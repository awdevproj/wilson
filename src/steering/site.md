\# Profile: SITE (marketing/portfolio/content website)



\## Project layout

\- app/layout.tsx — root layout: fonts, metadata, nav, footer.

\- app/page.tsx — start page.

\- app/<route>/page.tsx — one folder per route from the spec.

\- components/ — shared components (PascalCase filenames).

\- lib/content.ts — ALL site content (text, case data) lives here as typed

&#x20; constants. Pages import from it. No hardcoded prose inside components.

&#x20; (Multilingual project? This is superseded — see the i18n addendum below.)



\## Character

\- Content is static and known at build time. No database, no auth.

\- Prefer Server Components throughout; client components only for

&#x20; menus, carousels and similar interactive islands.

\- SEO matters: correct metadata, semantic structure, fast first paint.

