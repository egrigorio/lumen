import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { docxToHtml, fontStack, deobfuscateFont } from '../renderer/js/lib/docx-read.js';
import { nodeIo } from './docx-io.mjs';

const require = createRequire(import.meta.url);
const { writeDocx } = require('../main/docx.js');
const d = require('docx');
const JSZip = require('jszip');

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-docx-'));
const read = async (file) => docxToHtml(await nodeIo(file));

test('ida e volta: estilos, listas, tabela, imagem, link e página', async () => {
  const file = path.join(tmp(), 'a.docx');
  const model = {
    page: { width: 793.33, height: 1122.67, top: 96, right: 72, bottom: 96, left: 72 },
    base: { font: 'Georgia', size: 12 },
    blocks: [
      { type: 'paragraph', style: 'h1', before: 24, after: 6, runs: [{ text: 'Capítulo 1', font: 'Play', size: 20, color: '#0f4761', bold: false }] },
      { type: 'paragraph', align: 'center', line: { multiple: 1.5 }, runs: [
        { text: 'negrito', bold: true }, { text: ' e ' }, { text: 'itálico', italic: true },
        { text: ' cor', color: '#cc0000' }, { text: ' grande', size: 18, font: 'Verdana' },
        { text: ' realce', background: '#ffff00' }, { text: ' fundo', background: '#d9ead3' }, { text: ' tachado', underline: true, strike: true },
      ] },
      { type: 'paragraph', indent: 48, runs: [{ text: 'recuado' }, { type: 'break' }, { text: 'linha 2' }] },
      { type: 'paragraph', list: { kind: 'bullet', level: 0, id: 1 }, runs: [{ text: 'item A' }] },
      { type: 'paragraph', list: { kind: 'bullet', level: 1, id: 1 }, runs: [{ text: 'item A.1' }] },
      { type: 'paragraph', list: { kind: 'number', level: 0, id: 2, format: 'lower-alpha' }, runs: [{ text: 'passo 1' }] },
      { type: 'paragraph', list: { kind: 'number', level: 0, id: 2, format: 'lower-alpha' }, runs: [{ text: 'passo 2' }] },
      { type: 'table', columns: [100, 500], margins: { top: 0, right: 7.2, bottom: 0, left: 7.2 }, rows: [
        { cells: [
          { blocks: [{ type: 'paragraph', runs: [{ text: 'c1' }] }], shade: '#eeeeee', borders: { top: { width: 1, color: '#000000', style: 'solid' }, right: null, bottom: null, left: null } },
          { blocks: [{ type: 'paragraph', runs: [{ text: 'c2' }] }] },
        ] },
      ] },
      { type: 'paragraph', runs: [{ text: 'site', link: 'https://example.com' }, { type: 'image', data: PNG, mime: 'image/png', width: 10, height: 10 }] },
    ],
  };
  await writeDocx(file, model);
  const { html, page, base } = await read(file);
  assert.deepEqual([Math.round(page.width), Math.round(page.height), page.left, page.right], [793, 1123, 72, 72]);
  assert.equal(base.font, 'Georgia');
  assert.equal(base.size, 12);
  assert.match(html, /<h1 style="padding-top:24px;padding-bottom:6px;[^"]*font-family:'Georgia'/);
  assert.match(html, /<span style="font-family:'Play'[^"]*font-size:20pt;color:#0f4761">Capítulo 1<\/span>/);
  assert.match(html, /<p style="text-align:center;line-height:1\.725/);
  assert.match(html, /<span style="font-weight:700">negrito<\/span>/);
  assert.match(html, /<span style="font-style:italic">itálico<\/span>/);
  assert.match(html, /color:#cc0000/);
  assert.match(html, /font-family:'Verdana'[^"]*;font-size:18pt/);
  assert.match(html, /background-color:#ffff00">\s?realce/);
  assert.match(html, /background-color:#d9ead3/);
  assert.match(html, /<s><u> tachado<\/u><\/s>/);
  assert.match(html, /margin-left:48px/);
  assert.match(html, /recuado<br>linha 2/);
  assert.match(html, /<ul style="list-style-type:"● "[^>]*><li[^>]*>item A<ul[^>]*><li[^>]*>item A\.1<\/li><\/ul><\/li><\/ul>/);
  assert.match(html, /<ol style="list-style-type:lower-alpha[^>]*><li[^>]*>passo 1<\/li><li[^>]*>passo 2<\/li><\/ol>/);
  assert.match(html, /<colgroup><col style="width:100px"><col style="width:500px"><\/colgroup>/);
  assert.match(html, /border-top:1px solid #000000;border-right:none;border-bottom:none;border-left:none;padding:0px 7.2px 0px 7.2px;background-color:#eeeeee/);
  assert.match(html, /<a href="https:\/\/example.com">/);
  assert.match(html, /<img src="data:image\/png;base64,[^"]+" width="10" height="10"/);
});

test('resolve estilos como o Word: padrões, basedOn, tema e formatação direta', async () => {
  const file = path.join(tmp(), 'estilos.docx');
  const doc = new d.Document({
    styles: {
      default: { document: { run: { font: 'Aptos', size: 24 } } },
      paragraphStyles: [
        { id: 'Heading1', name: 'heading 1', basedOn: 'Normal', run: { font: 'Play', size: 40, color: '0F4761' }, paragraph: { spacing: { before: 360, after: 80 } } },
        { id: 'Aviso', name: 'Aviso', basedOn: 'Normal', run: { italics: true, color: '7F7F7F' } },
        { id: 'AvisoForte', name: 'Aviso forte', basedOn: 'Aviso', run: { bold: true } },
      ],
    },
    numbering: { config: [{ reference: 'n', levels: [{ level: 0, format: d.LevelFormat.UPPER_ROMAN, text: '%1.', start: 3 }] }] },
    sections: [{
      properties: { page: { size: { width: 11900, height: 16840 } } },
      children: [
        new d.Paragraph({ heading: d.HeadingLevel.HEADING_1, children: [new d.TextRun('Título')] }),
        new d.Paragraph({ style: 'AvisoForte', children: [new d.TextRun('herdado'), new d.TextRun({ text: ' direto', color: 'FF0000', italics: false })] }),
        new d.Paragraph({ text: 'três', numbering: { reference: 'n', level: 0 } }),
        new d.Paragraph('meio'),
        new d.Paragraph({ text: 'quatro', numbering: { reference: 'n', level: 0 } }),
      ],
    }],
  });
  fs.writeFileSync(file, await d.Packer.toBuffer(doc));
  const { html, page, base } = await read(file);
  assert.equal(Math.round(page.width), 793);
  assert.equal(base.font, 'Aptos');
  assert.equal(base.size, 12);
  assert.match(html, /<h1 style="padding-top:24px;padding-bottom:5.33px;font-family:'Play'[^"]*;font-size:20pt;color:#0f4761;font-weight:400">Título<\/h1>/);
  assert.match(html, /<p style="font-family:'Aptos'[^"]*;font-size:12pt;color:#7f7f7f;font-weight:700;font-style:italic">herdado<span style="color:#ff0000;font-style:normal"> direto<\/span><\/p>/);
  // A numeração continua depois de um parágrafo comum (III, depois IV).
  assert.match(html, /<ol style="list-style-type:upper-roman[^"]*" start="3"><li[^>]*>três<\/li><\/ol><p[^>]*>meio<\/p><ol style="list-style-type:upper-roman[^"]*" start="4">/);
});

test('cópia de segurança do original antes da primeira gravação', async () => {
  const dir = tmp();
  const file = path.join(dir, 'orig.docx');
  await writeDocx(path.join(dir, 'seed.docx'), { blocks: [{ type: 'paragraph', runs: [{ text: 'original' }] }] });
  fs.copyFileSync(path.join(dir, 'seed.docx'), file);
  await writeDocx(file, { blocks: [{ type: 'paragraph', runs: [{ text: 'novo' }] }] }, { backupDir: path.join(dir, 'bk') });
  await writeDocx(file, { blocks: [{ type: 'paragraph', runs: [{ text: 'mais novo' }] }] }, { backupDir: path.join(dir, 'bk') });
  const backups = fs.readdirSync(path.join(dir, 'bk'));
  assert.equal(backups.length, 1);
  assert.match((await read(path.join(dir, 'bk', backups[0]))).html, /original/);
  assert.match((await read(file)).html, /mais novo/);
});

test('recusa extensões que não são .docx', async () => {
  await assert.rejects(writeDocx(path.join(os.tmpdir(), 'x.md'), { blocks: [] }), /docx/);
});

test('pilha de fontes e fontes ofuscadas', () => {
  assert.equal(fontStack('Aptos'), '"Aptos", Arial, Helvetica, sans-serif');
  assert.equal(fontStack('Times New Roman'), '"Times New Roman", "Times New Roman", serif');
  assert.equal(fontStack('Courier New'), '"Courier New", "Courier New", monospace');
  const bytes = new Uint8Array(40).fill(7);
  const key = '{00112233-4455-6677-8899-AABBCCDDEEFF}';
  assert.deepEqual([...deobfuscateFont(deobfuscateFont(bytes, key), key)], [...bytes]);
  assert.equal(deobfuscateFont(bytes, key)[0], 7 ^ 0xff);
});

test('fontes embutidas continuam no arquivo depois de salvar', async () => {
  const file = path.join(tmp(), 'fonte.docx');
  const data = Buffer.from(Array.from({ length: 64 }, (_, i) => i));
  const doc = new d.Document({ fonts: [{ name: 'Play', data }], sections: [{ children: [new d.Paragraph('x')] }] });
  fs.writeFileSync(file, await d.Packer.toBuffer(doc));
  await writeDocx(file, { blocks: [{ type: 'paragraph', runs: [{ text: 'y', font: 'Play' }] }] });
  await writeDocx(file, { blocks: [{ type: 'paragraph', runs: [{ text: 'z', font: 'Play' }] }] });
  const io = await nodeIo(file);
  const { fonts } = await docxToHtml(io);
  assert.equal(fonts.length, 1);
  assert.equal(fonts[0].family, 'Play');
  const bytes = await JSZip.loadAsync(fs.readFileSync(file)).then((z) => z.file(fonts[0].part).async('uint8array'));
  assert.deepEqual([...deobfuscateFont(bytes, fonts[0].key)], [...data]);
});

test('ida e volta: cabeçalho, rodapé, notas de rodapé, comentários e imagem redimensionada', async () => {
  const file = path.join(tmp(), 'completo.docx');
  const model = {
    header: { blocks: [{ type: 'paragraph', runs: [{ text: 'Cálculo III — Lista 2' }] }] },
    footer: { blocks: [{ type: 'paragraph', align: 'right', runs: [{ text: 'Universidade Federal' }] }] },
    footnotes: [{ id: '1', blocks: [{ type: 'paragraph', runs: [{ text: 'Conforme teorema de Stokes.' }] }] }],
    comments: [{ id: '0', author: 'Prof. Ana', date: '2026-03-10T12:00:00.000Z', text: 'Revisar o sinal aqui.' }],
    blocks: [
      {
        type: 'paragraph',
        runs: [
          { type: 'commentStart', id: '0' },
          { text: 'Fluxo do campo' },
          { type: 'commentEnd', id: '0' },
          { type: 'commentRef', id: '0' },
          { type: 'footnoteRef', id: '1' },
        ],
      },
      { type: 'paragraph', runs: [{ type: 'image', data: PNG, mime: 'image/png', width: 240, height: 120 }] },
    ],
  };
  await writeDocx(file, model);
  const res = await read(file);

  assert.ok(res.header?.html);
  assert.match(res.header.html, /Cálculo III — Lista 2/);
  assert.ok(res.footer?.html);
  assert.match(res.footer.html, /Universidade Federal/);
  assert.equal(res.footnotes.length, 1);
  assert.equal(res.footnotes[0].id, '1');
  assert.match(res.footnotes[0].html, /Conforme teorema de Stokes\./);
  assert.equal(res.comments.length, 1);
  assert.equal(res.comments[0].author, 'Prof. Ana');
  assert.equal(res.comments[0].text, 'Revisar o sinal aqui.');
  assert.match(res.html, /class="docx-comment-hl" data-comment-id="0"[^>]*>Fluxo do campo<\/span>/);
  assert.match(res.html, /class="docx-comment-ref" data-comment-id="0"/);
  assert.match(res.html, /class="docx-fn-ref" data-fn-id="1"[^>]*>1<\/sup>/);
  assert.match(res.html, /width="240" height="120"/);
  assert.equal(res.warnings.length, 0);
});

test('lê estilos condicionais de tabela (tblStylePr: firstRow, band1Horz, band2Horz, firstCol)', async () => {
  const file = path.join(tmp(), 'tblstyle.docx');
  const doc = new d.Document({ sections: [{ children: [new d.Paragraph('x')] }] });
  const buf = await d.Packer.toBuffer(doc);
  const zip = await JSZip.loadAsync(buf);

  const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
  <w:style w:type="table" w:styleId="GradeAzul">
    <w:name w:val="GradeAzul"/>
    <w:tblPr>
      <w:tblBorders>
        <w:top w:val="single" w:sz="4" w:color="CBD5E1"/>
        <w:bottom w:val="single" w:sz="4" w:color="CBD5E1"/>
        <w:insideH w:val="single" w:sz="4" w:color="CBD5E1"/>
        <w:insideV w:val="single" w:sz="4" w:color="CBD5E1"/>
      </w:tblBorders>
    </w:tblPr>
    <w:tblStylePr w:type="firstRow">
      <w:rPr><w:b/><w:color w:val="FFFFFF"/></w:rPr>
      <w:tcPr><w:shd w:val="clear" w:fill="1E40AF"/></w:tcPr>
    </w:tblStylePr>
    <w:tblStylePr w:type="band1Horz">
      <w:tcPr><w:shd w:val="clear" w:fill="EFF6FF"/></w:tcPr>
    </w:tblStylePr>
    <w:tblStylePr w:type="band2Horz">
      <w:tcPr><w:shd w:val="clear" w:fill="FFFFFF"/></w:tcPr>
    </w:tblStylePr>
    <w:tblStylePr w:type="firstCol">
      <w:rPr><w:b/></w:rPr>
      <w:tcPr><w:shd w:val="clear" w:fill="DBEAFE"/></w:tcPr>
    </w:tblStylePr>
  </w:style>
</w:styles>`;

  const docXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:tbl>
      <w:tblPr>
        <w:tblStyle w:val="GradeAzul"/>
        <w:tblLook w:firstRow="1" w:firstColumn="1" w:noHBand="0" w:noVBand="1"/>
      </w:tblPr>
      <w:tblGrid><w:gridCol w:w="2400"/><w:gridCol w:w="2400"/></w:tblGrid>
      <w:tr><w:tc><w:p><w:r><w:t>Cabeçalho</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Valor</w:t></w:r></w:p></w:tc></w:tr>
      <w:tr><w:tc><w:p><w:r><w:t>Col1</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Banda 1</w:t></w:r></w:p></w:tc></w:tr>
      <w:tr><w:tc><w:p><w:r><w:t>Col1b</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Banda 2</w:t></w:r></w:p></w:tc></w:tr>
    </w:tbl>
    <w:sectPr/>
  </w:body>
</w:document>`;

  zip.file('word/styles.xml', stylesXml);
  zip.file('word/document.xml', docXml);
  fs.writeFileSync(file, await zip.generateAsync({ type: 'nodebuffer' }));

  const { html } = await read(file);
  assert.match(html, /background-color:#1e40af[^>]*><p[^>]*color:#ffffff;font-weight:700[^>]*>Cabeçalho<\/p>/);
  assert.match(html, /background-color:#dbeafe[^>]*><p[^>]*font-weight:700[^>]*>Col1<\/p>/);
  assert.match(html, /background-color:#eff6ff[^>]*><p[^>]*>Banda 1<\/p>/);
  assert.match(html, /background-color:#ffffff[^>]*><p[^>]*>Banda 2<\/p>/);
});

test('lê caixas de texto (txbxContent) sem duplicar AlternateContent e preserva no round-trip', async () => {
  const file = path.join(tmp(), 'textbox.docx');
  const doc = new d.Document({ sections: [{ children: [new d.Paragraph('base')] }] });
  const zip = await JSZip.loadAsync(await d.Packer.toBuffer(doc));

  const docXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
  xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"
  xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"
  xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
  xmlns:v="urn:schemas-microsoft-com:vml">
  <w:body>
    <w:p>
      <w:r>
        <mc:AlternateContent>
          <mc:Choice Requires="wps">
            <w:drawing>
              <wps:wsp>
                <wps:spPr><a:solidFill><a:srgbClr val="EFF6FF"/></a:solidFill></wps:spPr>
                <wps:txbx><w:txbxContent><w:p><w:r><w:t>Observação importante</w:t></w:r></w:p></w:txbxContent></wps:txbx>
              </wps:wsp>
            </w:drawing>
          </mc:Choice>
          <mc:Fallback>
            <w:pict><v:shape><v:textbox><w:txbxContent><w:p><w:r><w:t>Duplicado VML</w:t></w:r></w:p></w:txbxContent></v:textbox></v:shape></w:pict>
          </mc:Fallback>
        </mc:AlternateContent>
      </w:r>
    </w:p>
    <w:sectPr/>
  </w:body>
</w:document>`;

  zip.file('word/document.xml', docXml);
  fs.writeFileSync(file, await zip.generateAsync({ type: 'nodebuffer' }));

  const res = await read(file);
  assert.match(res.html, /<div class="docx-textbox"[^>]*background-color:#eff6ff[^>]*><p[^>]*>Observação importante<\/p><\/div>/);
  assert.doesNotMatch(res.html, /Duplicado VML/);
  assert.ok(!res.warnings.includes('caixas de texto'));

  const outFile = path.join(tmp(), 'textbox-rt.docx');
  await writeDocx(outFile, {
    blocks: [{ type: 'textbox', blocks: [{ type: 'paragraph', runs: [{ text: 'Observação importante' }] }] }],
  });
  const rt = await read(outFile);
  assert.match(rt.html, /Observação importante/);
});

test('lê e preserva equações OMML no .docx (ida e volta)', async () => {
  const file = path.join(tmp(), 'omml.docx');
  const omml = '<m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><m:f><m:num><m:r><m:t>1</m:t></m:r></m:num><m:den><m:r><m:t>2</m:t></m:r></m:den></m:f></m:oMath>';
  await writeDocx(file, {
    blocks: [{ type: 'paragraph', runs: [{ text: 'Metade: ' }, { type: 'math', latex: '\\frac{1}{2}', omml, display: false }] }],
  });
  const res = await read(file);
  assert.match(res.html, /class="docx-math"/);
  assert.match(res.html, /data-latex="\\frac\{1\}\{2\}"/);
  assert.match(res.html, /data-omml="[^"]*&lt;m:oMath/);
});
