// Grava main/build-info.json com o commit do build; o atualizador compara com o GitHub (ver main/updater.js).
const { execSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const git = (args) => { try { return execSync(`git ${args}`, { cwd: path.join(__dirname, '..') }).toString().trim(); } catch { return null; } };
const info = {
  commit: git('rev-parse HEAD'),
  branch: git('rev-parse --abbrev-ref HEAD'),
  dirty: Boolean(git('status --porcelain')),
  builtAt: new Date().toISOString(),
};
fs.writeFileSync(path.join(__dirname, '..', 'main', 'build-info.json'), `${JSON.stringify(info, null, 2)}\n`);
console.log(`build-info: ${info.commit?.slice(0, 7)} (${info.branch}${info.dirty ? ', com alterações locais' : ''})`);
