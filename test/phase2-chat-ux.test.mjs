import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

import {
  MAX_CHAT_IMAGES,
  CHAT_IMAGE_ACCEPT,
  VIZ_CSP,
  isAcceptedImageMime,
  isAcceptedImageFile,
  isHeicImage,
  parseDataUrl,
  toAgentImagePayload,
  truncateHistoryAt,
  detectModelBrand,
  modelBrandSvg,
  findEffortConfig,
  classifyVizBlock,
  buildVizSrcdoc,
} from '../renderer/js/lib/chat-rich.js';

const require = createRequire(import.meta.url);
const { AgentHost } = require('../main/agent.js');
const { convertHeicToJpeg } = require('../main/heic.js');
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

test('chat-rich: sandbox classifica blocos SVG e HTML visualizáveis e injeta CSP estrita no srcdoc', () => {
  assert.equal(classifyVizBlock('svg', '<svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="40"/></svg>'), 'svg');
  assert.equal(classifyVizBlock('svg', 'texto sem tag svg'), null);
  assert.equal(classifyVizBlock('html', '<span>oi</span>'), null);
  assert.equal(classifyVizBlock('html', '<div id="app"></div><script>document.getElementById("app").textContent="ok"</script>'), 'html');
  assert.equal(classifyVizBlock('html-interactive', '<button onclick="alert(1)">Testar</button>'), 'html');
  assert.equal(classifyVizBlock('javascript', 'console.log(1)'), null);

  const svgDoc = buildVizSrcdoc('svg', '<svg><rect width="10" height="10"/></svg>');
  assert.ok(svgDoc.includes(`content="${VIZ_CSP}"`));
  assert.ok(svgDoc.includes('color-scheme: light dark'));
  assert.ok(svgDoc.includes('class="viz-svg"'));

  const htmlFull = buildVizSrcdoc('html', '<!doctype html><html><head><title>Sim</title></head><body><canvas></canvas></body></html>');
  assert.ok(htmlFull.includes(`content="${VIZ_CSP}"`));
  assert.ok(htmlFull.includes('<canvas></canvas>'));

  const htmlFrag = buildVizSrcdoc('html', '<style>body{color:red}</style><div>OK</div>');
  assert.ok(htmlFrag.includes(`content="${VIZ_CSP}"`));
  assert.ok(htmlFrag.includes('<div>OK</div>'));
});

test('chat-rich: truncateHistoryAt descarta a mensagem editada e todas as posteriores sem mutar o array original', () => {
  const original = [
    { role: 'user', text: 'M0' },
    { role: 'bot', text: 'R0' },
    { role: 'user', text: 'M1' },
    { role: 'bot', text: 'R1' },
  ];
  const cut = truncateHistoryAt(original, 2);
  assert.deepEqual(cut, [
    { role: 'user', text: 'M0' },
    { role: 'bot', text: 'R0' },
  ]);
  assert.equal(original.length, 4);
  assert.deepEqual(truncateHistoryAt(original, 0), []);
  assert.deepEqual(truncateHistoryAt(original, -1), original);
});

test('chat-rich: valida MIMEs de imagem, limite de 4 imagens e extrai payload base64', () => {
  assert.equal(MAX_CHAT_IMAGES, 4);
  assert.equal(isAcceptedImageMime('image/png'), true);
  assert.equal(isAcceptedImageMime('image/jpeg'), true);
  assert.equal(isAcceptedImageMime('image/webp'), true);
  assert.equal(isAcceptedImageMime('image/gif'), true);
  assert.equal(isAcceptedImageMime('image/heic'), true);
  assert.equal(isAcceptedImageMime('image/heif'), true);
  assert.equal(isAcceptedImageMime('image/heic-sequence'), true);
  assert.equal(isAcceptedImageMime('application/pdf'), false);
  assert.equal(isAcceptedImageMime('image/svg+xml'), false);

  assert.ok(CHAT_IMAGE_ACCEPT.includes('image/heic'));
  assert.ok(CHAT_IMAGE_ACCEPT.includes('.heic'));
  assert.ok(CHAT_IMAGE_ACCEPT.includes('.heif'));

  assert.equal(isHeicImage({ name: 'IMG_1234.HEIC', type: '' }), true);
  assert.equal(isHeicImage({ name: 'foto.heif', type: 'application/octet-stream' }), true);
  assert.equal(isHeicImage({ name: 'foto', type: 'image/heic' }), true);
  assert.equal(isHeicImage({ name: 'foto.png', type: 'image/png' }), false);

  assert.equal(isAcceptedImageFile({ name: 'IMG_1234.HEIC', type: '' }), true);
  assert.equal(isAcceptedImageFile({ name: 'IMG_1234.heic', type: 'application/octet-stream' }), true);
  assert.equal(isAcceptedImageFile({ name: 'IMG_1234.heif', type: 'image/heif' }), true);
  assert.equal(isAcceptedImageFile({ name: 'diagrama.png', type: '' }), true);
  assert.equal(isAcceptedImageFile({ name: 'doc.pdf', type: 'application/pdf' }), false);
  assert.equal(isAcceptedImageFile({ name: 'vetor.svg', type: 'image/svg+xml' }), false);
  assert.equal(isAcceptedImageFile({ name: 'notas.txt', type: '' }), false);

  const dataUrl = 'data:image/png;base64,iVBORw0KGgo=';
  assert.deepEqual(parseDataUrl(dataUrl), { mimeType: 'image/png', data: 'iVBORw0KGgo=' });
  assert.deepEqual(toAgentImagePayload({ dataUrl }), { mimeType: 'image/png', data: 'iVBORw0KGgo=' });
  assert.deepEqual(toAgentImagePayload({ data: 'QUJD', mimeType: 'image/webp' }), { mimeType: 'image/webp', data: 'QUJD' });
  assert.equal(toAgentImagePayload({ dataUrl: 'invalid' }), null);
});

test('chat-rich: detectModelBrand, modelBrandSvg e findEffortConfig funcionam dinamicamente', () => {
  assert.equal(detectModelBrand('claude-sonnet-4-6', 'Claude Sonnet 4.6', 'agy'), 'claude');
  assert.equal(detectModelBrand('gemini-3.8-flash', 'Gemini 3.8 Flash', 'agy'), 'gemini');
  assert.equal(detectModelBrand('gpt-5', 'GPT-5', 'opencode'), 'openai');
  assert.equal(detectModelBrand('o3-mini', 'o3 Mini', 'opencode'), 'openai');
  assert.equal(detectModelBrand('opencode/big-pickle', 'Big Pickle', 'opencode'), 'opencode');

  for (const b of ['claude', 'gemini', 'openai', 'opencode']) {
    const svg = modelBrandSvg(b);
    assert.match(svg, /^<svg width="14" height="14"/);
  }

  assert.equal(findEffortConfig([{ id: 'model', options: [{ value: 'sonnet', name: 'Sonnet' }] }]), null);
  const eff = findEffortConfig([
    { id: 'model', options: [{ value: 'x', name: 'X' }] },
    {
      id: 'reasoning_effort',
      currentValue: 'medium',
      options: [
        { value: 'low', name: 'Low' },
        { value: 'medium', name: 'Medium' },
        { value: 'high', name: 'High' },
      ],
    },
  ]);
  assert.equal(eff.id, 'reasoning_effort');
  assert.deepEqual(eff.options, [
    { value: 'low', label: 'Low' },
    { value: 'medium', label: 'Medium' },
    { value: 'high', label: 'High' },
  ]);
});

test('AgentHost (claude): expõe opção effort, repassa --effort, anexa múltiplas imagens e instrui visualização rica com parcimônia', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-phase2-agent-'));
  const logFile = path.join(dir, 'calls.jsonl');
  const fakeBin = path.join(dir, 'claude.js');
  fs.writeFileSync(fakeBin, `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
const files = fs.readdirSync(process.cwd());
fs.appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ args, files }) + '\\n');
console.log(JSON.stringify({
  type: 'assistant',
  session_id: 'claude-p2-1',
  message: { content: [{ type: 'text', text: 'Ok!' }] },
}));
console.log(JSON.stringify({
  type: 'result',
  is_error: false,
  session_id: 'claude-p2-1',
  result: 'Ok!',
}));
`, { mode: 0o755 });

  const host = new AgentHost({
    appRoot: ROOT,
    isPackaged: false,
    dataFile: path.join(dir, 'data.json'),
    bin: fakeBin,
    provider: 'claude',
    send: () => {},
    askRenderer: async () => 'ok',
  });

  try {
    const chat = await host.newChat({ chatId: 'p2', scope: 'vault', effort: 'high' });
    const effortOpt = chat.configOptions.find((o) => o.id === 'effort');
    assert.ok(effortOpt);
    assert.equal(effortOpt.currentValue, 'high');

    const img1 = Buffer.from('fake-png-1').toString('base64');
    const img2 = Buffer.from('fake-png-2').toString('base64');
    await host.prompt({
      chatId: 'p2',
      text: 'Explique os dois diagramas',
      images: [
        { data: img1, mimeType: 'image/png' },
        { data: img2, mimeType: 'image/png' },
      ],
    });

    const updated = await host.setConfig({ chatId: 'p2', configId: 'effort', value: 'low' });
    assert.equal(updated.find((o) => o.id === 'effort').currentValue, 'low');
    await host.prompt({ chatId: 'p2', text: 'Segunda pergunta' });

    const calls = fs.readFileSync(logFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(calls.length, 2);

    const effIdx0 = calls[0].args.indexOf('--effort');
    assert.ok(effIdx0 >= 0);
    assert.equal(calls[0].args[effIdx0 + 1], 'high');
    assert.ok(calls[0].files.includes('selecao-area.png'));
    assert.ok(calls[0].files.includes('selecao-area-2.png'));

    const sysIdx = calls[0].args.indexOf('--append-system-prompt');
    assert.ok(sysIdx >= 0);
    assert.match(calls[0].args[sysIdx + 1], /```svg or ```html/);
    assert.match(calls[0].args[sysIdx + 1], /sparingly/);

    const effIdx1 = calls[1].args.indexOf('--effort');
    assert.ok(effIdx1 >= 0);
    assert.equal(calls[1].args[effIdx1 + 1], 'low');
  } finally {
    host.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('heic: usa sips no macOS, faz fallback para heic-convert em outras plataformas e valida erros', async () => {
  const fakeHeic = Buffer.from('fake-heic-bytes');
  const fakeJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);

  let sipsCalled = null;
  const macRes = await convertHeicToJpeg(fakeHeic, {
    platform: 'darwin',
    maxDim: 1600,
    quality: 88,
    execFile: async (bin, args) => {
      sipsCalled = { bin, args };
      const outIdx = args.indexOf('--out');
      fs.writeFileSync(args[outIdx + 1], fakeJpeg);
      return { stdout: '', stderr: '' };
    },
    heicConvert: async () => {
      throw new Error('should not call fallback when sips succeeds');
    },
  });
  assert.equal(sipsCalled.bin, '/usr/bin/sips');
  assert.ok(sipsCalled.args.includes('jpeg'));
  assert.ok(sipsCalled.args.includes('-Z'));
  assert.equal(macRes.mimeType, 'image/jpeg');
  assert.equal(macRes.data, fakeJpeg.toString('base64'));

  let fallbackCalled = false;
  const winRes = await convertHeicToJpeg(fakeHeic, {
    platform: 'win32',
    heicConvert: async ({ buffer, format }) => {
      fallbackCalled = true;
      assert.equal(Buffer.compare(buffer, fakeHeic), 0);
      assert.equal(format, 'JPEG');
      return fakeJpeg;
    },
  });
  assert.equal(fallbackCalled, true);
  assert.equal(winRes.mimeType, 'image/jpeg');
  assert.equal(winRes.data, fakeJpeg.toString('base64'));

  let macFallbackCalled = false;
  const macFallbackRes = await convertHeicToJpeg(fakeHeic, {
    platform: 'darwin',
    execFile: async () => { throw new Error('sips failed'); },
    heicConvert: async () => {
      macFallbackCalled = true;
      return fakeJpeg;
    },
  });
  assert.equal(macFallbackCalled, true);
  assert.equal(macFallbackRes.mimeType, 'image/jpeg');

  await assert.rejects(() => convertHeicToJpeg(Buffer.alloc(0)), /Empty HEIC image/);
  await assert.rejects(
    () => convertHeicToJpeg(fakeHeic, {
      platform: 'linux',
      heicConvert: async () => { throw new Error('bad stream'); },
    }),
    /Could not convert HEIC image: bad stream/,
  );
});
