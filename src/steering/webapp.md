\# Profile: WEBAPP (data-driven application, PWA)



\## Project layout

\- app/layout.tsx — root layout: fonts, metadata, app shell (nav tabs).

\- app/<view>/page.tsx — one folder per main view from the spec.

\- components/ — shared components (PascalCase filenames).

\- lib/supabase.ts — Supabase client. Reads NEXT\_PUBLIC\_SUPABASE\_URL and

&#x20; NEXT\_PUBLIC\_SUPABASE\_ANON\_KEY from env. Include a .env.local.example

&#x20; file documenting both variables.

\- lib/types.ts — shared domain types for the app's data model.

\- Protected modules are copied into the project before generation and

&#x20; keep their given paths (e.g. lib/modules/...). Import them from there.

&#x20; (Multilingual project? The app/[locale] routing, middleware and

&#x20; LocaleSwitcher from the i18n addendum below still apply. The

&#x20; content/<locale>.ts translation pass does not — this app's data lives

&#x20; in Supabase, not a static content file; translating stored data is out

&#x20; of scope for this convention. Translate only static UI chrome/labels

&#x20; through the same content/<locale>.ts mechanism if the brief needs it.)



\## Data and state

\- All persistent data lives in Supabase (PostgreSQL). Generate a

&#x20; supabase-schema.sql file at the project root with the full schema:

&#x20; tables, indexes, and row level security policies scoped to the

&#x20; authenticated user.

\- Supabase Auth for login (email + password). Every table's RLS policy

&#x20; restricts rows to the owning user.

\- Client state: React state/hooks only. No external state libraries.

\- The app must handle three states in every data view: loading, error,

&#x20; and empty — never render undefined data.

\- Show sync status honestly: saved locally vs confirmed written to

&#x20; Supabase.



\## Forms and mutations (save with verification)

\- No silent saves. Every mutation follows: edit -> explicit Save action

&#x20; -> confirmation step showing exactly what will change -> write ->

&#x20; visible confirmation of success (or a clear error with retry).

\- Unsaved changes must be visually marked, and navigating away from

&#x20; unsaved changes must warn the user.

\- Destructive actions (delete) always require an extra confirmation.



\## PWA

\- Include app/manifest.ts (name, icons, theme color from design tokens,

&#x20; display: standalone) so the app is installable on desktop and mobile.

\- Include viewport metadata suited for installed app usage.



\## Device roles (this matters for view design)

\- Same features everywhere, but: phone-sized layouts optimize for

&#x20; READING (dashboards, calendars, totals — one tap to the answer);

&#x20; heavier EDITING flows (bulk entry, imports, settings) may assume more

&#x20; space and appear behind one extra navigation step on small screens.

\- Never hide functionality on mobile — only reorder priority.



\## Character

\- Most views are interactive: "use client" is expected for calendar,

&#x20; forms and dashboards. Keep server components for static shells.

\- Correctness over cleverness: domain calculations belong in protected

&#x20; modules or lib/, never inline in components.

\- No SEO requirements — this is an authenticated tool, not a public site.

