// Módulo puro para diff de texto linha a linha, pareamento lado a lado e destaque por palavra.

const MAX_DP_CELLS = 2_000_000;

// LCS genérico com corte de prefixo/sufixo em comum e limite de células para não travar arquivos enormes.
function lcsDiff(a, b) {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;

  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }

  const ops = [];
  for (let i = 0; i < start; i++) ops.push({ type: 'eq', value: a[i] });

  const midA = a.slice(start, endA);
  const midB = b.slice(start, endB);
  const m = midA.length;
  const n = midB.length;

  if (m === 0 && n === 0) {
    // nada no meio
  } else if (m === 0) {
    for (const v of midB) ops.push({ type: 'add', value: v });
  } else if (n === 0) {
    for (const v of midA) ops.push({ type: 'del', value: v });
  } else if (m * n > MAX_DP_CELLS) {
    for (const v of midA) ops.push({ type: 'del', value: v });
    for (const v of midB) ops.push({ type: 'add', value: v });
  } else {
    const dp = new Uint32Array((m + 1) * (n + 1));
    const stride = n + 1;
    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        if (midA[i] === midB[j]) dp[i * stride + j] = dp[(i + 1) * stride + (j + 1)] + 1;
        else dp[i * stride + j] = Math.max(dp[(i + 1) * stride + j], dp[i * stride + (j + 1)]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (midA[i] === midB[j]) {
        ops.push({ type: 'eq', value: midA[i] });
        i++;
        j++;
      } else if (dp[(i + 1) * stride + j] >= dp[i * stride + (j + 1)]) {
        ops.push({ type: 'del', value: midA[i] });
        i++;
      } else {
        ops.push({ type: 'add', value: midB[j] });
        j++;
      }
    }
    while (i < m) ops.push({ type: 'del', value: midA[i++] });
    while (j < n) ops.push({ type: 'add', value: midB[j++] });
  }

  for (let i = endA; i < a.length; i++) ops.push({ type: 'eq', value: a[i] });
  return ops;
}

function mergeSegs(segs) {
  const out = [];
  for (const s of segs) {
    if (!s.text) continue;
    const prev = out[out.length - 1];
    if (prev && prev.type === s.type) prev.text += s.text;
    else out.push({ type: s.type, text: s.text });
  }
  return out;
}

export function diffWords(oldText, newText) {
  const a = String(oldText ?? '').match(/[\p{L}\p{N}_]+|\s+|[^\p{L}\p{N}_\s]/gu) || [];
  const b = String(newText ?? '').match(/[\p{L}\p{N}_]+|\s+|[^\p{L}\p{N}_\s]/gu) || [];
  const ops = lcsDiff(a, b);
  const left = [];
  const right = [];
  for (const op of ops) {
    if (op.type === 'eq') {
      left.push({ type: 'eq', text: op.value });
      right.push({ type: 'eq', text: op.value });
    } else if (op.type === 'del') {
      left.push({ type: 'del', text: op.value });
    } else {
      right.push({ type: 'add', text: op.value });
    }
  }
  return { left: mergeSegs(left), right: mergeSegs(right) };
}

export function diffLines(beforeText, afterText) {
  const a = beforeText === '' ? [] : String(beforeText ?? '').split('\n');
  const b = afterText === '' ? [] : String(afterText ?? '').split('\n');
  return lcsDiff(a, b);
}

export function sideBySideDiff(beforeText, afterText, { context = 2 } = {}) {
  const ops = diffLines(beforeText, afterText);
  const rows = [];
  let leftLine = 1;
  let rightLine = 1;
  let added = 0;
  let removed = 0;

  let i = 0;
  while (i < ops.length) {
    if (ops[i].type === 'eq') {
      rows.push({
        type: 'eq',
        leftNum: leftLine++,
        rightNum: rightLine++,
        leftText: ops[i].value,
        rightText: ops[i].value,
      });
      i++;
      continue;
    }

    const dels = [];
    const adds = [];
    while (i < ops.length && ops[i].type !== 'eq') {
      if (ops[i].type === 'del') dels.push(ops[i].value);
      else adds.push(ops[i].value);
      i++;
    }

    const count = Math.max(dels.length, adds.length);
    for (let k = 0; k < count; k++) {
      const hasL = k < dels.length;
      const hasR = k < adds.length;
      if (hasL) removed++;
      if (hasR) added++;
      if (hasL && hasR) {
        rows.push({
          type: 'change',
          leftNum: leftLine++,
          rightNum: rightLine++,
          leftText: dels[k],
          rightText: adds[k],
          inline: diffWords(dels[k], adds[k]),
        });
      } else if (hasL) {
        rows.push({
          type: 'del',
          leftNum: leftLine++,
          rightNum: null,
          leftText: dels[k],
          rightText: null,
        });
      } else {
        rows.push({
          type: 'add',
          leftNum: null,
          rightNum: rightLine++,
          leftText: null,
          rightText: adds[k],
        });
      }
    }
  }

  const hasChanges = added > 0 || removed > 0;
  const hunks = buildHunks(rows, context);
  return { rows, hunks, stats: { added, removed }, hasChanges };
}

function buildHunks(rows, context) {
  if (!rows.length) return [];
  const keep = new Uint8Array(rows.length);
  for (let i = 0; i < rows.length; i++) {
    if (rows[i].type === 'eq') continue;
    const from = Math.max(0, i - context);
    const to = Math.min(rows.length - 1, i + context);
    for (let k = from; k <= to; k++) keep[k] = 1;
  }

  const out = [];
  let hidden = 0;
  for (let i = 0; i < rows.length; i++) {
    if (keep[i]) {
      if (hidden > 0) {
        out.push({ type: 'gap', count: hidden });
        hidden = 0;
      }
      out.push(rows[i]);
    } else {
      hidden++;
    }
  }
  if (hidden > 0) out.push({ type: 'gap', count: hidden });
  return out;
}
