import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { ommlToLatex, serializeXml, ensureMathNs } from '../renderer/js/lib/omml.js';

const require = createRequire(import.meta.url);
const { DOMParser } = require('@xmldom/xmldom');
const katex = require('katex');

const NS = 'xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math" xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const parse = (inner) => new DOMParser().parseFromString(`<root ${NS}>${inner}</root>`, 'application/xml').documentElement.firstChild;

test('converte frações (bar, lin e noBar)', () => {
  assert.equal(ommlToLatex(parse('<m:oMath><m:f><m:num><m:r><m:t>a</m:t></m:r></m:num><m:den><m:r><m:t>b</m:t></m:r></m:den></m:f></m:oMath>')), '\\frac{a}{b}');
  assert.equal(ommlToLatex(parse('<m:oMath><m:f><m:fPr><m:type m:val="lin"/></m:fPr><m:num><m:r><m:t>x</m:t></m:r></m:num><m:den><m:r><m:t>y</m:t></m:r></m:den></m:f></m:oMath>')), 'x / y');
  assert.equal(ommlToLatex(parse('<m:oMath><m:f><m:fPr><m:type m:val="noBar"/></m:fPr><m:num><m:r><m:t>n</m:t></m:r></m:num><m:den><m:r><m:t>k</m:t></m:r></m:den></m:f></m:oMath>')), '{n \\atop k}');
});

test('converte raízes com e sem grau', () => {
  assert.equal(ommlToLatex(parse('<m:oMath><m:rad><m:radPr><m:degHide m:val="1"/></m:radPr><m:deg/><m:e><m:r><m:t>x</m:t></m:r></m:e></m:rad></m:oMath>')), '\\sqrt{x}');
  assert.equal(ommlToLatex(parse('<m:oMath><m:rad><m:deg><m:r><m:t>3</m:t></m:r></m:deg><m:e><m:r><m:t>27</m:t></m:r></m:e></m:rad></m:oMath>')), '\\sqrt[3]{27}');
});

test('converte subscrito, sobrescrito e pré-escrito', () => {
  assert.equal(ommlToLatex(parse('<m:oMath><m:sSub><m:e><m:r><m:t>a</m:t></m:r></m:e><m:sub><m:r><m:t>i</m:t></m:r></m:sub></m:sSub></m:oMath>')), '{a}_{i}');
  assert.equal(ommlToLatex(parse('<m:oMath><m:sSup><m:e><m:r><m:t>x</m:t></m:r></m:e><m:sup><m:r><m:t>2</m:t></m:r></m:sup></m:sSup></m:oMath>')), '{x}^{2}');
  assert.equal(ommlToLatex(parse('<m:oMath><m:sSubSup><m:e><m:r><m:t>x</m:t></m:r></m:e><m:sub><m:r><m:t>i</m:t></m:r></m:sub><m:sup><m:r><m:t>n</m:t></m:r></m:sup></m:sSubSup></m:oMath>')), '{x}_{i}^{n}');
  assert.equal(ommlToLatex(parse('<m:oMath><m:sPre><m:sub><m:r><m:t>n</m:t></m:r></m:sub><m:sup><m:r><m:t>k</m:t></m:r></m:sup><m:e><m:r><m:t>C</m:t></m:r></m:e></m:sPre></m:oMath>')), '{}_{n}^{k}{C}');
});

test('converte somatórios, integrais e operadores n-ários', () => {
  const sum = parse('<m:oMath><m:nary><m:naryPr><m:chr m:val="∑"/></m:naryPr><m:sub><m:r><m:t>i=1</m:t></m:r></m:sub><m:sup><m:r><m:t>n</m:t></m:r></m:sup><m:e><m:r><m:t>i</m:t></m:r></m:e></m:nary></m:oMath>');
  assert.equal(ommlToLatex(sum), '\\sum_{i=1}^{n} i');
  const intg = parse('<m:oMath><m:nary><m:sub><m:r><m:t>0</m:t></m:r></m:sub><m:sup><m:r><m:t>∞</m:t></m:r></m:sup><m:e><m:r><m:t>f(x)dx</m:t></m:r></m:e></m:nary></m:oMath>');
  assert.equal(ommlToLatex(intg), '\\int_{0}^{\\infty} f(x)dx');
});

test('converte delimitadores, matrizes, acentos, barras, funções e limites', () => {
  const delims = parse('<m:oMath><m:d><m:dPr><m:begChr m:val="{"/><m:endChr m:val=""/></m:dPr><m:e><m:r><m:t>x∈ℝ</m:t></m:r></m:e></m:d></m:oMath>');
  assert.equal(ommlToLatex(delims), '\\left\\{ x\\in ℝ \\right.');

  const mat = parse('<m:oMath><m:m><m:mr><m:e><m:r><m:t>1</m:t></m:r></m:e><m:e><m:r><m:t>0</m:t></m:r></m:e></m:mr><m:mr><m:e><m:r><m:t>0</m:t></m:r></m:e><m:e><m:r><m:t>1</m:t></m:r></m:e></m:mr></m:m></m:oMath>');
  assert.equal(ommlToLatex(mat), '\\begin{matrix}1 & 0 \\\\ 0 & 1\\end{matrix}');

  const acc = parse('<m:oMath><m:acc><m:accPr><m:chr m:val="\u20d7"/></m:accPr><m:e><m:r><m:t>v</m:t></m:r></m:e></m:acc></m:oMath>');
  assert.equal(ommlToLatex(acc), '\\vec{v}');

  const barTop = parse('<m:oMath><m:bar><m:e><m:r><m:t>z</m:t></m:r></m:e></m:bar></m:oMath>');
  const barBot = parse('<m:oMath><m:bar><m:barPr><m:pos m:val="bot"/></m:barPr><m:e><m:r><m:t>z</m:t></m:r></m:e></m:bar></m:oMath>');
  assert.equal(ommlToLatex(barTop), '\\overline{z}');
  assert.equal(ommlToLatex(barBot), '\\underline{z}');

  const fn = parse('<m:oMath><m:func><m:fName><m:r><m:rPr><m:sty m:val="p"/></m:rPr><m:t>sin</m:t></m:r></m:fName><m:e><m:r><m:t>θ</m:t></m:r></m:e></m:func></m:oMath>');
  assert.equal(ommlToLatex(fn), '\\sin θ');

  const lim = parse('<m:oMath><m:limLow><m:e><m:r><m:rPr><m:sty m:val="p"/></m:rPr><m:t>lim</m:t></m:r></m:e><m:lim><m:r><m:t>x→0</m:t></m:r></m:lim></m:limLow></m:oMath>');
  assert.equal(ommlToLatex(lim), '\\underset{x\\to 0}{\\mathrm{lim}}');

  const eq = parse('<m:oMathPara><m:oMath><m:eqArr><m:e><m:r><m:t>a=1</m:t></m:r></m:e><m:e><m:r><m:t>b=2</m:t></m:r></m:e></m:eqArr></m:oMath></m:oMathPara>');
  assert.equal(ommlToLatex(eq), '\\begin{aligned}a=1 \\\\ b=2\\end{aligned}');
});

test('estilos de run (rPr) e renderização sem erros no KaTeX', () => {
  const math = parse('<m:oMath><m:r><m:rPr><m:scr m:val="double-struck"/></m:rPr><m:t>R</m:t></m:r><m:r><m:t>≠</m:t></m:r><m:r><m:rPr><m:sty m:val="b"/></m:rPr><m:t>0</m:t></m:r></m:oMath>');
  const tex = ommlToLatex(math);
  assert.equal(tex, '\\mathbb{R}\\ne \\mathbf{0}');
  const html = katex.renderToString(tex, { throwOnError: true });
  assert.match(html, /class="katex"/);
});

test('serializeXml e ensureMathNs preservam OMML válido para reinserção', () => {
  const node = parse('<m:oMath><m:r><m:t>a×b</m:t></m:r></m:oMath>');
  const xml = ensureMathNs(serializeXml(node));
  assert.match(xml, /^<m:oMath xmlns:m="http:\/\/schemas\.openxmlformats\.org\/officeDocument\/2006\/math">/);
  assert.match(xml, /<m:t>a×b<\/m:t>/);
  const reparsed = new DOMParser().parseFromString(xml, 'application/xml').documentElement;
  assert.equal(ommlToLatex(reparsed), 'a\\times b');
});
