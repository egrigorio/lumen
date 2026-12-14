// "Conecte o seu agente": onboarding do servidor MCP do Lumen e dos conjuntos de estudo em JSON.
import { h, clear, ico, toast, segmented, baseName } from '../dom.js';
import { state, on, subject, subjectOf, getSubjectIds, spaceCards, spaceQuizzes } from '../state.js';
import { openFile } from '../router.js';
import { onboardingPrompt, copyText } from '../agent-prompts.js';
import { studyFiles, studyKind } from '../studyfiles.js';

const api = window.lumen;
const shq = (s) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);

function codeBlock(text, label) {
  return h('div', { class: 'code-block' },
    h('pre', null, h('code', null, text)),
    h('button', { class: 'btn small', onClick: async () => {
      toast((await copyText(text)) ? `${label} copied` : 'Could not copy', { kind: 'success', timeout: 1800 });
    } }, ico('copy', 12), 'Copy'));
}

function step(n, title, ...content) {
  return h('section', { class: 'card step' }, h('div', { class: 'step-num' }, n), h('div', { class: 'step-body' }, h('h2', { class: 'card-title' }, title), content));
}

export function renderAgent(container) {
  const page = h('div', { class: 'page narrow' });
  container.append(page);
  let client = localStorage.getItem('lumen.agentClient') || 'claude-code';
  let info = null;
  let detectedClients = [];
  let installing = false;

  const configFor = () => {
    const json = JSON.stringify({ mcpServers: { lumen: { command: info.command, args: info.args, env: info.env } } }, null, 2);
    if (client === 'claude-code') {
      const envFlags = Object.entries(info.env).map(([k, v]) => `-e ${shq(`${k}=${v}`)}`).join(' ');
      return {
        intro: 'Run this command once in Terminal. Then open Claude Code and verify with /mcp.',
        code: `claude mcp add lumen --scope user ${envFlags} -- ${shq(info.command)} ${info.args.map(shq).join(' ')}`,
        label: 'Command',
      };
    }
    if (client === 'claude-desktop') {
      return {
        intro: 'In Claude Desktop: Settings → Developer → Edit Config. Merge this block into claude_desktop_config.json and restart Claude.',
        code: json,
        label: 'Configuration',
      };
    }
    if (client === 'cursor') {
      return { intro: 'In Cursor: Settings → MCP → Add new global MCP server (~/.cursor/mcp.json). Merge this block and reload.', code: json, label: 'Configuration' };
    }
    if (client === 'opencode') {
      const ocJson = JSON.stringify({ mcp: { lumen: { type: 'local', command: [info.command, ...info.args], enabled: true, environment: info.env } } }, null, 2);
      return { intro: 'In OpenCode: add this block to ~/.config/opencode/opencode.json.', code: ocJson, label: 'Configuration' };
    }
    return {
      intro: 'Any stdio MCP-compatible agent works. Use this command, arguments, and environment variables in its configuration.',
      code: json,
      label: 'Configuration',
    };
  };

  const paint = () => {
    clear(page);
    const subjects = getSubjectIds().map((id) => ({ id, name: subject(id).name }));
    const sets = studyFiles();
    page.append(h('header', { class: 'page-header' }, h('div', null,
      h('h1', null, 'Connect your agent'),
      h('p', { class: 'muted' }, 'Let your AI agent read your materials and create flashcards and quizzes for you. Takes two minutes.'))));

    if (!info) { page.append(h('div', { class: 'gen-wait' }, h('div', { class: 'spinner' }))); return; }

    const cfg = configFor();
    const detected = detectedClients.find((c) => c.id === client);
    const installMcp = async (customPath = null) => {
      installing = true;
      paint();
      try {
        const res = await api.agent.installMcp({ clientId: client, customPath });
        detectedClients = await api.agent.detectClients().catch(() => detectedClients);
        toast(`MCP installed at ${res.configPath}. Restart the agent if it is already open.`, { kind: 'success' });
      } catch (err) {
        toast(err.message || 'Could not install MCP.', { kind: 'error' });
      } finally {
        installing = false;
        paint();
      }
    };

    page.append(step('1', 'Link Lumen to your agent',
      h('p', { class: 'muted' }, 'Lumen includes an MCP server: a bridge that gives your agent tools to view your courses, read materials, inspect your weak spots, and save study sets.'),
      segmented([
        { value: 'claude-code', label: 'Claude Code' },
        { value: 'claude-desktop', label: 'Claude Desktop' },
        { value: 'cursor', label: 'Cursor' },
        { value: 'windsurf', label: 'Windsurf' },
        { value: 'antigravity', label: 'Antigravity' },
        { value: 'vscode', label: 'VS Code' },
        { value: 'opencode', label: 'OpenCode' },
        { value: 'other', label: 'Other' },
      ], client, (v) => { client = v; localStorage.setItem('lumen.agentClient', v); paint(); }),
      client !== 'other' && h('div', { class: 'row', style: { marginTop: '8px', marginBottom: '4px' } },
        h('button', {
          type: 'button',
          class: 'btn primary',
          disabled: installing || !info.serverExists,
          onClick: () => installMcp(),
        }, ico(detected?.installed ? 'check' : 'bolt', 14), installing ? 'Installing…' : (detected?.installed ? 'Update installed MCP' : 'Install automatically')),
        h('button', {
          type: 'button',
          class: 'btn',
          disabled: installing || !info.serverExists,
          onClick: async () => { const f = await api.agent.chooseMcpFile(); if (f) await installMcp(f); },
        }, 'Choose file…'),
        detected?.installed && h('span', { class: 'pill ok' }, 'Installed')),
      h('p', { class: 'muted small' }, cfg.intro),
      codeBlock(cfg.code, cfg.label),
      !info.serverExists && h('div', { class: 'notice error' }, ico('alert', 16), h('p', null, 'The MCP server file was not found in this installation.'))));

    const prompt = onboardingPrompt({ vaultPath: info.vaultPath, subjects });
    page.append(step('2', 'Introduce Lumen to your agent',
      h('p', { class: 'muted' }, 'Paste this message in your first chat. It explains your study folder, the tools, and the study set format — and works even in agents without MCP, as long as they can create files.'),
      h('textarea', { class: 'textarea prompt-box', rows: 8, readOnly: true, value: prompt, 'aria-label': 'Onboarding message' }),
      h('div', { class: 'row' }, h('button', { class: 'btn primary', onClick: async () => {
        toast((await copyText(prompt)) ? 'Message copied. Paste it into your agent.' : 'Could not copy', { kind: 'success' });
      } }, ico('copy', 13), 'Copy message'))));

    page.append(step('3', 'Ask for what you want to study',
      h('p', { class: 'muted' }, 'Examples of what to ask your agent:'),
      h('ul', { class: 'examples' },
        h('li', null, '"Create 20 flashcards from the lexical analysis chapter in Compilers."'),
        h('li', null, '"Build a 10-question quiz based on past Software Engineering exams."'),
        h('li', null, '"Check my weak spots in Lumen and create cards to reinforce them."')),
      h('p', { class: 'muted small' }, 'With a file open in Lumen, "Generate flashcards" and "Generate quiz" in the inspector prepare a ready-to-paste prompt.')));

    page.append(step('4', 'Study sets appear automatically',
      h('p', { class: 'muted' }, 'The agent saves ', h('code', null, '.flashcards.json'), ' and ', h('code', null, '.quiz.json'), ' files in the ', h('code', null, 'lumen'), ' folder of each course. Lumen imports them immediately, schedules reviews, and keeps everything synced: editing or deleting the file updates the app.'),
      sets.length
        ? h('div', { class: 'list flat' }, sets.slice(0, 12).map((p) => {
          const kind = studyKind(p);
          const sid = subjectOf(p);
          const n = kind === 'quiz'
            ? (spaceQuizzes().find((q) => q.file === p)?.questions.length || 0)
            : spaceCards().filter((c) => c.file === p).length;
          return h('button', { class: 'list-row', onClick: () => openFile(p) },
            ico(kind === 'quiz' ? 'quiz' : 'cards', 15),
            h('div', { class: 'weak-main' }, h('strong', null, baseName(p).replace(/\.(flashcards|quiz)\.json$/i, '')), h('span', { class: 'muted small' }, sid ? subject(sid).name : p)),
            h('span', { class: 'pill' }, `${n} ${kind === 'quiz' ? (n === 1 ? 'question' : 'questions') : (n === 1 ? 'card' : 'cards')}`));
        }))
        : h('div', { class: 'notice' }, ico('info', 16), h('p', null, 'No study sets yet. As soon as your agent creates the first one, it will appear here.'))));
  };

  paint();
  Promise.all([
    api.agent.info(),
    api.agent.detectClients().catch(() => []),
  ]).then(([res, list]) => {
    info = res;
    detectedClients = Array.isArray(list) ? list : [];
    paint();
  }).catch((err) => { clear(page).append(h('div', { class: 'notice error' }, err.message)); });
  let timer = null;
  const repaint = () => { clearTimeout(timer); timer = setTimeout(() => { if (info && document.activeElement?.tagName !== 'TEXTAREA') paint(); }, 300); };
  const offs = [on('index', repaint), on('change', (what) => { if (what === 'cards' || what === 'quizzes') repaint(); })];
  return () => { offs.forEach((f) => f()); clearTimeout(timer); };
}
