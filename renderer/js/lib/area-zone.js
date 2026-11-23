// Funções puras de geometria, leitura/edição restrita por zona e formatação de intervalos (testadas em test/area-zone.test.mjs).

/**
 * Normaliza duas coordenadas arbitrárias em um retângulo com largura/altura não negativas.
 */
export function normalizeRect(x1, y1, x2, y2) {
  const left = Math.min(Number(x1) || 0, Number(x2) || 0);
  const top = Math.min(Number(y1) || 0, Number(y2) || 0);
  const right = Math.max(Number(x1) || 0, Number(x2) || 0);
  const bottom = Math.max(Number(y1) || 0, Number(y2) || 0);
  return { left, top, right, bottom, width: right - left, height: bottom - top };
}

/**
 * Limita um retângulo aos limites de outro retângulo `bounds`.
 */
export function clampRect(rect, bounds) {
  const bRight = bounds.right ?? (bounds.left + bounds.width);
  const bBottom = bounds.bottom ?? (bounds.top + bounds.height);
  const rRight = rect.right ?? (rect.left + rect.width);
  const rBottom = rect.bottom ?? (rect.top + rect.height);
  const left = Math.max(bounds.left, Math.min(bRight, rect.left));
  const top = Math.max(bounds.top, Math.min(bBottom, rect.top));
  const right = Math.max(left, Math.min(bRight, rRight));
  const bottom = Math.max(top, Math.min(bBottom, rBottom));
  return { left, top, right, bottom, width: right - left, height: bottom - top };
}

/**
 * Verifica se dois retângulos se interceptam com sobreposição mínima em ambos os eixos.
 */
export function rectsIntersect(a, b, minOverlap = 1) {
  if (!a || !b) return false;
  const aRight = a.right ?? (a.left + a.width);
  const aBottom = a.bottom ?? (a.top + a.height);
  const bRight = b.right ?? (b.left + b.width);
  const bBottom = b.bottom ?? (b.top + b.height);
  const ox = Math.min(aRight, bRight) - Math.max(a.left, b.left);
  const oy = Math.min(aBottom, bBottom) - Math.max(a.top, b.top);
  return ox >= minOverlap && oy >= minOverlap;
}

/**
 * Formata uma lista de inteiros positivos agrupando sequências contíguas (ex.: "Blocos 2–4, 7").
 */
export function formatRangeLabel(nums, singular = 'Item', plural = 'Itens') {
  const uniq = [...new Set((nums || []).map(Number).filter((n) => Number.isInteger(n) && n > 0))].sort((a, b) => a - b);
  if (!uniq.length) return '';
  const runs = [];
  let start = uniq[0];
  let prev = uniq[0];
  for (let i = 1; i < uniq.length; i++) {
    if (uniq[i] === prev + 1) { prev = uniq[i]; continue; }
    runs.push(start === prev ? `${start}` : `${start}–${prev}`);
    start = prev = uniq[i];
  }
  runs.push(start === prev ? `${start}` : `${start}–${prev}`);
  return `${uniq.length === 1 ? singular : plural} ${runs.join(', ')}`;
}

/**
 * Lê linhas de uma nota Markdown respeitando a zona restrita quando ativa.
 */
export function readMarkdownLines(text, { from, to, selection, path, zone } = {}) {
  const lines = String(text ?? '').split('\n');
  if (zone?.restricted) {
    if (zone.empty || !zone.from || !zone.to || zone.to < zone.from) {
      return `[MODO RESTRITO ATIVO — a área selecionada em "${path || 'nota'}" não contém linhas editáveis.]`;
    }
    const zFrom = Math.max(1, Math.min(lines.length, Number(zone.from)));
    const zTo = Math.max(zFrom, Math.min(lines.length, Number(zone.to)));
    const a = Math.max(zFrom, Number(from) || zFrom);
    const b = Math.min(zTo, Number(to) || zTo);
    const header = `[MODO RESTRITO ATIVO — atuação limitada exclusivamente às linhas ${zFrom}–${zTo}. O restante da nota está oculto e bloqueado para edição.]`;
    if (a > b) return `${header}\n\n(O intervalo pedido não está dentro das linhas permitidas ${zFrom}–${zTo}.)`;
    const body = lines.slice(a - 1, b).map((l, i) => `${String(a + i).padStart(4)}| ${l}`).join('\n');
    return `${header}\n\n${body}`;
  }
  const a = Math.max(1, Number(from) || 1);
  const b = Math.min(lines.length, Number(to) || lines.length);
  return `Nota: ${path} — ${lines.length} linhas.${selection ? `\nSeleção do usuário: "${String(selection).slice(0, 2000)}"` : ''}\n\n${lines.slice(a - 1, b).map((l, i) => `${String(a + i).padStart(4)}| ${l}`).join('\n')}`;
}

/**
 * Aplica operações de edição em texto Markdown, bloqueando qualquer alteração fora de `zone` quando restrita.
 */
export function applyMarkdownEdit(text, operations, zone = null) {
  let t = String(text ?? '');
  const errors = [];
  let applied = 0;
  const restricted = Boolean(zone?.restricted);
  const curZone = zone ? { ...zone } : null;

  for (const op of operations || []) {
    try {
      if (restricted && (curZone.empty || !curZone.from || !curZone.to || curZone.to < curZone.from)) {
        throw new Error('Bloqueado pela restrição de zona: a área selecionada não contém linhas editáveis.');
      }
      if (op.op === 'replace_text') {
        if (!restricted) {
          if (!op.find || !t.includes(op.find)) throw new Error(`Trecho não encontrado: "${String(op.find || '').slice(0, 80)}"`);
          t = op.all ? t.split(op.find).join(op.replace ?? '') : t.replace(op.find, () => op.replace ?? '');
        } else {
          const lines = t.split('\n');
          const zFrom = Math.max(1, Math.min(lines.length, Number(curZone.from)));
          const zTo = Math.max(zFrom, Math.min(lines.length, Number(curZone.to)));
          const slice = lines.slice(zFrom - 1, zTo).join('\n');
          if (!op.find || !slice.includes(op.find)) {
            throw new Error(`Bloqueado pela restrição de zona: trecho não encontrado nas linhas permitidas (${zFrom}–${zTo}).`);
          }
          const replaced = op.all ? slice.split(op.find).join(op.replace ?? '') : slice.replace(op.find, () => op.replace ?? '');
          const repLines = replaced.split('\n');
          lines.splice(zFrom - 1, zTo - zFrom + 1, ...repLines);
          t = lines.join('\n');
          curZone.from = zFrom;
          curZone.to = zFrom + repLines.length - 1;
        }
      } else if (op.op === 'insert') {
        const lines = t.split('\n');
        const hasAfter = op.after != null;
        const hasBefore = op.before != null;
        if (restricted && !hasAfter && !hasBefore) throw new Error('Informe "after" ou "before".');
        const rawAt = hasAfter ? Number(op.after) : hasBefore ? Number(op.before) - 1 : 0;
        if (restricted) {
          if (!Number.isInteger(rawAt) || rawAt < curZone.from - 1 || rawAt > curZone.to) {
            throw new Error(`Bloqueado pela restrição de zona: inserção fora das linhas permitidas (${curZone.from}–${curZone.to}).`);
          }
        }
        const at = Math.max(0, Math.min(lines.length, rawAt || 0));
        const added = String(op.markdown ?? '').split('\n');
        lines.splice(at, 0, ...added);
        t = lines.join('\n');
        if (restricted) curZone.to += added.length;
      } else if (op.op === 'delete_lines') {
        const lines = t.split('\n');
        const delFrom = Number(op.from);
        const delTo = Number(op.to);
        if (restricted) {
          if (!Number.isInteger(delFrom) || !Number.isInteger(delTo) || delFrom > delTo || delFrom < curZone.from || delTo > curZone.to) {
            throw new Error(`Bloqueado pela restrição de zona: só é permitido apagar linhas dentro de ${curZone.from}–${curZone.to}.`);
          }
        }
        const count = delTo - delFrom + 1;
        lines.splice(delFrom - 1, count);
        t = lines.join('\n');
        if (restricted) {
          curZone.to -= count;
          if (curZone.to < curZone.from) curZone.empty = true;
        }
      } else {
        throw new Error(`Operação desconhecida: ${op.op}`);
      }
      applied++;
    } catch (err) {
      errors.push(`${op.op || '?'}: ${err.message}`);
    }
  }

  return { text: t, applied, errors, zone: curZone };
}

/**
 * Valida se uma operação de `.docx` pertence ao conjunto de blocos permitidos pela zona.
 */
export function validateDocxOpInZone(op, allowedNums) {
  const allowed = allowedNums instanceof Set ? allowedNums : new Set(allowedNums || []);
  if (!allowed.size) {
    return { ok: false, error: 'Bloqueado pela restrição de zona: a área selecionada não contém blocos editáveis do documento.' };
  }
  const list = formatRangeLabel([...allowed], 'bloco', 'blocos');
  const deny = (detail) => ({ ok: false, error: `Bloqueado pela restrição de zona: ${detail} (permitido apenas: ${list}).` });

  switch (op?.op) {
    case 'replace_text':
    case 'set_text':
    case 'set_style':
    case 'format':
    case 'align':
      return allowed.has(Number(op.block)) ? { ok: true } : deny(`bloco ${op.block} fora da área selecionada`);
    case 'delete':
      return Array.isArray(op.blocks) && op.blocks.length > 0 && op.blocks.every((n) => allowed.has(Number(n)))
        ? { ok: true }
        : deny('não é permitido apagar blocos fora da área selecionada');
    case 'insert': {
      if (op.after == null && op.before == null) return { ok: true };
      const ref = op.after != null ? Number(op.after) : Number(op.before);
      if (op.after != null && ref === 0) {
        return allowed.has(1) ? { ok: true } : deny('inserção no início fora da área selecionada');
      }
      return allowed.has(ref) ? { ok: true } : deny(`inserção em torno do bloco ${ref} fora da área selecionada`);
    }
    default:
      return { ok: true };
  }
}

/**
 * Valida se uma operação de `.pptx` respeita slide, elementos, notas e coordenadas da zona selecionada.
 */
export function validatePptxOpInZone(op, zone) {
  if (!zone || !zone.slide) {
    return { ok: false, error: 'Bloqueado pela restrição de zona: a área selecionada não corresponde a um slide.' };
  }
  if (op?.op === 'add_slide' || op?.op === 'delete_slide') {
    return { ok: false, error: 'Bloqueado pela restrição de zona: não é possível adicionar ou apagar slides enquanto a atuação está restrita a uma zona.' };
  }
  if (Number(op?.slide) !== zone.slide) {
    return { ok: false, error: `Bloqueado pela restrição de zona: atuação limitada ao slide ${zone.slide}.` };
  }
  const elements = zone.elements instanceof Set ? zone.elements : new Set(zone.elements || []);
  const elList = elements.size ? formatRangeLabel([...elements], 'elemento', 'elementos') : 'nenhum';

  switch (op?.op) {
    case 'replace_text':
    case 'set_text':
    case 'delete_element':
      return elements.has(Number(op.element))
        ? { ok: true }
        : { ok: false, error: `Bloqueado pela restrição de zona: elemento ${op.slide}.${op.element} fora da área selecionada (permitido no slide ${zone.slide}: ${elList}).` };
    case 'set_notes':
      return zone.inNotes
        ? { ok: true }
        : { ok: false, error: 'Bloqueado pela restrição de zona: as notas do apresentador estão fora da área selecionada.' };
    case 'add_text_box': {
      const r = zone.slideRect;
      if (!r) {
        return { ok: false, error: 'Bloqueado pela restrição de zona: a área selecionada não inclui uma região do palco do slide.' };
      }
      const tol = 16;
      const bw = op.w != null ? Number(op.w) : Math.min(400, r.w);
      const bh = op.h != null ? Number(op.h) : Math.min(100, r.h);
      const hasPos = op.x != null || op.y != null;
      const bx = op.x != null ? Number(op.x) : r.x + Math.max(0, (r.w - bw) / 2);
      const by = op.y != null ? Number(op.y) : r.y + Math.max(0, (r.h - bh) / 2);
      const cx = bx + bw / 2;
      const cy = by + bh / 2;
      const inBounds = (px, py) => px >= r.x - tol && px <= r.x + r.w + tol && py >= r.y - tol && py <= r.y + r.h + tol;
      if (hasPos && !inBounds(bx, by) && !inBounds(cx, cy)) {
        return {
          ok: false,
          error: `Bloqueado pela restrição de zona: caixa de texto fora das coordenadas permitidas (x: ${Math.round(r.x)}, y: ${Math.round(r.y)}, w: ${Math.round(r.w)}, h: ${Math.round(r.h)}).`,
        };
      }
      return { ok: true };
    }
    default:
      return { ok: true };
  }
}
