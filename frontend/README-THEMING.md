<!-- SPDX-FileCopyrightText: 2026 TOSSI Foundation -->
<!-- SPDX-License-Identifier: Apache-2.0 -->

# TOSSI NMS — theme package

This is the TOSSI NMS web interface (Next.js + React) with a small **mock backend**, so you can run it on your own
computer and work on its look without any 5G network behind it. Every page loads with **sample data** (made-up
servers, agents, incidents, SIMs and settings). Nothing here connects to a real network, and actions such as "Deploy"
or "Approve" only pretend to work.

## Run it

You need **Node.js 20 or newer** (`node -v`).

```bash
npm ci            # once: installs the packages (about 1.5 GB in node_modules)
npm run dev:mock  # starts the mock backend and the UI with hot reload
```

Open **http://127.0.0.1:3005** and sign in with **any username and password**. You'll get an admin session, so all
pages are visible. Save a style file and the page updates by itself.

`Ctrl+C` stops both. (`npm run mock` starts only the mock backend, on port 4010.)

## Where the theme lives

| What | File |
|---|---|
| **Colours, fonts, radii, shadows, spacing: the design tokens.** Light and dark are two separate sets in this file. Start here. | `styles/_tokens.scss` |
| Component styles (cards, tables, buttons, sidebar, top bar, badges, charts…) | `styles/tossi.scss` |
| Global page styles | `app/globals.scss` |
| Tailwind setup | `tailwind.config.js` |
| Logo, favicon, animated logo | `public/tossi-logo.png`, `public/favicon.png`, `public/tossi-logo-anim.webp` |
| Logo component, sidebar, top bar (incl. the light/dark switch) | `components/tossi/Logo.tsx`, `Sidebar.tsx`, `TopBar.tsx` |
| Page frame and shared UI pieces | `components/tossi/AppShell.tsx`, `components/tossi/ui.tsx`, `components/tossi/agentsUi.tsx` |

The light/dark switch is in the top bar. The choice is kept in the browser (`localStorage` key `tossi-theme`), and the
page carries it as `data-theme="light"` / `"dark"` on `<html>`. Style both: they are independent token sets.

## Please don't change

- `utils/` (how the UI reads the network's data) and the `mock/` folder: they're only here so the UI runs.
- Page logic in `app/(nms)/**/page.tsx`, beyond class names and markup that's purely visual.

If a visual change needs markup changes, that's fine. Please keep the data and behaviour the same.

## Pages to check

Overview · Agents · Incidents · Changes · Journal · KPIs · Learned fixes · Servers · Deploy · Inventory ·
Subscribers · Templates (slices / device groups) · Users · Models · Intent, each in **light and dark**.

## Hand it back

Run `npm run build` once to be sure it still compiles, then send the changed files (or a `git diff`). Leave
`next.config.js` and `package.json` as they are: they carry the mock setup.
