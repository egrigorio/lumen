// Extracts flashcards from a Markdown note.
// Pure functions only: no DOM, no Node APIs.

const FENCE_RE = /^\s*```/;
const HEADING_RE = /^\s{0,3}#{1,6}(?:\s+(.*?))?\s*$/;
const LIST_RE = /^\s*(?:[-*+]|\d+[.)])\s+/;
const QUESTION_RE = /^(?:\*\*)?(?:pergunta|q|p)(?:\*\*)?\s*:(?!:)(?:\*\*)?(.*)$/i;
const ANSWER_RE = /^(?:\*\*)?(?:resposta|a|r)(?:\*\*)?\s*:(?!:)(?:\*\*)?(.*)$/i;
const SEPARATOR_RE = /\s+::\s+/;
const CLOZE_RE = /==(?=\S)([^=\n]+?)(?<=\S)==/g;
const CLOZE_BLANK = '[…]';

export function parseCards(markdown) {
  const src = typeof markdown === 'string' ? markdown.replace(/^﻿/, '') : '';
  const lines = src.replace(/\r\n?/g, '\n').split('\n');
  const cards = [];
  const seen = new Set();

  const push = (type, front, back, topic) => {
    const key = hashKey(type + '|' + front);
    if (seen.has(key)) return;
    seen.add(key);
    cards.push({ key, type, front, back, topic });
  };

  let topic = '';
  let inFence = false;
  let i = frontmatterEnd(lines);

  while (i < lines.length) {
    const raw = lines[i];
    if (FENCE_RE.test(raw)) {
      inFence = !inFence;
      i++;
      continue;
    }
    if (inFence) {
      i++;
      continue;
    }

    const c = classify(raw);
    if (c.kind === 'blank') {
      i++;
      continue;
    }
    if (c.kind === 'heading') {
      topic = c.text;
      i++;
      continue;
    }

    if (c.kind === 'q') {
      const block = readBlock(lines, i, c);
      if (block) {
        push('basic', block.front, block.back, topic);
        i = block.next;
        continue;
      }
    }

    // Single-line basic card or cloze card (also reached by orphan Q/A labels).
    if (!addSingleLine(c.body, topic, push)) addCloze(c.body, topic, push);
    i++;
  }

  return cards;
}

export function hashKey(str) {
  const s = String(str);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

// ---- internals ----

function frontmatterEnd(lines) {
  if (lines.length === 0 || lines[0].trim() !== '---') return 0;
  for (let k = 1; k < lines.length; k++) {
    if (lines[k].trim() === '---') return k + 1;
  }
  return 0;
}

function leadingWs(raw) {
  return raw.match(/^[ \t]*/)[0];
}

// Indentation width, counting a tab as 4 columns.
function indentWidth(raw) {
  let w = 0;
  for (const ch of leadingWs(raw)) w += ch === '\t' ? 4 : 1;
  return w;
}

function stripWidth(raw, width) {
  let w = 0;
  let k = 0;
  while (k < raw.length && w < width && (raw[k] === ' ' || raw[k] === '\t')) {
    w += raw[k] === '\t' ? 4 : 1;
    k++;
  }
  return raw.slice(k);
}

// Classifies one non-fence line. `body` is the line without indentation and list marker.
function classify(raw) {
  if (raw.trim() === '') return { kind: 'blank' };

  const hm = HEADING_RE.exec(raw);
  if (hm) {
    return { kind: 'heading', text: (hm[1] || '').replace(/\s+#+$/, '').trim() };
  }

  const indent = indentWidth(raw);
  const lm = LIST_RE.exec(raw);
  const bullet = lm !== null;
  const body = (lm ? raw.slice(lm[0].length) : raw.slice(leadingWs(raw).length)).trim();

  const q = QUESTION_RE.exec(body);
  if (q) return { kind: 'q', text: q[1].trim(), body, indent, bullet };

  const a = ANSWER_RE.exec(body);
  if (a) return { kind: 'a', text: a[1].trim(), body, indent, bullet };

  return { kind: 'text', text: body, body, indent, bullet };
}

// Reads a block Q/A starting at lines[start] (a question label line).
// Returns { front, back, next } or null when no complete block is found.
function readBlock(lines, start, q) {
  const qParts = q.text ? [q.text] : [];
  let j = start + 1;
  let answer = null;

  for (; j < lines.length; j++) {
    if (FENCE_RE.test(lines[j])) return null;
    const c = classify(lines[j]);
    if (c.kind === 'a') {
      answer = c;
      break;
    }
    if (c.kind === 'blank') continue;
    if (c.kind === 'text') {
      qParts.push(lines[j].trim());
      continue;
    }
    return null; // another question or a heading before any answer
  }
  if (!answer) return null;

  const contLines = [];
  let k = j + 1;
  for (; k < lines.length; k++) {
    const raw = lines[k];
    if (FENCE_RE.test(raw)) break;
    const c = classify(raw);
    if (c.kind !== 'text') break; // blank, heading, question or answer label
    // A new list item at the level of the question's own list item ends the answer.
    if (q.bullet && c.bullet && c.indent <= q.indent) break;
    contLines.push(raw);
  }

  const front = qParts.join('\n').trim();
  const back = trimBlankLines([answer.text, ...dedent(contLines)].join('\n'));
  if (!front || !back) return null;
  return { front, back, next: k };
}

// Removes the common indentation of the non-blank lines and trailing spaces.
function dedent(lines) {
  const widths = lines.filter((l) => l.trim() !== '').map(indentWidth);
  const common = widths.length ? Math.min(...widths) : 0;
  return lines.map((l) => stripWidth(l, common).replace(/\s+$/, ''));
}

function trimBlankLines(text) {
  const out = text.split('\n');
  while (out.length && out[0].trim() === '') out.shift();
  while (out.length && out[out.length - 1].trim() === '') out.pop();
  return out.join('\n');
}

function addSingleLine(body, topic, push) {
  const sep = SEPARATOR_RE.exec(body);
  if (!sep) return false;
  const front = body.slice(0, sep.index).trim();
  const back = body.slice(sep.index + sep[0].length).trim();
  if (!front || !back) return false;
  push('basic', front, back, topic);
  return true;
}

function addCloze(body, topic, push) {
  if (!body.match(CLOZE_RE)) return false;
  const front = body.replace(CLOZE_RE, CLOZE_BLANK).trim();
  const back = body.replace(CLOZE_RE, '$1').trim();
  if (!front || !back) return false;
  push('cloze', front, back, topic);
  return true;
}
