# Lumen

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![CI](https://github.com/egrigorio/lumen/actions/workflows/ci.yml/badge.svg)](https://github.com/egrigorio/lumen/actions/workflows/ci.yml)
[![Latest Release](https://img.shields.io/github/v/release/egrigorio/lumen?label=Download)](https://github.com/egrigorio/lumen/releases/latest)

**Your local-first study workspace for macOS and Windows.** Keep course materials, linked Markdown/LaTeX notes, spaced-repetition flashcards, quizzes, progress tracking, and an AI MCP server together in one fast desktop app.

## Screenshots

### Courses, Linked Notes & LaTeX
![Lumen main workspace showing courses, Markdown note with wikilinks and KaTeX math, and study inspector](screenshots/main.png)

### Spaced-Repetition Flashcard Review
![Lumen flashcard review screen with KaTeX rendering and 4-level spaced-repetition rating](screenshots/flashcards.png)

### Progress, XP & Study Analytics
![Lumen progress dashboard showing streak, XP level, retention rate, weak topics, course mastery, and 14-day study time chart](screenshots/progress.png)

## Download

Grab the latest pre-built installer from **[GitHub Releases](https://github.com/egrigorio/lumen/releases/latest)**:

| Platform | File | How to install |
| --- | --- | --- |
| **macOS** (Apple Silicon) | `Lumen-macOS.dmg` | Open the disk image and drag `Lumen.app` into `Applications` |
| **Windows** | `Lumen.Setup.*.exe` | Run the installer and follow the wizard |

> **Unsigned open-source builds:** On first launch, macOS Gatekeeper or Windows SmartScreen may show a warning because the binaries are not notarized/code-signed with a paid certificate yet. On macOS, allow it in **System Settings → Privacy & Security → Open Anyway** (or run `xattr -cr /Applications/Lumen.app`); on Windows, click **More info → Run anyway**.

## Features

- **Files & Notes**: Browse course folders (each top-level folder is a course), view PDFs, Word documents (`.docx`), presentations (`.pptx`), Typst, Jupyter notebooks, images, videos, audio, and source code; write Markdown notes with `[[wikilinks]]`, LaTeX (`KaTeX`), and backlinks.
- **Spaced-Repetition Flashcards**: Write cards directly inside notes (`Question :: Answer`, `Q:/A:`, or `==cloze==`), or generate and sync `*.flashcards.json` decks with AI agents.
- **Quizzes**: Multiple-choice quizzes generated from your study materials or existing flashcards.
- **AI Agents & Built-in MCP Server**: Includes a zero-dependency stdio MCP server (`mcp/server.js`) so AI agents (Claude Code, Claude Desktop, Cursor, OpenCode, Antigravity CLI, etc.) can read your study vault and create flashcards or quizzes as JSON files that Lumen imports automatically.
- **ZIP Viewer**: Inspect `.zip` archives directly without extracting them.
- **Progress Tracking**: XP, levels, daily streaks, automatic study-time tracking, Pomodoro timer, per-course mastery, and weak-spot detection.

## Building from Source

### Requirements

- **macOS** or **Windows**
- **Node.js 20+** and `npm`

### Run Locally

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

### Build Packages

```bash
npm run dist      # macOS (generates dist/*/Lumen.app)
npm run dist:win  # Windows (generates NSIS installer in dist/)
```

## Keyboard Shortcuts

| macOS | Windows | Action |
| --- | --- | --- |
| `⌘P` / `⌘K` | `Ctrl+P` / `Ctrl+K` | Quick-open file |
| `⌘⇧F` | `Ctrl+Shift+F` | Full-text search across notes |
| `⌘N` / `⌘⇧N` | `Ctrl+N` / `Ctrl+Shift+N` | New note / new flashcard |
| `⌘R` | `Ctrl+R` | Review due flashcards |
| `⌘E` | `Ctrl+E` | Toggle note read/edit mode |
| `⌘1`–`⌘4` | `Ctrl+1`–`Ctrl+4` | Home, Flashcards, Quizzes, Progress |
| `⌘\` / `⌥⌘I` | `Ctrl+\` / `Ctrl+Alt+I` | Toggle sidebar / inspector |
| `Space`, `1`–`4` | `Space`, `1`–`4` | Reveal answer and rate card during review |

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
