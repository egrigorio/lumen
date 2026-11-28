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

test('lê e preserva transições e animações em round-trip sem gerar avisos', async () => {
  const file = path.join(tmp(), 'avisos.pptx');
  await writePptx(file, emptyModel());
  const zip = await JSZip.loadAsync(fs.readFileSync(file));
  let s1 = await zip.file('ppt/slides/slide1.xml').async('string');
  s1 = s1.replace('</p:cSld>', `</p:cSld><p:transition spd="med"><p:fade/></p:transition><p:timing><p:tnLst/></p:timing>`);
  zip.file('ppt/slides/slide1.xml', s1);
  fs.writeFileSync(file, await zip.generateAsync({ type: 'nodebuffer' }));

  const out = await read(file);
  assert.ok(!out.warnings.includes('transições'));
  assert.ok(!out.warnings.includes('animações'));
  assert.equal(out.slides[0].transition?.kind, 'fade');
  assert.match(out.slides[0].transitionXml, /<p:transition/);
  assert.match(out.slides[0].timingXml, /<p:timing/);

  // Round-trip preservando <p:transition> e <p:timing>
  await writePptx(file, out);
  const out2 = await read(file);
  assert.equal(out2.slides[0].transition?.kind, 'fade');
  assert.match(out2.slides[0].timingXml, /<p:timing/);
});

test('filetypes classifica .pptx e fontStack devolve fallback', () => {
  assert.deepEqual(kindOf('Aula 01.pptx'), { kind: 'pptx', icon: 'file-slides', lang: '' });
  assert.match(fontStack('Georgia'), /serif/);
  assert.match(fontStack('Calibri'), /sans-serif/);
});

test('lê decorações de slideMaster/slideLayout e fontes embutidas no .pptx', async () => {
  const file = path.join(tmp(), 'master.pptx');
  await writePptx(file, emptyModel());
  const zip = await JSZip.loadAsync(fs.readFileSync(file));

  const master = (await zip.file('ppt/slideMasters/slideMaster1.xml').async('string')).replace(
    '<p:grpSpPr/>',
    `<p:grpSpPr/><p:sp>
      <p:nvSpPr><p:cNvPr id="99" name="Faixa"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
      <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="9144000" cy="457200"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="1E3A8A"/></a:solidFill></p:spPr>
    </p:sp>`,
  );
  zip.file('ppt/slideMasters/slideMaster1.xml', master);

  const layout = (await zip.file('ppt/slideLayouts/slideLayout1.xml').async('string')).replace(
    '<p:grpSpPr/>',
    `<p:grpSpPr/><p:sp>
      <p:nvSpPr><p:cNvPr id="88" name="Selo"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
      <p:spPr><a:xfrm><a:off x="95250" y="4572000"/><a:ext cx="1905000" cy="381000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>
      <p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>Lumen Edu</a:t></a:r></a:p></p:txBody>
    </p:sp>`,
  );
  zip.file('ppt/slideLayouts/slideLayout1.xml', layout);

  // Adiciona fonte embutida
  zip.file('ppt/fonts/font1.ttf', Buffer.from([1, 2, 3, 4]));
  const pres = (await zip.file('ppt/presentation.xml').async('string')).replace(
    '</p:presentation>',
    `<p:embeddedFontLst><p:embeddedFont><p:font typeface="Fira Sans"/><p:regular r:id="rId9"/></p:embeddedFont></p:embeddedFontLst></p:presentation>`,
  );
  zip.file('ppt/presentation.xml', pres);
  const presRels = (await zip.file('ppt/_rels/presentation.xml.rels').async('string')).replace(
    '</Relationships>',
    `<Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/font" Target="fonts/font1.ttf"/></Relationships>`,
  );
  zip.file('ppt/_rels/presentation.xml.rels', presRels);
  fs.writeFileSync(file, await zip.generateAsync({ type: 'nodebuffer' }));

  const out = await read(file);
  assert.equal(out.fonts.length, 1);
  assert.equal(out.fonts[0].family, 'Fira Sans');
  assert.equal(out.slides[0].decorations.length, 2);
  assert.equal(out.slides[0].decorations[0].fill.color, '#1e3a8a');
  assert.equal(out.slides[0].decorations[1].paragraphs[0].runs[0].text, 'Lumen Edu');

  // Round-trip preserva master, layout e fonte
  await writePptx(file, out);
  const out2 = await read(file);
  assert.equal(out2.fonts.length, 1);
  assert.equal(out2.slides[0].decorations.length, 2);
});

test('lê SmartArt, formas SVG/custGeom, sombras, gráficos, mídia e equações OMML e preserva em round-trip', async () => {
  const dir = tmp();
  const file = path.join(dir, 'rico.pptx');
  await writePptx(file, emptyModel());
  const zip = await JSZip.loadAsync(fs.readFileSync(file));

  zip.file('ppt/diagrams/data1.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><dgm:dataModel xmlns:dgm="http://schemas.openxmlformats.org/drawingml/2006/diagram"/>`);
  zip.file('ppt/diagrams/drawing1.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<dsp:drawing xmlns:dsp="http://schemas.microsoft.com/office/drawing/2008/diagram" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <dsp:spTree>
    <dsp:nvGrpSpPr><dsp:cNvPr id="1" name=""/><dsp:cNvGrpSpPr/></dsp:nvGrpSpPr>
    <dsp:grpSpPr/>
    <dsp:sp>
      <dsp:nvSpPr><dsp:cNvPr id="2" name="Etapa 1"/><dsp:cNvSpPr/><dsp:nvPr/></dsp:nvSpPr>
      <dsp:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1428750" cy="762000"/></a:xfrm><a:prstGeom prst="roundRect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="DBEAFE"/></a:solidFill></dsp:spPr>
      <dsp:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>Passo A</a:t></a:r></a:p></dsp:txBody>
    </dsp:sp>
  </dsp:spTree>
</dsp:drawing>`);

  zip.file('ppt/charts/chart1.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <c:chart>
    <c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>Notas da Turma</a:t></a:r></a:p></c:rich></c:tx></c:title>
    <c:plotArea>
      <c:barChart><c:barDir val="col"/>
        <c:ser>
          <c:tx><c:v>Média</c:v></c:tx>
          <c:cat><c:strRef><c:strCache><c:pt idx="0"><c:v>P1</c:v></c:pt><c:pt idx="1"><c:v>P2</c:v></c:pt></c:strCache></c:strRef></c:cat>
          <c:val><c:numRef><c:numCache><c:pt idx="0"><c:v>7.5</c:v></c:pt><c:pt idx="1"><c:v>8.5</c:v></c:pt></c:numCache></c:numRef></c:val>
        </c:ser>
      </c:barChart>
    </c:plotArea>
  </c:chart>
</c:chartSpace>`);

  zip.file('ppt/media/video1.mp4', Buffer.from([0, 0, 0, 24]));

  const slideXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:dgm="http://schemas.openxmlformats.org/drawingml/2006/diagram" xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:a14="http://schemas.microsoft.com/office/drawing/2010/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math">
  <p:cSld>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr/>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="2" name="Custom + OMML"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
        <p:spPr>
          <a:xfrm><a:off x="476250" y="381000"/><a:ext cx="1905000" cy="952500"/></a:xfrm>
          <a:custGeom><a:pathLst><a:path w="100" h="100"><a:moveTo><a:pt x="0" y="0"/></a:moveTo><a:lnTo><a:pt x="100" y="50"/></a:lnTo><a:lnTo><a:pt x="0" y="100"/></a:lnTo><a:close/></a:path></a:pathLst></a:custGeom>
          <a:solidFill><a:srgbClr val="FEF3C7"/></a:solidFill>
          <a:effectLst><a:outerShdw blurRad="38100" dist="28575" dir="2700000"><a:srgbClr val="000000"/></a:outerShdw></a:effectLst>
        </p:spPr>
        <p:txBody><a:bodyPr/><a:lstStyle/><a:p><mc:AlternateContent><mc:Choice Requires="a14"><a14:m><m:oMath><m:f><m:num><m:r><m:t>x</m:t></m:r></m:num><m:den><m:r><m:t>2</m:t></m:r></m:den></m:f></m:oMath></a14:m></mc:Choice></mc:AlternateContent></a:p></p:txBody>
      </p:sp>
      <p:graphicFrame>
        <p:nvGraphicFramePr><p:cNvPr id="3" name="SmartArt"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
        <p:xfrm><a:off x="476250" y="1524000"/><a:ext cx="2857500" cy="1428750"/></p:xfrm>
        <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/diagram"><dgm:relIds r:dm="rId2"/></a:graphicData></a:graphic>
      </p:graphicFrame>
      <p:graphicFrame>
        <p:nvGraphicFramePr><p:cNvPr id="4" name="Gráfico"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
        <p:xfrm><a:off x="3810000" y="381000"/><a:ext cx="3810000" cy="2857500"/></p:xfrm>
        <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart r:id="rId3"/></a:graphicData></a:graphic>
      </p:graphicFrame>
      <p:pic>
        <p:nvPicPr><p:cNvPr id="5" name="Aula.mp4"/><p:cNvPicPr/><p:nvPr><a:videoFile r:link="rId4"/></p:nvPr></p:nvPicPr>
        <p:blipFill><a:stretch><a:fillRect/></a:stretch></p:blipFill>
        <p:spPr><a:xfrm><a:off x="3810000" y="3429000"/><a:ext cx="1905000" cy="1143000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>
      </p:pic>
    </p:spTree>
  </p:cSld>
</p:sld>`;

  const relsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/diagramData" Target="../diagrams/data1.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="../charts/chart1.xml"/>
  <Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/video" Target="../media/video1.mp4"/>
</Relationships>`;

  zip.file('ppt/slides/slide1.xml', slideXml);
  zip.file('ppt/slides/_rels/slide1.xml.rels', relsXml);
  fs.writeFileSync(file, await zip.generateAsync({ type: 'nodebuffer' }));

  const out = await read(file);
  assert.equal(out.warnings.length, 0);
  const els = out.slides[0].elements;
  assert.equal(els.length, 4);

  assert.equal(els[0].shape, 'custom');
  assert.equal(els[0].customGeom.paths[0], 'M 0 0 L 100 50 L 0 100 Z');
  assert.ok(els[0].shadow);
  assert.equal(els[0].paragraphs[0].runs[0].type, 'math');
  assert.equal(els[0].paragraphs[0].runs[0].latex, '\\frac{x}{2}');

  assert.equal(els[1].type, 'smartart');
  assert.equal(els[1].shapes[0].paragraphs[0].runs[0].text, 'Passo A');

  assert.equal(els[2].type, 'chart');
  assert.equal(els[2].chart.title, 'Notas da Turma');
  assert.equal(els[2].chart.kind, 'column');
  assert.deepEqual(els[2].chart.categories, ['P1', 'P2']);
  assert.deepEqual(els[2].chart.series[0].values, [7.5, 8.5]);

  assert.equal(els[3].type, 'media');
  assert.equal(els[3].mediaKind, 'video');
  assert.equal(els[3].mediaPart, 'ppt/media/video1.mp4');

  // Testa salvamento em cópia via sourcePath, reposicionando e removendo elemento
  const copyFile = path.join(dir, 'rico (editado).pptx');
  out.slides[0].elements[2].x = 500; // move gráfico
  out.slides[0].elements.pop(); // remove vídeo
  await writePptx(copyFile, out, { sourcePath: file });

  const outCopy = await read(copyFile);
  assert.equal(outCopy.slides[0].elements.length, 3);
  assert.equal(outCopy.slides[0].elements[0].customGeom.paths[0], 'M 0 0 L 100 50 L 0 100 Z');
  assert.equal(outCopy.slides[0].elements[0].paragraphs[0].runs[0].latex, '\\frac{x}{2}');
  assert.equal(outCopy.slides[0].elements[1].type, 'smartart');
  assert.equal(outCopy.slides[0].elements[2].type, 'chart');
  assert.equal(outCopy.slides[0].elements[2].x, 500);
});

test('lê gráficos de barras horizontais, linhas e pizza', async () => {
  const file = path.join(tmp(), 'graficos.pptx');
  await writePptx(file, {
    slideSize: { width: 960, height: 540 },
    slides: [
      { elements: [], notes: '' },
      { elements: [], notes: '' },
      { elements: [], notes: '' },
    ],
  });
  const zip = await JSZip.loadAsync(fs.readFileSync(file));
  const mkChart = (body) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:plotArea>${body}</c:plotArea></c:chart></c:chartSpace>`;
  const mkSer = (name, cats, vals) => `<c:ser><c:tx><c:v>${name}</c:v></c:tx><c:cat><c:strRef><c:strCache>${cats.map((c, i) => `<c:pt idx="${i}"><c:v>${c}</c:v></c:pt>`).join('')}</c:strCache></c:strRef></c:cat><c:val><c:numRef><c:numCache>${vals.map((v, i) => `<c:pt idx="${i}"><c:v>${v}</c:v></c:pt>`).join('')}</c:numCache></c:numRef></c:val></c:ser>`;

  zip.file('ppt/charts/chart1.xml', mkChart(`<c:barChart><c:barDir val="bar"/>${mkSer('Horas', ['Seg', 'Ter'], [3, 5])}</c:barChart>`));
  zip.file('ppt/charts/chart2.xml', mkChart(`<c:lineChart>${mkSer('Evolução', ['Jan', 'Fev'], [10, 15])}</c:lineChart>`));
  zip.file('ppt/charts/chart3.xml', mkChart(`<c:pieChart>${mkSer('Divisão', ['A', 'B'], [40, 60])}</c:pieChart>`));

  for (let i = 1; i <= 3; i++) {
    zip.file(`ppt/slides/slide${i}.xml`, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart">
  <p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>
    <p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="2" name="G"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="0" y="0"/><a:ext cx="1905000" cy="1428750"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart r:id="rId2"/></a:graphicData></a:graphic></p:graphicFrame>
  </p:spTree></p:cSld>
</p:sld>`);
    zip.file(`ppt/slides/_rels/slide${i}.xml.rels`, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="../charts/chart${i}.xml"/>
</Relationships>`);
  }
  fs.writeFileSync(file, await zip.generateAsync({ type: 'nodebuffer' }));
  const out = await read(file);
  assert.equal(out.slides[0].elements[0].chart.kind, 'bar');
  assert.equal(out.slides[1].elements[0].chart.kind, 'line');
  assert.equal(out.slides[2].elements[0].chart.kind, 'pie');
});

test('resolve placeholders por idx (sem type) e ctrTitle/title priorizando o slideLayout sobre o slideMaster', async () => {
  const file = path.join(tmp(), 'placeholders.pptx');
  await writePptx(file, {
    slideSize: { width: 960, height: 540 },
    slides: [{ elements: [], notes: '' }],
  });
  const zip = await JSZip.loadAsync(fs.readFileSync(file));

  // Master tem title no topo (y=50px = 476250 EMU)
  zip.file('ppt/slideMasters/slideMaster1.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldMaster xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>
    <p:sp><p:nvSpPr><p:cNvPr id="2" name="Master Title"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
      <p:spPr><a:xfrm><a:off x="476250" y="476250"/><a:ext cx="7620000" cy="666750"/></a:xfrm></p:spPr></p:sp>
  </p:spTree></p:cSld>
  <p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>
  <p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst>
</p:sldMaster>`);

  // Layout tem ctrTitle mais abaixo (y=200px = 1905000 EMU) com anchor="b" e subTitle com idx="1" dentro de um grpSp (y=300px = 2857500 EMU) com anchor="ctr" no master
  zip.file('ppt/slideLayouts/slideLayout1.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldLayout xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" type="title">
  <p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>
    <p:sp><p:nvSpPr><p:cNvPr id="2" name="Layout Title"/><p:cNvSpPr/><p:nvPr><p:ph type="ctrTitle"/></p:nvPr></p:nvSpPr>
      <p:spPr><a:xfrm><a:off x="476250" y="1905000"/><a:ext cx="7620000" cy="762000"/></a:xfrm></p:spPr>
      <p:txBody><a:bodyPr anchor="b"/><a:lstStyle/><a:p/></p:txBody></p:sp>
    <p:grpSp><p:nvGrpSpPr><p:cNvPr id="3" name="Grp"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr><a:xfrm><a:off x="0" y="2857500"/><a:ext cx="7620000" cy="952500"/><a:chOff x="0" y="0"/><a:chExt cx="7620000" cy="952500"/></a:xfrm></p:grpSpPr>
      <p:sp><p:nvSpPr><p:cNvPr id="4" name="Subtitle"/><p:cNvSpPr/><p:nvPr><p:ph type="subTitle" idx="1"/></p:nvPr></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="476250" y="0"/><a:ext cx="7620000" cy="476250"/></a:xfrm></p:spPr>
        <p:txBody><a:bodyPr anchor="ctr"/><a:lstStyle/><a:p/></p:txBody></p:sp>
    </p:grpSp>
  </p:spTree></p:cSld>
</p:sldLayout>`);

  // Slide usa type="title" (diferente de ctrTitle) e idx="1" sem type, ambos com <a:bodyPr/> vazio
  zip.file('ppt/slides/slide1.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>
    <p:sp><p:nvSpPr><p:cNvPr id="2" name="Title 1"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
      <p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>Labwork 6</a:t></a:r></a:p></p:txBody></p:sp>
    <p:sp><p:nvSpPr><p:cNvPr id="3" name="Sub 1"/><p:cNvSpPr/><p:nvPr><p:ph idx="1"/></p:nvPr></p:nvSpPr>
      <p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>Presenting Phishing</a:t></a:r></a:p></p:txBody></p:sp>
  </p:spTree></p:cSld>
</p:sld>`);

  fs.writeFileSync(file, await zip.generateAsync({ type: 'nodebuffer' }));
  const out = await read(file);
  const els = out.slides[0].elements;
  assert.equal(els.length, 2);
  assert.equal(els[0].y, 200);
  assert.equal(els[0].valign, 'bottom');
  assert.equal(els[1].y, 300);
  assert.equal(els[1].valign, 'middle');
});
