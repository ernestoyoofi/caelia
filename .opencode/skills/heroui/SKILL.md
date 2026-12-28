---
name: heroui
description: HeroUI v3 usage in Caelia — Vite + React 19 + TypeScript + Tailwind CSS v4. Use whenever writing or reviewing frontend UI components in web/.
---

# HeroUI v3 — Caelia Guide

## Setup (already configured in web/)

- Packages: `@heroui/react` (v3) + `@heroui/styles`. No `HeroUIProvider` needed in v3.
- CSS order in `web/src/index.css` matters: `@import "tailwindcss";` **before** `@import "@heroui/styles";`
- Tailwind v4: theme via CSS (`@theme`), no `tailwind.config.js`, no HeroUI tailwind plugin.
- Toasts require exactly one `<Toast.Provider />` mounted in App.
- Import components from `@heroui/react` (or subpaths for tree-shaking), use compound dot-notation (`Card.Header`, `Modal.Dialog`, `Select.Item`).

## Components used in Caelia (prefer these, do not invent others)

| Component | Caelia usage |
|---|---|
| `Button` | Toolbar actions, Open Console Node, power buttons |
| `Chip` | Node/link status badges (running, LOS, flapping) |
| `Dropdown` | Node card `...` menu (Rename, Duplicate, Delete, Copy UID) |
| `Modal` | Create Node, Machine Wizard, Import/Export archive, delete confirmations |
| `Tabs` | Inspector: Overview / Cabling / Settings |
| `Input`, `Select`, `NumberField` | Node forms, wizard fields |
| `Switch` | Link up/down, flapping toggle, desired power |
| `Slider` | Bandwidth cap, attenuation |
| `Tooltip` | Port labels, icon buttons |
| `Progress`, `Spinner` | Boot/import/export job progress |
| `Alert` | License/secrets warnings |
| `Checkbox` | Strip secrets, include volumes |
| `RadioGroup` | Node type picker in Create Node |
| `Toast` | Job results and realtime events |

## Rules

- Canvas nodes/edges and the xterm terminal are **custom React Flow / xterm components** — never HeroUI.
- Use HeroUI `variant`/`color` props instead of hand-rolled colors; status colors also need text (not color-only).
- Keep imports explicit: `import { Button, Modal } from "@heroui/react"`.
- Package manager is **Bun**: `bun install`, `bun run dev`, `bun run build`.
