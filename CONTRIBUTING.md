# Contributing to Lumen

Thank you for considering contributing to **Lumen**! Every contribution — whether it's reporting a bug, suggesting a feature, improving documentation, or submitting code — is appreciated.

## Code of Conduct

By participating in this project, you agree to abide by our [Code of Conduct](CODE_OF_CONDUCT.md).

## Ways to Contribute

- **Report a bug**: Open a [Bug Report](https://github.com/egrigorio/lumen/issues/new?template=bug_report.yml) with clear reproduction steps and your environment details.
- **Suggest a feature**: Open a [Feature Request](https://github.com/egrigorio/lumen/issues/new?template=feature_request.yml) explaining the use case and motivation.
- **Improve documentation**: Fix typos, clarify setup steps, or expand guides.
- **Submit code or tests**: Pick an open issue (look for `good first issue` or `help wanted` labels) or discuss your idea in an issue before starting large changes.

## Local Development Setup

### Prerequisites

- **macOS** (primary supported OS)
- **Node.js 20+** and `npm`

### Install & Run

1. Fork this repository on GitHub and clone your fork:

   ```bash
   git clone https://github.com/<your-username>/lumen.git
   cd lumen
   ```

2. Install dependencies:

   ```bash
   npm install
   ```

3. Start the Electron app:

   ```bash
   npm start
   ```

4. Run the automated test suite:

   ```bash
   npm test
   ```

5. Build the macOS app bundle (optional):

   ```bash
   npm run dist
   ```

## Project Structure

Lumen uses **Electron** with **no bundler and no frontend framework**:

| Path | Responsibility |
| --- | --- |
| `main/` | Electron main process (CommonJS): window lifecycle, IPC handlers, vault filesystem, persistence, AI/agent integration, `.docx`/`.pptx`/`.zip` helpers |
| `renderer/` | UI (native ES modules + plain CSS): views, file viewers/editors, state management, router, sidebar, inspector |
| `mcp/` | Built-in stdio MCP server (`server.js`, `live.js`) and JSON study-set validation (`format.js`) |
| `scripts/` | Build metadata generator (`build-info.js`) and Electron smoke-test runner (`smoke.js`) |
| `test/` | Automated unit tests using Node's built-in test runner (`node --test test/*.test.mjs`) |

For a deeper architectural walkthrough, see [AGENTS.md](AGENTS.md).

## Coding Guidelines

- **Keep it simple and dependency-light**: Prefer standard Web/Node APIs over adding new packages unless clearly justified.
- **Module systems**: `main/` and `mcp/` use CommonJS (`require`); `renderer/` uses native ES modules (`import`/`export`); `test/` uses `.mjs`.
- **Keep study-set validation in sync**: If you change the JSON schema for flashcards or quizzes, update both `mcp/format.js` (CommonJS) and `renderer/js/studyfiles.js` (ESM).
- **UI language**: The in-app UI copy is currently in Brazilian Portuguese (`pt-BR`). Keep new UI strings consistent unless working on an internationalization (i18n) effort.
- **Write tests**: Add or update unit tests in `test/*.test.mjs` for pure logic changes, and make sure `npm test` passes locally.

## Submitting a Pull Request

1. Create a dedicated branch from `main`:

   ```bash
   git checkout -b feat/short-description
   ```

2. Keep commits focused and descriptive.
3. Run `npm test` and verify your changes manually in `npm start` when touching UI or Electron behavior.
4. Push your branch to your fork and open a Pull Request against `main`.
5. Fill out the Pull Request template and make sure all automated CI checks pass.

## Questions?

If you're unsure about an approach or want feedback before writing code, open an issue and we'll be happy to discuss it.
