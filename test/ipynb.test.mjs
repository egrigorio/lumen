import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderNotebook } from '../renderer/js/lib/ipynb.js';

test('renderNotebook preserva estilos KaTeX nas células Markdown e sanitiza saídas text/html', () => {
  const nb = {
    cells: [
      {
        cell_type: 'markdown',
        source: ['$ y[n] = \\frac{1}{2} $'],
      },
      {
        cell_type: 'code',
        execution_count: 1,
        source: ['1 + 1'],
        outputs: [
          {
            output_type: 'execute_result',
            data: {
              'text/html': '<div style="color:red" onclick="alert(1)">ok</div>',
            },
          },
        ],
      },
    ],
  };

  const html = renderNotebook(nb, {
    renderMarkdown: () => '<span class="katex"><span class="mfrac" style="top:-2em">1/2</span></span>',
    sanitizeHtml: (raw) => raw.replace(/\s*(?:style|onclick)="[^"]*"/g, ''),
  });

  assert.match(html, /class="mfrac" style="top:-2em"/);
  assert.doesNotMatch(html, /onclick="alert\(1\)"/);
  assert.match(html, /<div class="nb-html"><div>ok<\/div><\/div>/);
});

test('renderNotebook escapa execution_count e não insere text/html sem sanitizador', () => {
  const html = renderNotebook({
    cells: [{
      cell_type: 'code',
      execution_count: '<img src=x onerror=alert(1)>',
      source: 'x',
      outputs: [{ output_type: 'display_data', data: { 'text/html': '<script>alert(2)</script>' } }],
    }],
  });
  assert.doesNotMatch(html, /<img src=x/);
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
});
