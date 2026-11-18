// Acesso a um .docx no Node para os testes do leitor (jszip + @xmldom/xmldom).
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const JSZip = require('jszip');
const { DOMParser } = require('@xmldom/xmldom');

export async function nodeIo(file) {
  const zip = await JSZip.loadAsync(fs.readFileSync(file));
  return {
    readText: async (name) => (zip.file(name) ? zip.file(name).async('string') : null),
    readDataUrl: async (name) => (zip.file(name) ? `data:image/${name.split('.').pop().replace('jpg', 'jpeg')};base64,${await zip.file(name).async('base64')}` : null),
    parseXml: (text) => new DOMParser().parseFromString(text, 'application/xml'),
  };
}
