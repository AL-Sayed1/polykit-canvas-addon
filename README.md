# polykit-canvas-addon

Official Canvas LMS addon for **PolyKit 4.2+**. Connects any Canvas LMS instance through PolyKit's standard LMS-agnostic addon hooks with a **Canvas-native layout** while keeping full feature parity with Moodle.

## Features

- **Canvas-native workspace:** Global color-coded Course Cards Dashboard, Coming Up / To Do / Missing rail, left Course Navigation Rail (respecting `/courses/:id/tabs` order and visibility), expandable Modules with prerequisites & lock reasons, Syllabus, Pages, Assignment Groups with weights, Discussions, Announcements, People, Folder/File Browser, Inbox, and a local non-destructive **What-If Score** simulator.
- **Guarded submissions:** Submit file uploads (Canvas 3-step upload), online text, or URLs only after explicit confirmation (`confirm: true`). AI/MCP tools are strictly read-only. An assignment shows what you handed in, attempts used, your score and your teacher's comments.
- **Grades and What-If scores:** Canvas's own total, plus a table where you can try other scores. Nothing is sent to Canvas.
- **Offline files & search:** Integrated with PolyKit's `fileSources`, `DownloadManager`, and `OfflineVault` (with safe cross-origin S3 redirect header stripping) so course files work offline and are full-text searchable via Spotlight (`files:`).
- **Reading in PolyKit:** PDF, Word and PowerPoint files from Files, Modules and pages open in PolyKit's document reader, to highlight and cite in notes.
- **Quiz pulling (Classic + New Quizzes):**
  - **Tier 1 (Token-only REST):** Pulls courses, quizzes, and attempts; automatically recovers full answer keys for teacher/admin tokens, `calculated_question` formulas, and graded student `submission_history.submission_data`.
  - **Tier 2 (Optional `persist:canvas-web`):** Sandboxed browser sign-in (works with campus SSO/SAML) to enrich remaining instructor-released answer keys from Canvas's review page.
  - **All 13 Classic question types** + **New Quizzes** (`ordering`, `hot-spot` mapped to core `ddmarker`, `canvas:categorization`, and collapsible `stimulus` reading passages).
- **Token setup help:** Inline instructions and a **How to get a token** button open an illustrated step-by-step guide inside PolyKit Docs (`canvas-token-guide`).
- **Read-only MCP tools:** `polykit_canvas_courses`, `polykit_canvas_assignments`, `polykit_canvas_materials`, and `polykit_canvas_assessments`.

## Development & Tests

```bash
npm test
node ../polykit/scripts/pack-addon.js . ./dist/canvas.pkaddon
```

## License

GPL-3.0-only
