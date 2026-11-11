// Anki-like spaced repetition scheduler.
// Pure functions only: nothing here mutates its inputs or touches the DOM / Node APIs.

export const GRADES = { AGAIN: 1, HARD: 2, GOOD: 3, EASY: 4 };

const MIN = 60_000;
const DAY = 86_400_000;
const HOUR = 3_600_000;
const MAX_INTERVAL = 365;
const LEARNING_STEPS = [1, 10]; // minutes
const RELEARNING_STEPS = [10]; // minutes
const NEW_HARD_MINUTES = 6;
const LAPSE_MINUTES = 10;
const MIN_EASE = 1.3;
const DEFAULT_EASE = 2.5;
const STATES = new Set(['new', 'learning', 'review', 'relearning']);

export function newSrs(now = Date.now()) {
  return { state: 'new', due: now, interval: 0, ease: DEFAULT_EASE, reps: 0, lapses: 0, step: 0 };
}

export function schedule(srs, grade, now = Date.now()) {
  const s = normalize(srs, now);
  if (s.state === 'review') return scheduleReview(s, grade, now);
  return scheduleLearning(s, grade, now);
}

export function isDue(srs, now = Date.now()) {
  return srs.due <= now;
}

export function formatInterval(ms) {
  const v = Math.max(0, Number(ms) || 0);
  if (v < MIN) return '<1 min';
  if (v < HOUR) return `${Math.round(v / MIN)} min`;
  if (v < DAY) return `${Math.round(v / HOUR)} h`;
  const days = v / DAY;
  if (days < 30) return `${Math.round(days)} d`;
  if (days < MAX_INTERVAL) return `${formatDecimal(days / 30)} m`;
  return `${formatDecimal(days / MAX_INTERVAL)} a`;
}

export function previewIntervals(srs, now = Date.now()) {
  const out = {};
  for (const g of [GRADES.AGAIN, GRADES.HARD, GRADES.GOOD, GRADES.EASY]) {
    out[g] = formatInterval(schedule(srs, g, now).due - now);
  }
  return out;
}

// ---- internals ----

function normalize(srs, now) {
  const base = newSrs(now);
  if (!srs || typeof srs !== 'object') return base;
  return {
    ...srs,
    state: STATES.has(srs.state) ? srs.state : base.state,
    due: num(srs.due, now),
    interval: Math.max(0, num(srs.interval, 0)),
    ease: num(srs.ease, DEFAULT_EASE),
    reps: num(srs.reps, 0),
    lapses: num(srs.lapses, 0),
    step: num(srs.step, 0),
  };
}

function num(v, fallback) {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function formatDecimal(n) {
  const r = Math.round(n * 10) / 10;
  return Number.isInteger(r) ? String(r) : String(r).replace('.', ',');
}

function scheduleLearning(s, grade, now) {
  const relearning = s.state === 'relearning';
  const steps = relearning ? RELEARNING_STEPS : LEARNING_STEPS;
  const learnState = relearning ? 'relearning' : 'learning';
  const step = s.state === 'new' ? 0 : Math.min(Math.max(0, Math.floor(s.step)), steps.length - 1);

  switch (grade) {
    case GRADES.AGAIN:
      return { ...s, state: learnState, step: 0, due: now + steps[0] * MIN };
    case GRADES.HARD: {
      const minutes = s.state === 'new' ? NEW_HARD_MINUTES : steps[step];
      return { ...s, state: learnState, step, due: now + minutes * MIN };
    }
    case GRADES.GOOD: {
      const next = step + 1;
      if (next < steps.length) {
        return { ...s, state: learnState, step: next, due: now + steps[next] * MIN };
      }
      return graduate(s, now, 1);
    }
    case GRADES.EASY:
      return graduate(s, now, 4);
    default:
      return { ...s };
  }
}

// Leaves learning. Relearning keeps its stored interval (min 1 day) instead of the default.
function graduate(s, now, defaultDays) {
  const days = Math.min(MAX_INTERVAL, Math.max(1, s.state === 'relearning' ? s.interval : defaultDays));
  return { ...s, state: 'review', step: 0, interval: days, reps: s.reps + 1, due: now + days * DAY };
}

function scheduleReview(s, grade, now) {
  switch (grade) {
    case GRADES.AGAIN: {
      return {
        ...s,
        state: 'relearning',
        step: 0,
        lapses: s.lapses + 1,
        ease: Math.max(MIN_EASE, s.ease - 0.2),
        interval: Math.max(1, Math.round(s.interval * 0.5)),
        due: now + LAPSE_MINUTES * MIN,
      };
    }
    case GRADES.HARD: {
      const ease = Math.max(MIN_EASE, s.ease - 0.15);
      const interval = Math.min(MAX_INTERVAL, Math.max(s.interval + 1, Math.round(s.interval * 1.2)));
      return { ...s, ease, interval, reps: s.reps + 1, due: now + interval * DAY };
    }
    case GRADES.GOOD: {
      const interval = Math.min(MAX_INTERVAL, Math.max(s.interval + 1, Math.round(s.interval * s.ease)));
      return { ...s, interval, reps: s.reps + 1, due: now + interval * DAY };
    }
    case GRADES.EASY: {
      const ease = s.ease + 0.15;
      const interval = Math.min(MAX_INTERVAL, Math.max(s.interval + 1, Math.round(s.interval * ease * 1.3)));
      return { ...s, ease, interval, reps: s.reps + 1, due: now + interval * DAY };
    }
    default:
      return { ...s };
  }
}
