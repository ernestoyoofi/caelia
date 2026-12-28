---
name: gravity-icons
description: Icon usage in Caelia frontend — @gravity-ui/icons as primary set, react-icons only for brand/distro icons missing from Gravity. Use for any icon in web/.
---

# Icons — Caelia Guide

- Primary set: `@gravity-ui/icons`. Import **per icon** for tree-shaking:
  `import Cloud from '@gravity-ui/icons/Cloud'` (named barrel imports also work).
- Gravity icon components accept SVG props (`width`, `height`, `className`, `style`); default size 16, glyph follows `currentColor`.
- No `<Icon name="..."/>` API in this package — render the component directly.
- Use `react-icons` (`react-icons/fa6`, `react-icons/si`) **only** for brand/distro marks Gravity lacks (e.g. Linux distributions). Never duplicate a UI glyph (play, gear, trash, plus) in both sets.
- Wrap icons in a sized span when layout needs >16px: `<span className="inline-flex size-4 [&>svg]:size-full"><X/></span>` or pass `width`/`height` props.
- Every icon-only button needs an accessible label (`aria-label` or Tooltip).
