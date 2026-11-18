// Última posição de leitura por arquivo (rolagem, página do PDF, tempo do vídeo).
// Fica no localStorage: é conveniência de interface, não dado de estudo. Guarda os 400 mais recentes.
const KEY = 'lumen.positions';
const LIMIT = 400;

let cache = null;
const load = () => {
  if (cache) return cache;
  try { cache = JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch { cache = {}; }
  return cache;
};

let timer = null;
const persist = () => {
  clearTimeout(timer);
  timer = setTimeout(() => {
    const all = load();
    const keys = Object.keys(all);
    if (keys.length > LIMIT) {
      keys.sort((a, b) => (all[a].t || 0) - (all[b].t || 0));
      for (const k of keys.slice(0, keys.length - LIMIT)) delete all[k];
    }
    try { localStorage.setItem(KEY, JSON.stringify(all)); } catch {}
  }, 400);
};
window.addEventListener('beforeunload', () => { if (timer) { clearTimeout(timer); try { localStorage.setItem(KEY, JSON.stringify(load())); } catch {} } });

export const getPosition = (path) => load()[path] || null;

// Arquivo renomeado: a posição acompanha o novo caminho.
export function movePosition(from, to) {
  const all = load();
  if (!all[from]) return;
  all[to] = all[from];
  delete all[from];
  persist();
}

export function setPosition(path, pos) {
  load()[path] = { ...pos, t: Date.now() };
  persist();
}

