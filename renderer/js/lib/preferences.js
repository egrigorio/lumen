// Definições puras de aparência, tipografia e visibilidade de vistas/recursos da interface.

export const ACCENT_PRESETS = [
  { id: 'blue', label: 'Azul', swatch: '#007aff' },
  { id: 'purple', label: 'Roxo', swatch: '#8b5cf6' },
  { id: 'pink', label: 'Rosa', swatch: '#e5488a' },
  { id: 'red', label: 'Vermelho', swatch: '#e5484d' },
  { id: 'orange', label: 'Laranja', swatch: '#f06a1a' },
  { id: 'green', label: 'Verde', swatch: '#1a9e52' },
  { id: 'graphite', label: 'Grafite', swatch: '#6e6e73' },
];

export const FONT_SIZE_PRESETS = [
  { id: 'small', label: 'Pequena', px: 12 },
  { id: 'default', label: 'Padrão', px: 13 },
  { id: 'large', label: 'Grande', px: 14.5 },
  { id: 'xlarge', label: 'Muito grande', px: 16 },
];

export const READING_SIZE_PRESETS = [
  { id: 'small', label: 'Compacta', px: 13.5 },
  { id: 'default', label: 'Padrão', px: 14.5 },
  { id: 'large', label: 'Grande', px: 16 },
  { id: 'xlarge', label: 'Muito grande', px: 18 },
];

export const DEFAULT_VIEWS = Object.freeze({
  streak: true,
  review: true,
  focusTimer: true,
  studyStatus: true,
  subjectEmojis: true,
  celebrations: true,
  studyTimer: true,
});

export function getAccentPreset(id) {
  return ACCENT_PRESETS.find((a) => a.id === id) || ACCENT_PRESETS[0];
}

export function getFontSizePreset(id) {
  return FONT_SIZE_PRESETS.find((f) => f.id === id) || FONT_SIZE_PRESETS[1];
}

export function getReadingSizePreset(id) {
  return READING_SIZE_PRESETS.find((f) => f.id === id) || READING_SIZE_PRESETS[1];
}

export function isViewFlagEnabled(settings, key) {
  const views = settings?.views;
  if (views && Object.prototype.hasOwnProperty.call(views, key)) return Boolean(views[key]);
  return Object.prototype.hasOwnProperty.call(DEFAULT_VIEWS, key) ? DEFAULT_VIEWS[key] : true;
}

export function normalizeSettingsSearch(text) {
  return String(text || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}
