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
