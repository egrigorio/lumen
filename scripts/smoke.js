// Teste de fumaça: executa passos no renderer e grava capturas de tela.
// Uso: LUMEN_USER_DATA=<dir> LUMEN_SMOKE=scripts/smoke.js SMOKE_STEPS=<arquivo.json> SMOKE_OUT=<dir> npx electron .
// SMOKE_STEPS: [{ "name": "home", "js": "…código executado na página…", "wait": 800 }]
const fs = require('node:fs');
const path = require('node:path');

module.exports = async ({ win, app }) => {
  const out = process.env.SMOKE_OUT || '.';
  const steps = JSON.parse(fs.readFileSync(process.env.SMOKE_STEPS, 'utf8'));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  win.webContents.on('console-message', (e) => {
    if (e.level === 'error' || e.level === 'warning') console.log(`[console.${e.level}] ${e.message} (${e.sourceId}:${e.lineNumber})`);
  });
  await new Promise((r) => win.webContents.once('did-finish-load', r));
  await sleep(1500);
  for (const step of steps) {
    try {
      if (step.js) {
        const res = await win.webContents.executeJavaScript(`(async () => { ${step.js} })()`);
        if (res !== undefined) console.log(`[${step.name}]`, JSON.stringify(res));
      }
    } catch (err) { console.log(`[${step.name}] ERRO`, err.message); }
    await sleep(step.wait || 700);
    // Força um novo quadro: sem isso a captura pode devolver a tela do passo anterior.
    if (step.shot !== false) { win.webContents.invalidate(); await sleep(250); }
    if (step.shot !== false) fs.writeFileSync(path.join(out, `${step.name}.png`), (await win.webContents.capturePage()).toPNG());
  }
  app.quit();
};
