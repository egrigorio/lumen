import test from 'node:test';
import assert from 'node:assert/strict';
import {
  GRADES,
  newSrs,
  schedule,
  isDue,
  formatInterval,
  previewIntervals,
} from '../renderer/js/lib/srs.js';

const MIN = 60_000;
const DAY = 86_400_000;
const NOW = 1_700_000_000_000;

test('new card: AGAIN goes to learning step 0 (1 min)', () => {
  const s = schedule(newSrs(NOW), GRADES.AGAIN, NOW);
  assert.equal(s.state, 'learning');
  assert.equal(s.step, 0);
  assert.equal(s.due, NOW + 1 * MIN);
});

test('new card: HARD stays in learning and is due in 6 min', () => {
  const s = schedule(newSrs(NOW), GRADES.HARD, NOW);
  assert.equal(s.state, 'learning');
  assert.equal(s.step, 0);
  assert.equal(s.due, NOW + 6 * MIN);
});

test('new card: GOOD advances to the 10 min step', () => {
  const s = schedule(newSrs(NOW), GRADES.GOOD, NOW);
  assert.equal(s.state, 'learning');
  assert.equal(s.step, 1);
  assert.equal(s.due, NOW + 10 * MIN);
});

test('new card: EASY graduates to review with 4 day interval', () => {
  const s = schedule(newSrs(NOW), GRADES.EASY, NOW);
  assert.equal(s.state, 'review');
  assert.equal(s.interval, 4);
  assert.equal(s.reps, 1);
  assert.equal(s.due, NOW + 4 * DAY);
});

test('graduation path new -> GOOD -> GOOD = review with interval 1', () => {
  const s1 = schedule(newSrs(NOW), GRADES.GOOD, NOW);
  const s2 = schedule(s1, GRADES.GOOD, NOW + 10 * MIN);
  assert.equal(s2.state, 'review');
  assert.equal(s2.interval, 1);
  assert.equal(s2.reps, 1);
  assert.equal(s2.due, NOW + 10 * MIN + DAY);
});

test('review GOOD multiplies interval by ease', () => {
  const review = { state: 'review', due: NOW, interval: 10, ease: 2.5, reps: 5, lapses: 0, step: 0 };
  const s = schedule(review, GRADES.GOOD, NOW);
  assert.equal(s.interval, 25);
  assert.equal(s.ease, 2.5);
  assert.equal(s.reps, 6);
  assert.equal(s.due, NOW + 25 * DAY);
});

test('review HARD lowers ease and grows interval by 1.2x (at least +1)', () => {
  const review = { state: 'review', due: NOW, interval: 10, ease: 2.5, reps: 0, lapses: 0, step: 0 };
  const s = schedule(review, GRADES.HARD, NOW);
  assert.equal(s.ease, 2.35);
  assert.equal(s.interval, 12);
});

test('review EASY raises ease and uses the updated ease', () => {
  const review = { state: 'review', due: NOW, interval: 10, ease: 2.5, reps: 0, lapses: 0, step: 0 };
  const s = schedule(review, GRADES.EASY, NOW);
  assert.equal(s.ease, 2.65);
  assert.equal(s.interval, 34); // round(10 * 2.65 * 1.3) = 34
});

test('review AGAIN creates a lapse, relearning state and lowers ease', () => {
  const review = { state: 'review', due: NOW, interval: 10, ease: 2.5, reps: 3, lapses: 0, step: 0 };
  const s = schedule(review, GRADES.AGAIN, NOW);
  assert.equal(s.state, 'relearning');
  assert.equal(s.lapses, 1);
  assert.equal(s.ease, 2.3);
  assert.equal(s.interval, 5);
  assert.equal(s.due, NOW + 10 * MIN);
});

test('repeated lapses drive ease down to the 1.3 minimum and no lower', () => {
  let s = { state: 'review', due: NOW, interval: 10, ease: 2.5, reps: 0, lapses: 0, step: 0 };
  for (let n = 0; n < 12; n++) {
    s = schedule(s, GRADES.AGAIN, NOW);
    assert.equal(s.state, 'relearning');
    s = schedule(s, GRADES.GOOD, NOW); // relearning graduates back to review
    assert.equal(s.state, 'review');
  }
  assert.equal(s.ease, 1.3);
  assert.equal(s.lapses, 12);
});

test('relearning GOOD keeps the stored interval (min 1)', () => {
  const relearning = { state: 'relearning', due: NOW, interval: 0, ease: 2.5, reps: 4, lapses: 1, step: 0 };
  const s = schedule(relearning, GRADES.GOOD, NOW);
  assert.equal(s.state, 'review');
  assert.equal(s.interval, 1);
});

test('schedule is pure: input is not mutated', () => {
  const input = { state: 'review', due: NOW, interval: 10, ease: 2.5, reps: 0, lapses: 0, step: 0 };
  const snapshot = JSON.stringify(input);
  const out = schedule(input, GRADES.GOOD, NOW);
  assert.notEqual(out, input);
  assert.equal(JSON.stringify(input), snapshot);
});

test('undefined or partial srs is tolerated', () => {
  const s = schedule(undefined, GRADES.GOOD, NOW);
  assert.equal(s.state, 'learning');
  assert.equal(s.due, NOW + 10 * MIN);
  const p = schedule({ state: 'review', interval: 3 }, GRADES.GOOD, NOW);
  assert.equal(p.ease, 2.5);
  assert.equal(p.interval, 8); // round(3 * 2.5) = 8
});

test('interval is capped at 365 days', () => {
  const review = { state: 'review', due: NOW, interval: 300, ease: 2.5, reps: 0, lapses: 0, step: 0 };
  const s = schedule(review, GRADES.GOOD, NOW);
  assert.equal(s.interval, 365);
  assert.equal(s.due, NOW + 365 * DAY);
  const e = schedule({ ...review, ease: 3 }, GRADES.EASY, NOW);
  assert.equal(e.interval, 365);
});

test('isDue compares due with now', () => {
  const s = { ...newSrs(NOW), due: NOW + 5 };
  assert.equal(isDue(s, NOW), false);
  assert.equal(isDue(s, NOW + 5), true);
  assert.equal(isDue(s, NOW + 100), true);
});

test('formatInterval samples', () => {
  assert.equal(formatInterval(0), '<1 min');
  assert.equal(formatInterval(30_000), '<1 min');
  assert.equal(formatInterval(10 * MIN), '10 min');
  assert.equal(formatInterval(3 * 3_600_000), '3 h');
  assert.equal(formatInterval(DAY), '1 d');
  assert.equal(formatInterval(12 * DAY), '12 d');
  assert.equal(formatInterval(75 * DAY), '2.5 mo');
  assert.equal(formatInterval(30 * DAY), '1 mo');
  assert.equal(formatInterval(1.2 * 365 * DAY), '1.2 y');
  assert.equal(formatInterval(365 * DAY), '1 y');
});

test('previewIntervals returns formatted intervals for all four grades', () => {
  const p = previewIntervals(newSrs(NOW), NOW);
  assert.deepEqual(p, { 1: '1 min', 2: '6 min', 3: '10 min', 4: '4 d' });
  const review = { state: 'review', due: NOW, interval: 10, ease: 2.5, reps: 0, lapses: 0, step: 0 };
  const r = previewIntervals(review, NOW);
  assert.deepEqual(r, { 1: '10 min', 2: '12 d', 3: '25 d', 4: '1.1 mo' });
});
