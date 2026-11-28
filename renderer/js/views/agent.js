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
      toast((await copyText(text)) ? `${label} copiado` : 'Não foi possível copiar', { kind: 'success', timeout: 1800 });
    } }, ico('copy', 12), 'Copiar'));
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
        intro: 'Rode este comando uma vez no Terminal. Depois, abra o Claude Code e confira com /mcp.',
        code: `claude mcp add lumen --scope user ${envFlags} -- ${shq(info.command)} ${info.args.map(shq).join(' ')}`,
        label: 'Comando',
      };
    }
    if (client === 'claude-desktop') {
      return {
        intro: 'No Claude Desktop: Ajustes → Desenvolvedor → Editar configuração. Junte este bloco ao arquivo claude_desktop_config.json e reinicie o Claude.',
        code: json,
        label: 'Configuração',
      };
    }
    if (client === 'cursor') {
      return { intro: 'No Cursor: Settings → MCP → Add new global MCP server (arquivo ~/.cursor/mcp.json). Junte este bloco e recarregue.', code: json, label: 'Configuração' };
    }
    if (client === 'opencode') {
      const ocJson = JSON.stringify({ mcp: { lumen: { type: 'local', command: [info.command, ...info.args], enabled: true, environment: info.env } } }, null, 2);
      return { intro: 'No OpenCode: adicione este bloco em ~/.config/opencode/opencode.json.', code: ocJson, label: 'Configuração' };
    }
    return {
      intro: 'Qualquer agente compatível com MCP por stdio serve. Use este comando, argumentos e variáveis de ambiente na configuração dele.',
      code: json,
      label: 'Configuração',
    };
  };

  const paint = () => {
    clear(page);
    const subjects = getSubjectIds().map((id) => ({ id, name: subject(id).name }));
    const sets = studyFiles();
    page.append(h('header', { class: 'page-header' }, h('div', null,
      h('h1', null, 'Conecte o seu agente'),
      h('p', { class: 'muted' }, 'Deixe o seu agente de IA ler os materiais e criar flashcards e quizzes para você. Leva dois minutos.'))));

    if (!info) { page.append(h('div', { class: 'gen-wait' }, h('div', { class: 'spinner' }))); return; }

    const cfg = configFor();
    const detected = detectedClients.find((c) => c.id === client);
    const installMcp = async (customPath = null) => {
      installing = true;
      paint();
      try {
        const res = await api.agent.installMcp({ clientId: client, customPath });
        detectedClients = await api.agent.detectClients().catch(() => detectedClients);
        toast(`MCP instalado em ${res.configPath}. Reinicie o agente se já estiver aberto.`, { kind: 'success' });
      } catch (err) {
        toast(err.message || 'Não foi possível instalar o MCP.', { kind: 'error' });
      } finally {
        installing = false;
        paint();
      }
    };

    page.append(step('1', 'Ligue o Lumen ao agente',
      h('p', { class: 'muted' }, 'O Lumen traz um servidor MCP: uma ponte que dá ao agente ferramentas para ver suas cadeiras, ler os materiais, conhecer seus pontos fracos e salvar conjuntos de estudo.'),
      segmented([
        { value: 'claude-code', label: 'Claude Code' },
        { value: 'claude-desktop', label: 'Claude Desktop' },
        { value: 'cursor', label: 'Cursor' },
        { value: 'windsurf', label: 'Windsurf' },
        { value: 'antigravity', label: 'Antigravity' },
        { value: 'vscode', label: 'VS Code' },
        { value: 'opencode', label: 'OpenCode' },
        { value: 'other', label: 'Outro' },
      ], client, (v) => { client = v; localStorage.setItem('lumen.agentClient', v); paint(); }),
      client !== 'other' && h('div', { class: 'row', style: { marginTop: '8px', marginBottom: '4px' } },
        h('button', {
          type: 'button',
          class: 'btn primary',
          disabled: installing || !info.serverExists,
          onClick: () => installMcp(),
        }, ico(detected?.installed ? 'check' : 'bolt', 14), installing ? 'Instalando…' : (detected?.installed ? 'Atualizar MCP instalado' : 'Instalar automaticamente')),
        h('button', {
          type: 'button',
          class: 'btn',
          disabled: installing || !info.serverExists,
          onClick: async () => { const f = await api.agent.chooseMcpFile(); if (f) await installMcp(f); },
        }, 'Escolher arquivo…'),
        detected?.installed && h('span', { class: 'pill ok' }, 'Instalado')),
      h('p', { class: 'muted small' }, cfg.intro),
      codeBlock(cfg.code, cfg.label),
      !info.serverExists && h('div', { class: 'notice error' }, ico('alert', 16), h('p', null, 'O arquivo do servidor MCP não foi encontrado nesta instalação.'))));

    const prompt = onboardingPrompt({ vaultPath: info.vaultPath, subjects });
    page.append(step('2', 'Apresente o Lumen ao agente',
      h('p', { class: 'muted' }, 'Cole esta mensagem na primeira conversa. Ela explica a sua pasta de estudo, as ferramentas e o formato dos conjuntos — e funciona mesmo em agentes sem MCP, desde que possam criar arquivos.'),
      h('textarea', { class: 'textarea prompt-box', rows: 8, readOnly: true, value: prompt, 'aria-label': 'Mensagem de onboarding' }),
      h('div', { class: 'row' }, h('button', { class: 'btn primary', onClick: async () => {
        toast((await copyText(prompt)) ? 'Mensagem copiada. Cole no seu agente.' : 'Não foi possível copiar', { kind: 'success' });
      } }, ico('copy', 13), 'Copiar mensagem'))));

    page.append(step('3', 'Peça o que quiser estudar',
      h('p', { class: 'muted' }, 'Exemplos do que dizer ao agente:'),
      h('ul', { class: 'examples' },
        h('li', null, '"Crie 20 flashcards do capítulo de análise léxica de Compiladores."'),
        h('li', null, '"Monte um quiz de 10 perguntas com base nos exames antigos de Software Engineering."'),
        h('li', null, '"Veja meus pontos fracos no Lumen e crie cartões para reforçá-los."')),
      h('p', { class: 'muted small' }, 'Com um arquivo aberto no Lumen, "Gerar flashcards" e "Gerar quiz" no inspetor montam o pedido pronto para colar.')));

    page.append(step('4', 'Os conjuntos aparecem aqui sozinhos',
      h('p', { class: 'muted' }, 'O agente salva arquivos ', h('code', null, '.flashcards.json'), ' e ', h('code', null, '.quiz.json'), ' na pasta ', h('code', null, 'lumen'), ' de cada cadeira. O Lumen importa na hora, agenda as revisões e mantém tudo sincronizado: editar ou apagar o arquivo atualiza o app.'),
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
            h('span', { class: 'pill' }, `${n} ${kind === 'quiz' ? (n === 1 ? 'pergunta' : 'perguntas') : (n === 1 ? 'cartão' : 'cartões')}`));
        }))
        : h('div', { class: 'notice' }, ico('info', 16), h('p', null, 'Nenhum conjunto ainda. Assim que o agente criar o primeiro, ele aparece nesta lista.'))));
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
