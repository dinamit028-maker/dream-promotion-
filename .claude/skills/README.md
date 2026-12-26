# Skills

Design skills by Emil Kowalski — copied as plain Markdown (no scripts, no hooks) from the official repo
https://github.com/emilkowalski/skills at commit 82d613b20ae1ef6e8c1951232d8f8edabf784f95 (2026-12-17), MIT
(`EMIL-KOWALSKI-LICENSE`). Chosen on 26.12.2026 by the system owner: emil-design-eng, review-animations,
improve-animations, remove-animations, animation-performance, mobile-native, break-ui. To update: copy again from a
newer commit after reading the diff — never install with `npx skills` or the plugin marketplace (unpinned).

**Our rules win over the skills** (CLAUDE.md): Hebrew, RTL — mirror every left/right motion (translateX, clip-path
inset, drawer side) or use logical properties; storefront without `style=` (CSP) — motion through classes / CSS
variables in stylesheets, never Motion `style` props; colors and timing through the theme tokens; rem on the
storefront; every motion respects `prefers-reduced-motion`; no unnecessary redesign — the visual regression tests
compare resting pixels.
