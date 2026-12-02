// Indexador incremental por cadeira (zero chamadas de IA):
// - Compara `mtimeMs` de cada arquivo com o cache salvo em `lumen-data.json` e só relê arquivos novos/alterados.
// - Extrai tópicos e detecta provas/exames anteriores.
// - Mantém `<vault>/<cadeira>/AGENTS.md` apenas com contexto legível (## Tópicos e ## Exames anteriores),
//   sem nunca gravar métricas numéricas ou timestamps internos.
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');

const EXAM_NAME_RE = /(?:^|[\s._/-])(exame|exames|exam|exams|prova|provas|midterm|final|frequencia|frequência|enunciado|gabarito|teste|testes|p1|p2|p3)(?:$|[\s._/-]|\d)/i;
const TEXT_TOPIC_EXT = new Set(['md', 'markdown', 'txt']);
const SUPPORTED_EXT = new Set(['md', 'markdown', 'txt', 'pdf', 'pptx', 'ppt', 'docx', 'doc', 'ipynb', 'typ']);
const MAX_READ_BYTES = 128 * 1024;
const MAX_TOPICS = 40;

function cleanTopicLabel(raw) {
  const s = String(raw || '')
    .replace(/\.[^.]+$/, '')
    .replace(/^\d+[\s._-]+/, '')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!s || s.length < 2) return '';
  return s.slice(0, 80);
}

function isExamPath(relPath) {
  return EXAM_NAME_RE.test(String(relPath || ''));
}

function extractTopicsFromMarkdown(text) {
  const out = [];
  const seen = new Set();
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = line.match(/^#{1,3}\s+(.+?)\s*#*$/);
    if (!m) continue;
    const label = m[1].replace(/[*_`[\]()]/g, '').replace(/\s+/g, ' ').trim().slice(0, 80);
    if (!label || label.length < 2) continue;
    const key = label.toLowerCase();
    if (/^(tópicos|topicos|exames anteriores|índice|indice|sumário|sumario|referências|referencias|introdução|introducao|conclusão|conclusao|pontos de atenção)$/i.test(key)) continue;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(label);
    if (out.length >= 12) break;
  }
  return out;
}

function parseAgentsMd(text) {
  const topics = [];
  const examRefs = [];
  let section = '';
  for (const line of String(text || '').split(/\r?\n/)) {
    const head = line.match(/^##\s+(.+?)\s*$/);
    if (head) {
      const h = head[1].toLowerCase();
      if (/t[oó]picos/.test(h)) section = 'topics';
      else if (/exames|provas/.test(h)) section = 'exams';
      else section = '';
      continue;
    }
    const item = line.match(/^\s*[-*]\s+(.+?)\s*$/);
    if (!item) continue;
    const val = item[1].replace(/^`|`$/g, '').trim();
    if (!val) continue;
    if (section === 'topics') topics.push(val);
    else if (section === 'exams') examRefs.push(val);
  }
  return { topics, examRefs };
}

function formatAgentsMd({ subjectName, topics, examFiles, existingText = '' }) {
  const cleanExisting = String(existingText || '').trim();
  // Remove seções gerenciadas anteriores (## Tópicos e ## Exames anteriores) preservando outras notas manuais.
  let preserved = '';
  if (cleanExisting) {
    const lines = cleanExisting.split(/\r?\n/);
    const kept = [];
    let skipping = false;
    for (const line of lines) {
      if (/^##\s+/.test(line)) {
        skipping = /^##\s+(T[oó]picos|Exames anteriores)\s*$/i.test(line);
      }
      if (!skipping) kept.push(line);
    }
    preserved = kept.join('\n').trim();
  }

  const parts = [];
  if (preserved) {
    parts.push(preserved);
  } else {
    parts.push(`# ${subjectName}\n\nContexto da cadeira gerado para consulta de estudo e agentes.`);
  }

  if (topics.length) {
    parts.push(`## Tópicos\n${topics.map((t) => `- ${t}`).join('\n')}`);
  }
  if (examFiles.length) {
    parts.push(`## Exames anteriores\n${examFiles.map((f) => `- \`${f}\``).join('\n')}`);
  }
  return `${parts.join('\n\n')}\n`;
}

async function walkSubjectFiles(vault, subjectId) {
  const rootAbs = vault.resolve(subjectId);
  const results = [];

  async function walk(absDir, relPrefix) {
    let entries;
    try {
      entries = await fsp.readdir(absDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const childRel = relPrefix ? `${relPrefix}/${e.name}` : e.name;
      if (vault.isIgnored?.(childRel)) continue;
      const childAbs = path.join(absDir, e.name);
      if (e.isDirectory()) {
        if (e.name.toLowerCase() === 'lumen') continue;
        await walk(childAbs, childRel);
      } else if (e.isFile()) {
        if (e.name.toLowerCase() === 'agents.md') continue;
        const ext = path.extname(e.name).slice(1).toLowerCase();
        if (!SUPPORTED_EXT.has(ext)) continue;
        try {
          const st = await fsp.stat(childAbs);
          results.push({ rel: childRel, abs: childAbs, ext, mtimeMs: st.mtimeMs });
        } catch {}
      }
    }
  }

  await walk(rootAbs, subjectId);
  results.sort((a, b) => a.rel.localeCompare(b.rel));
  return results;
}

async function indexSubjectIncremental({ vault, subjectId, subjectName = subjectId, cacheEntry = null, writeAgents = true }) {
  if (!vault?.root || !subjectId) {
    return { files: {}, fileTopics: {}, topics: [], hasExams: false, examFiles: [], reindexedCount: 0, updatedAt: Date.now() };
  }

  const prevFiles = (cacheEntry && typeof cacheEntry.files === 'object' && cacheEntry.files) ? cacheEntry.files : {};
  const prevFileTopics = (cacheEntry && typeof cacheEntry.fileTopics === 'object' && cacheEntry.fileTopics) ? cacheEntry.fileTopics : {};

  const currentList = await walkSubjectFiles(vault, subjectId);
  const nextFiles = {};
  const nextFileTopics = {};
  const examFiles = [];
  let reindexedCount = 0;

  for (const item of currentList) {
    nextFiles[item.rel] = item.mtimeMs;
    const relInside = item.rel.startsWith(`${subjectId}/`) ? item.rel.slice(subjectId.length + 1) : item.rel;
    if (isExamPath(relInside)) examFiles.push(item.rel);

    const unchanged = prevFiles[item.rel] === item.mtimeMs && Array.isArray(prevFileTopics[item.rel]);
    if (unchanged) {
      nextFileTopics[item.rel] = prevFileTopics[item.rel];
      continue;
    }

    reindexedCount += 1;
    let extracted = [];
    if (TEXT_TOPIC_EXT.has(item.ext)) {
      try {
        const fh = await fsp.open(item.abs, 'r');
        try {
          const buf = Buffer.alloc(MAX_READ_BYTES);
          const { bytesRead } = await fh.read(buf, 0, MAX_READ_BYTES, 0);
          extracted = extractTopicsFromMarkdown(buf.subarray(0, bytesRead).toString('utf8'));
        } finally {
          await fh.close();
        }
      } catch {}
    }
    if (!extracted.length && !isExamPath(relInside)) {
      const stem = cleanTopicLabel(path.basename(item.rel));
      if (stem) extracted = [stem];
    }
    nextFileTopics[item.rel] = extracted;
  }

  // Lê `<cadeira>/AGENTS.md` existente para respeitar tópicos/exames curados manualmente.
  const agentsAbs = vault.resolve(`${subjectId}/AGENTS.md`);
  let existingAgentsText = '';
  let manual = { topics: [], examRefs: [] };
  if (fs.existsSync(agentsAbs)) {
    try {
      existingAgentsText = await fsp.readFile(agentsAbs, 'utf8');
      manual = parseAgentsMd(existingAgentsText);
    } catch {}
  }

  const seenTopics = new Set();
  const topics = [];
  const pushTopic = (t) => {
    const clean = String(t || '').trim();
    if (!clean) return;
    const key = clean.toLowerCase();
    if (seenTopics.has(key) || topics.length >= MAX_TOPICS) return;
    seenTopics.add(key);
    topics.push(clean);
  };

  for (const t of manual.topics) pushTopic(t);
  for (const item of currentList) {
    for (const t of nextFileTopics[item.rel] || []) pushTopic(t);
  }

  const examSet = new Set(examFiles);
  for (const ref of manual.examRefs) {
    if (ref) examSet.add(ref);
  }
  const allExamFiles = [...examSet].sort((a, b) => a.localeCompare(b));
  const hasExams = allExamFiles.length > 0;

  const prevCount = Object.keys(prevFiles).length;
  const changed = reindexedCount > 0 || prevCount !== currentList.length || !fs.existsSync(agentsAbs);
  if (writeAgents && changed && (topics.length > 0 || hasExams)) {
    try {
      const nextMd = formatAgentsMd({
        subjectName: subjectName || subjectId,
        topics,
        examFiles: allExamFiles,
        existingText: existingAgentsText,
      });
      if (nextMd !== existingAgentsText) {
        const tmp = `${agentsAbs}.lumen-tmp`;
        await fsp.writeFile(tmp, nextMd, 'utf8');
        await fsp.rename(tmp, agentsAbs);
      }
    } catch {}
  }

  return {
    files: nextFiles,
    fileTopics: nextFileTopics,
    topics,
    hasExams,
    examFiles: allExamFiles,
    reindexedCount,
    updatedAt: Date.now(),
  };
}

module.exports = {
  indexSubjectIncremental,
  extractTopicsFromMarkdown,
  isExamPath,
  parseAgentsMd,
  formatAgentsMd,
};
