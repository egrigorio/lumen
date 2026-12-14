// Definições puras de aparência, tipografia e visibilidade de vistas/recursos da interface.

export const ACCENT_PRESETS = [
  { id: 'blue', label: 'Blue', swatch: '#007aff' },
  { id: 'purple', label: 'Purple', swatch: '#8b5cf6' },
  { id: 'pink', label: 'Pink', swatch: '#e5488a' },
  { id: 'red', label: 'Red', swatch: '#e5484d' },
  { id: 'orange', label: 'Orange', swatch: '#f06a1a' },
  { id: 'green', label: 'Green', swatch: '#1a9e52' },
  { id: 'graphite', label: 'Graphite', swatch: '#6e6e73' },
];

export const FONT_SIZE_PRESETS = [
  { id: 'small', label: 'Small', px: 12 },
  { id: 'default', label: 'Default', px: 13 },
  { id: 'large', label: 'Large', px: 14.5 },
  { id: 'xlarge', label: 'Extra large', px: 16 },
];

export const READING_SIZE_PRESETS = [
  { id: 'small', label: 'Compact', px: 13.5 },
  { id: 'default', label: 'Default', px: 14.5 },
  { id: 'large', label: 'Large', px: 16 },
  { id: 'xlarge', label: 'Extra large', px: 18 },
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
