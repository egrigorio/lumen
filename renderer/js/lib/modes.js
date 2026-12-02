// Registro extensível de modos do Lumen (Estudo, Trabalho e futuros modos) e helpers puros de espaços.
// Cada modo declara seus rótulos e capacidades (`features`) para que as vistas consultem
// `hasFeature(...)` em vez de espalhar condicionais por nome de modo.

export const MODES = {
  study: {
    id: 'study',
    enabled: true,
    label: 'Estudo',
    singular: 'estudo',
    icon: 'graduation',
    description: 'Cadeiras, notas, flashcards, quizzes e acompanhamento de estudo.',
    folderLabel: 'Cadeiras',
    itemLabel: 'Cadeira',
    rootLabel: 'pasta de estudo',
    vaultChip: 'Pasta de estudo inteira',
    vaultChipTitle: 'O assistente pode ler os materiais de todas as cadeiras',
    askPlaceholder: 'Pergunte sobre qualquer cadeira…',
    chooseTitle: 'Escolher pasta de estudo',
    chooseMessage: 'Escolha a pasta onde estão as suas cadeiras (cada subpasta é uma cadeira).',
    useSubjectEmoji: true,
    features: {
      review: true,
      gamification: true,
      studyStatus: true,
      studyTimer: true,
      studyFiles: true,
      aiGenerateStudy: true,
    },
  },
  work: {
    id: 'work',
    enabled: false,
    label: 'Trabalho',
    singular: 'trabalho',
    icon: 'briefcase',
    description: 'Projetos, documentos, notas e arquivos de trabalho.',
    folderLabel: 'Projetos',
    itemLabel: 'Projeto',
    rootLabel: 'pasta de trabalho',
    vaultChip: 'Pasta de trabalho inteira',
    vaultChipTitle: 'O assistente pode ler os arquivos de todos os projetos',
    askPlaceholder: 'Pergunte sobre qualquer projeto…',
    chooseTitle: 'Escolher pasta de trabalho',
    chooseMessage: 'Escolha a pasta onde estão os seus projetos ou arquivos de trabalho.',
    useSubjectEmoji: false,
    features: {
      review: false,
      gamification: false,
      studyStatus: false,
      studyTimer: false,
      studyFiles: false,
      aiGenerateStudy: false,
    },
  },
};

export const MODE_LIST = Object.values(MODES).filter((m) => m.enabled !== false);

export function getMode(id) {
  return (id && Object.prototype.hasOwnProperty.call(MODES, id)) ? MODES[id] : MODES.study;
}

export function modeHasFeature(modeOrId, feature) {
  const mode = typeof modeOrId === 'string' ? getMode(modeOrId) : (modeOrId || MODES.study);
  return Boolean(mode.features?.[feature]);
}

export function shortenHomePath(p) {
  if (!p || typeof p !== 'string') return '';
  return p.replace(/^\/Users\/[^/]+(?=\/|$)/, '~');
}

// Normaliza dados legados (settings.vaultPath sem `spaces`) para a lista de espaços.
export function normalizeSpacesData(raw, basename = (p) => p.split(/[\\/]/).filter(Boolean).pop() || '') {
  const data = raw && typeof raw === 'object' ? { ...raw } : {};
  const settings = { ...(data.settings || {}) };
  let spaces;
  let activeSpaceId = typeof data.activeSpaceId === 'string' ? data.activeSpaceId : null;

  if (Array.isArray(data.spaces)) {
    spaces = data.spaces
      .filter((s) => s && typeof s.id === 'string' && typeof s.path === 'string' && s.path.trim())
      .map((s) => ({
        id: s.id,
        mode: getMode(s.mode).id,
        name: (typeof s.name === 'string' && s.name.trim()) ? s.name.trim() : (basename(s.path) || getMode(s.mode).label),
        path: s.path,
        createdAt: Number.isFinite(s.createdAt) ? s.createdAt : 0,
        lastOpenedAt: Number.isFinite(s.lastOpenedAt) ? s.lastOpenedAt : 0,
      }));
  } else if (typeof settings.vaultPath === 'string' && settings.vaultPath.trim()) {
    const now = Date.now();
    spaces = [{
      id: 'study-default',
      mode: 'study',
      name: basename(settings.vaultPath) || 'Estudos',
      path: settings.vaultPath,
      createdAt: now,
      lastOpenedAt: now,
    }];
    activeSpaceId = 'study-default';
  } else {
    spaces = [];
    activeSpaceId = null;
  }

  const active = activeSpaceId ? spaces.find((s) => s.id === activeSpaceId) || null : null;
  if (!active) activeSpaceId = null;
  else settings.vaultPath = active.path;

  return { ...data, settings, spaces, activeSpaceId };
}
