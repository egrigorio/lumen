# Lumen

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![CI](https://github.com/egrigorio/lumen/actions/workflows/ci.yml/badge.svg)](https://github.com/egrigorio/lumen/actions/workflows/ci.yml)

All-in-one study desktop app for macOS: organize your course materials, write linked notes, review spaced-repetition flashcards, take quizzes, and track your study progress in one place.

## Features

- **Files & Notes**: Browse course folders (each top-level folder is a course), view PDFs, Word documents (`.docx`), presentations (`.pptx`), Typst, Jupyter notebooks, images, videos, audio, and source code; write Markdown notes with `[[wikilinks]]`, LaTeX (`KaTeX`), and backlinks.
- **Spaced-Repetition Flashcards**: Write cards directly inside notes (`Question :: Answer`, `Q:/A:`, or `==cloze==`), or generate and sync `*.flashcards.json` decks with AI agents.
- **Quizzes**: Multiple-choice quizzes generated from your study materials or existing flashcards.
- **AI Agents & Built-in MCP Server**: Includes a zero-dependency stdio MCP server (`mcp/server.js`) so AI agents (Claude Code, Claude Desktop, Cursor, Antigravity CLI, etc.) can read your study vault and create flashcards or quizzes as JSON files that Lumen imports automatically.
- **ZIP Viewer**: Inspect `.zip` archives directly without extracting them.
- **Progress Tracking**: XP, levels, daily streaks, automatic study-time tracking, Pomodoro timer, per-course mastery, and weak-spot detection.

## Requirements

- **macOS** (primary target platform)
- **Node.js 20+** and `npm`

## Getting Started

```bash
git clone https://github.com/egrigorio/lumen.git
cd lumen
npm install
npm start
```

On first launch, select your study folder (each top-level subfolder becomes a course).

### Run Tests

```bash
npm test
```

### Build `Lumen.app`

```bash
npm run dist
```

This generates an unsigned `Lumen.app` bundle inside `dist/`.

## Keyboard Shortcuts

| Shortcut | Action |
| --- | --- |
| `⌘P` / `⌘K` | Quick-open file |
| `⌘⇧F` | Full-text search across notes |
| `⌘N` / `⌘⇧N` | New note / new flashcard |
| `⌘R` | Review due flashcards |
| `⌘E` | Toggle note read/edit mode |
| `⌘1`–`⌘4` | Home, Flashcards, Quizzes, Progress |
| `⌘\` / `⌥⌘I` | Toggle sidebar / inspector |
| `Space`, `1`–`4` | Reveal answer and rate card during review |

## Architecture & Conventions

Lumen is built with **Electron** and intentionally uses **no bundler and no frontend framework** — the renderer loads native ES modules directly from disk.

For detailed architecture notes and internal conventions, see [AGENTS.md](AGENTS.md) (written in Portuguese).

## Contributing

Contributions of all kinds are welcome — bug reports, feature suggestions, documentation, translations, UI/UX improvements, and code!

Please read the [Contributing Guide](CONTRIBUTING.md) and our [Code of Conduct](CODE_OF_CONDUCT.md) before getting started.

## Security

To report a security vulnerability privately, please follow the instructions in [SECURITY.md](SECURITY.md).

## License

Lumen is licensed under the [MIT License](LICENSE).
