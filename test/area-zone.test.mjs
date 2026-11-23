import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeRect,
  clampRect,
  rectsIntersect,
  formatRangeLabel,
  readMarkdownLines,
  applyMarkdownEdit,
  validateDocxOpInZone,
  validatePptxOpInZone,
} from '../renderer/js/lib/area-zone.js';

test('geometria: normalizeRect, clampRect e rectsIntersect', () => {
  const n = normalizeRect(120, 80, 40, 20);
  assert.deepEqual(n, { left: 40, top: 20, right: 120, bottom: 80, width: 80, height: 60 });

  const cl = clampRect({ left: -10, top: 15, right: 150, bottom: 90, width: 160, height: 75 }, { left: 0, top: 0, right: 100, bottom: 80 });
  assert.deepEqual(cl, { left: 0, top: 15, right: 100, bottom: 80, width: 100, height: 65 });

  assert.equal(rectsIntersect({ left: 0, top: 0, width: 50, height: 50 }, { left: 40, top: 40, width: 20, height: 20 }), true);
  assert.equal(rectsIntersect({ left: 0, top: 0, width: 50, height: 50 }, { left: 49.5, top: 40, width: 20, height: 20 }, 1), false);
  assert.equal(rectsIntersect({ left: 0, top: 0, width: 50, height: 50 }, { left: 60, top: 10, width: 20, height: 20 }), false);
});

test('formatRangeLabel agrupa intervalos contíguos', () => {
  assert.equal(formatRangeLabel([], 'Bloco', 'Blocos'), '');
  assert.equal(formatRangeLabel([4], 'Bloco', 'Blocos'), 'Bloco 4');
  assert.equal(formatRangeLabel([4, 5, 6], 'Bloco', 'Blocos'), 'Blocos 4–6');
  assert.equal(formatRangeLabel([7, 2, 3, 2], 'Bloco', 'Blocos'), 'Blocos 2–3, 7');
});

test('readMarkdownLines: leitura normal vs modo restrito', () => {
  const doc = ['linha 1', 'linha 2', 'linha 3', 'linha 4', 'linha 5'].join('\n');
  const full = readMarkdownLines(doc, { path: 'a.md', selection: 'linha 1' });
  assert.match(full, /1\| linha 1/);
  assert.match(full, /5\| linha 5/);

  const restricted = readMarkdownLines(doc, {
    path: 'a.md',
    selection: 'linha 1',
    zone: { kind: 'markdown', from: 2, to: 4, restricted: true },
  });
  assert.match(restricted, /MODO RESTRITO ATIVO/);
  assert.match(restricted, /linhas 2–4/);
  assert.doesNotMatch(restricted, /1\| linha 1/);
  assert.match(restricted, /2\| linha 2/);
  assert.match(restricted, /4\| linha 4/);
  assert.doesNotMatch(restricted, /5\| linha 5/);

  const empty = readMarkdownLines(doc, { path: 'a.md', zone: { kind: 'markdown', empty: true, restricted: true } });
  assert.match(empty, /não contém linhas editáveis/);
});

test('applyMarkdownEdit: bloqueia fora da zona e atualiza limites ao editar dentro', () => {
  const doc = ['um', 'dois', 'tres', 'quatro', 'cinco'].join('\n');
  const zone = { kind: 'markdown', from: 2, to: 4, restricted: true };

  // Tentativas fora da zona são bloqueadas
  const blocked = applyMarkdownEdit(doc, [
    { op: 'replace_text', find: 'um', replace: 'UM' },
    { op: 'insert', after: 0, markdown: 'topo' },
    { op: 'insert', after: 5, markdown: 'fim' },
    { op: 'delete_lines', from: 1, to: 2 },
  ], zone);
  assert.equal(blocked.applied, 0);
  assert.equal(blocked.errors.length, 4);
  assert.equal(blocked.text, doc);

  // Substituição multilinha dentro da zona expande zone.to
  const rep = applyMarkdownEdit(doc, [{ op: 'replace_text', find: 'tres', replace: 'tres A\ntres B' }], zone);
  assert.equal(rep.applied, 1);
  assert.equal(rep.errors.length, 0);
  assert.deepEqual(rep.zone, { kind: 'markdown', from: 2, to: 5, restricted: true });
  assert.equal(rep.text, ['um', 'dois', 'tres A', 'tres B', 'quatro', 'cinco'].join('\n'));

  // Inserção logo após a última linha permitida e remoção dentro da zona
  const ins = applyMarkdownEdit(rep.text, [{ op: 'insert', after: 5, markdown: 'extra' }], rep.zone);
  assert.equal(ins.applied, 1);
  assert.equal(ins.zone.to, 6);

  const del = applyMarkdownEdit(ins.text, [{ op: 'delete_lines', from: 3, to: 4 }], ins.zone);
  assert.equal(del.applied, 1);
  assert.equal(del.zone.to, 4);
  assert.equal(del.text, ['um', 'dois', 'quatro', 'extra', 'cinco'].join('\n'));

  // Zona vazia recusa tudo
  const emptyRes = applyMarkdownEdit(doc, [{ op: 'replace_text', find: 'dois', replace: '2' }], { kind: 'markdown', empty: true, restricted: true });
  assert.equal(emptyRes.applied, 0);
  assert.match(emptyRes.errors[0], /não contém linhas editáveis/);
});

test('validateDocxOpInZone valida todas as operações de blocos', () => {
  const allowed = new Set([3, 4]);
  assert.equal(validateDocxOpInZone({ op: 'replace_text', block: 3, find: 'a', replace: 'b' }, allowed).ok, true);
  assert.equal(validateDocxOpInZone({ op: 'set_text', block: 2, text: 'x' }, allowed).ok, false);
  assert.equal(validateDocxOpInZone({ op: 'set_style', block: 4, style: 'h2' }, allowed).ok, true);
  assert.equal(validateDocxOpInZone({ op: 'format', block: 5, bold: true }, allowed).ok, false);
  assert.equal(validateDocxOpInZone({ op: 'align', block: 3, align: 'center' }, allowed).ok, true);
  assert.equal(validateDocxOpInZone({ op: 'delete', blocks: [3, 4] }, allowed).ok, true);
  assert.equal(validateDocxOpInZone({ op: 'delete', blocks: [3, 5] }, allowed).ok, false);
  assert.equal(validateDocxOpInZone({ op: 'insert', after: 4, markdown: 'ok' }, allowed).ok, true);
  assert.equal(validateDocxOpInZone({ op: 'insert', after: 0, markdown: 'topo' }, allowed).ok, false);
  assert.equal(validateDocxOpInZone({ op: 'insert', after: 0, markdown: 'topo' }, new Set([1, 2])).ok, true);
  assert.equal(validateDocxOpInZone({ op: 'replace_text', block: 1, find: 'a', replace: 'b' }, new Set()).ok, false);
});

test('validatePptxOpInZone valida slide, elementos, notas e coordenadas', () => {
  const zone = {
    slide: 2,
    elements: new Set([1, 3]),
    slideRect: { x: 100, y: 100, w: 300, h: 200 },
    inNotes: false,
  };
  assert.equal(validatePptxOpInZone({ op: 'add_slide', after: 2 }, zone).ok, false);
  assert.equal(validatePptxOpInZone({ op: 'delete_slide', slide: 2 }, zone).ok, false);
  assert.equal(validatePptxOpInZone({ op: 'replace_text', slide: 1, element: 1, find: 'a', replace: 'b' }, zone).ok, false);
  assert.equal(validatePptxOpInZone({ op: 'replace_text', slide: 2, element: 1, find: 'a', replace: 'b' }, zone).ok, true);
  assert.equal(validatePptxOpInZone({ op: 'set_text', slide: 2, element: 2, text: 'x' }, zone).ok, false);
  assert.equal(validatePptxOpInZone({ op: 'delete_element', slide: 2, element: 3 }, zone).ok, true);
  assert.equal(validatePptxOpInZone({ op: 'set_notes', slide: 2, notes: 'ola' }, zone).ok, false);
  assert.equal(validatePptxOpInZone({ op: 'set_notes', slide: 2, notes: 'ola' }, { ...zone, inNotes: true }).ok, true);
  assert.equal(validatePptxOpInZone({ op: 'add_text_box', slide: 2, text: 'oi', x: 150, y: 150 }, zone).ok, true);
  assert.equal(validatePptxOpInZone({ op: 'add_text_box', slide: 2, text: 'oi', x: 700, y: 400 }, zone).ok, false);
});
