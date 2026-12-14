// Registro extensível de modos do Lumen (Estudo, Trabalho e futuros modos) e helpers puros de espaços.
// Cada modo declara seus rótulos e capacidades (`features`) para que as vistas consultem
// `hasFeature(...)` em vez de espalhar condicionais por nome de modo.

export const MODES = {
  study: {
    id: 'study',
    enabled: true,
    label: 'Study',
    singular: 'study',
    icon: 'graduation',
    description: 'Courses, notes, flashcards, quizzes, and study tracking.',
    folderLabel: 'Courses',
    itemLabel: 'Course',
    rootLabel: 'study folder',
    vaultChip: 'Entire study folder',
    vaultChipTitle: 'The assistant can read materials from all courses',
    askPlaceholder: 'Ask about any course…',
    chooseTitle: 'Choose study folder',
    chooseMessage: 'Choose the folder containing your courses (each subfolder is a course).',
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
    label: 'Work',
    singular: 'work',
    icon: 'briefcase',
    description: 'Projects, documents, notes, and work files.',
    folderLabel: 'Projects',
    itemLabel: 'Project',
    rootLabel: 'work folder',
    vaultChip: 'Entire work folder',
    vaultChipTitle: 'The assistant can read files from all projects',
    askPlaceholder: 'Ask about any project…',
    chooseTitle: 'Choose work folder',
    chooseMessage: 'Choose the folder containing your projects or work files.',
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
      name: basename(settings.vaultPath) || 'Study',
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
