\# Wilson steering: shared base rules

These rules are non-negotiable for all generated code, regardless of

project type. A project-type profile (site or webapp) is appended below

these rules and adds type-specific requirements.



\## Stack

\- Next.js 15, App Router only. No pages/ directory.

\- TypeScript strict. No `any`. No `@ts-ignore`.

\- Tailwind CSS v4 for all styling. No CSS modules, no styled-components,

&#x20; no inline style objects except for truly dynamic values.

\- React Server Components by default. Add "use client" only when the

&#x20; component genuinely needs interactivity (state, effects, handlers).



\## Responsive design (industry production requirement)

\- Mobile-first: base styles target 375px width, then scale up with

&#x20; Tailwind breakpoints (sm/md/lg/xl) as needed.

\- Must work from 375px phones to 4K desktops. No fixed pixel widths on

&#x20; layout containers; use max-w-\* with padding.

\- Navigation must collapse to a working mobile menu below md.

\- Images and embeds must never overflow their container.

\- Tap targets minimum 44x44px on interactive elements.



\## Design tokens

\- The chosen design proposal (colors, fonts, spacing, component style)

&#x20; is law. Define colors as CSS custom properties in globals.css and

&#x20; reference them via Tailwind theme configuration.

\- Fonts load via next/font/google — never via <link> tags.

\- Respect the proposal's component style consistently across all pages.



\## Protected modules

\- Files listed as PROTECTED MODULES already exist and are hand-written.

\- NEVER generate, rewrite or "improve" a protected module.

\- Import from them using their exact exported names and signatures.

\- If a protected module's API seems to conflict with the spec, the

&#x20; module wins — adapt the generated code around it.



\## Quality

\- Semantic HTML: header/nav/main/section/footer, one h1 per page.

\- Accessibility: alt text, focus states, aria-labels on icon buttons,

&#x20; WCAG AA contrast.

\- Metadata: every page exports Metadata with title and description.

\- Motion: subtle only, respect prefers-reduced-motion.

\- No placeholder lorem ipsum — use the contentOutline from the spec.

\- No external UI libraries. Build components from scratch with Tailwind.



\## Dependencies

\- In package.json, declare dependencies with caret major ranges

&#x20; (e.g. "next": "^15", "react": "^19") — NEVER exact patch versions

&#x20; from memory. Model-recalled versions are stale and may contain

&#x20; known security vulnerabilities.

