import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pptxToModel, fontStack } from '../renderer/js/lib/pptx-read.js';
import { kindOf } from '../renderer/js/lib/filetypes.js';
import { nodeIo } from './docx-io.mjs';

const require = createRequire(import.meta.url);
const { writePptx, extractText, emptyModel } = require('../main/pptx.js');
const JSZip = require('jszip');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-pptx-'));
const read = async (file) => pptxToModel(await nodeIo(file));
const PNG_1X1 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

test('ida e volta: slides, texto rico, listas, forma, imagem, tabela e notas', async () => {
  const file = path.join(tmp(), 'aula.pptx');
  const model = {
    slideSize: { width: 960, height: 540 },
    theme: { major: 'Georgia', minor: 'Arial', colors: { accent1: '#2563eb' } },
    slides: [
      {
        background: { type: 'solid', color: '#f8fafc' },
        elements: [
          {
            type: 'shape', shape: 'roundRect', name: 'Título',
            x: 60, y: 40, w: 840, h: 80, valign: 'middle',
            fill: { type: 'solid', color: '#e8f0fe' },
            border: { width: 2, color: '#4a86e8', style: 'dashed' },
            paragraphs: [
              {
                align: 'center',
                runs: [
                  { text: 'Cálculo ', bold: true, size: 32, color: '#1e3a8a', font: 'Georgia' },
                  { text: 'II', italic: true, underline: true, strike: true, size: 32, color: '#dc2626', background: '#ffff00', link: 'https://example.com' },
                ],
              },
            ],
          },
          {
            type: 'shape', shape: 'rect', name: 'Lista',
            x: 60, y: 140, w: 400, h: 200, valign: 'top',
            paragraphs: [
              { bullet: { kind: 'bullet', char: '•', level: 0 }, runs: [{ text: 'Integrais duplas', size: 18 }] },
              { bullet: { kind: 'number', format: 'decimal', level: 0 }, runs: [{ text: 'Teorema de Green', size: 18 }] },
            ],
          },
          {
            type: 'image',
            x: 500, y: 140, w: 200, h: 150, rot: 15,
            src: PNG_1X1, alt: 'Diagrama',
          },
        ],
        notes: 'Lembrar de mostrar o exemplo no quadro.',
      },
      {
        background: { type: 'gradient', angle: 135, stops: [{ pos: 0, color: '#ffffff' }, { pos: 100, color: '#dbeafe' }] },
        elements: [
          {
            type: 'table',
            x: 80, y: 100, w: 600, h: 120,
            columns: [300, 300],
            rows: [
              { height: 40, cells: [{ shade: '#e2e8f0', valign: 'middle', paragraphs: [{ runs: [{ text: 'Conceito', bold: true }] }] }, { shade: '#e2e8f0', paragraphs: [{ runs: [{ text: 'Fórmula', bold: true }] }] }] },
              { height: 40, cells: [{ colspan: 2, paragraphs: [{ runs: [{ text: 'Resumo geral' }] }] }] },
            ],
          },
        ],
        notes: '',
      },
    ],
  };

  await writePptx(file, model);
  const out = await read(file);

  assert.equal(out.slideSize.width, 960);
  assert.equal(out.slideSize.height, 540);
  assert.equal(out.slides.length, 2);

  const s1 = out.slides[0];
  assert.equal(s1.background.type, 'solid');
  assert.equal(s1.background.color, '#f8fafc');
  assert.equal(s1.notes, 'Lembrar de mostrar o exemplo no quadro.');
  assert.equal(s1.elements.length, 3);

  const title = s1.elements[0];
  assert.equal(title.type, 'shape');
  assert.equal(title.shape, 'roundRect');
  assert.equal(title.fill.color, '#e8f0fe');
  assert.equal(title.border.color, '#4a86e8');
  assert.equal(title.border.style, 'dashed');
  assert.equal(title.paragraphs[0].align, 'center');
  assert.equal(title.paragraphs[0].runs[0].text, 'Cálculo ');
  assert.equal(title.paragraphs[0].runs[0].bold, true);
  assert.equal(title.paragraphs[0].runs[0].size, 32);
  assert.equal(title.paragraphs[0].runs[0].font, 'Georgia');
  assert.equal(title.paragraphs[0].runs[1].italic, true);
  assert.equal(title.paragraphs[0].runs[1].underline, true);
  assert.equal(title.paragraphs[0].runs[1].strike, true);
  assert.equal(title.paragraphs[0].runs[1].background, '#ffff00');
  assert.equal(title.paragraphs[0].runs[1].link, 'https://example.com');

  const list = s1.elements[1];
  assert.equal(list.paragraphs[0].bullet.kind, 'bullet');
  assert.equal(list.paragraphs[1].bullet.kind, 'number');

  const img = s1.elements[2];
  assert.equal(img.type, 'image');
  assert.equal(img.alt, 'Diagrama');
  assert.equal(img.rot, 15);
  assert.ok(img.src.startsWith('data:image/png;base64,'));

  const s2 = out.slides[1];
  assert.equal(s2.background.type, 'gradient');
  assert.equal(s2.background.stops.length, 2);
  const tbl = s2.elements[0];
  assert.equal(tbl.type, 'table');
  assert.equal(tbl.rows.length, 2);
  assert.equal(tbl.rows[0].cells[0].shade, '#e2e8f0');
  assert.equal(tbl.rows[0].cells[0].paragraphs[0].runs[0].text, 'Conceito');
  assert.equal(tbl.rows[1].cells[0].colspan, 2);
  assert.equal(tbl.rows[1].cells[0].paragraphs[0].runs[0].text, 'Resumo geral');
});

test('extractText devolve o texto dos slides e notas na ordem', async () => {
  const file = path.join(tmp(), 'texto.pptx');
  await writePptx(file, {
    slideSize: { width: 960, height: 540 },
    slides: [
      { elements: [{ type: 'shape', x: 0, y: 0, w: 200, h: 50, paragraphs: [{ runs: [{ text: 'Primeiro slide' }] }] }], notes: 'Nota um' },
      { elements: [{ type: 'shape', x: 0, y: 0, w: 200, h: 50, paragraphs: [{ runs: [{ text: 'Segundo slide' }] }] }], notes: '' },
    ],
  });
  const text = await extractText(file);
  assert.match(text, /--- Slide 1 ---/);
  assert.match(text, /Primeiro slide/);
  assert.match(text, /Notas: Nota um/);
  assert.match(text, /--- Slide 2 ---/);
  assert.match(text, /Segundo slide/);
});

test('cópia de segurança do original antes da primeira gravação e recusa extensões inválidas', async () => {
  const dir = tmp();
  const backupDir = path.join(dir, 'backups');
  const file = path.join(dir, 'orig.pptx');
  await writePptx(path.join(dir, 'seed.pptx'), emptyModel());
  fs.copyFileSync(path.join(dir, 'seed.pptx'), file);

  await writePptx(file, {
    slideSize: { width: 960, height: 540 },
    slides: [{ elements: [{ type: 'shape', x: 10, y: 10, w: 200, h: 50, paragraphs: [{ runs: [{ text: 'Editado' }] }] }] }],
  }, { backupDir });
  const backups = fs.readdirSync(backupDir);
  assert.equal(backups.length, 1);
  assert.match(backups[0], /orig\.pptx$/);

  await assert.rejects(writePptx(path.join(dir, 'x.docx'), emptyModel()), /pptx/);
});

test('lê grupos e reporta avisos para transições e animações', async () => {
  const file = path.join(tmp(), 'avisos.pptx');
  await writePptx(file, emptyModel());
  const zip = await JSZip.loadAsync(fs.readFileSync(file));
  let s1 = await zip.file('ppt/slides/slide1.xml').async('string');
  s1 = s1.replace('</p:cSld>', `</p:cSld><p:transition/><p:timing/>`);
  zip.file('ppt/slides/slide1.xml', s1);
  fs.writeFileSync(file, await zip.generateAsync({ type: 'nodebuffer' }));

  const out = await read(file);
  assert.ok(out.warnings.includes('transições'));
  assert.ok(out.warnings.includes('animações'));
});

test('filetypes classifica .pptx e fontStack devolve fallback', () => {
  assert.deepEqual(kindOf('Aula 01.pptx'), { kind: 'pptx', icon: 'file-slides', lang: '' });
  assert.match(fontStack('Georgia'), /serif/);
  assert.match(fontStack('Calibri'), /sans-serif/);
});
