import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCards, hashKey } from '../renderer/js/lib/cards-parser.js';

test('single-line basic card with " :: " separator', () => {
  const cards = parseCards('Capital of France :: Paris');
  assert.equal(cards.length, 1);
  assert.equal(cards[0].type, 'basic');
  assert.equal(cards[0].front, 'Capital of France');
  assert.equal(cards[0].back, 'Paris');
  assert.equal(cards[0].topic, '');
});

test('list markers are stripped from single-line cards', () => {
  const md = ['- Dash :: one', '* Star :: two', '1. Number :: three'].join('\n');
  const cards = parseCards(md);
  assert.deepEqual(
    cards.map((c) => [c.front, c.back]),
    [['Dash', 'one'], ['Star', 'two'], ['Number', 'three']],
  );
});

test('single-line cards with an empty side are ignored', () => {
  const cards = parseCards(' :: only back\nonly front :: \nno separator here');
  assert.equal(cards.length, 0);
});

test('block Q/A with Q: and A: labels', () => {
  const md = ['Q: What is 2+2?', 'A: 4'].join('\n');
  const cards = parseCards(md);
  assert.equal(cards.length, 1);
  assert.equal(cards[0].type, 'basic');
  assert.equal(cards[0].front, 'What is 2+2?');
  assert.equal(cards[0].back, '4');
});

test('block Q/A with Pergunta/Resposta, P/R, case-insensitive and bold labels', () => {
  const md = [
    'pergunta: Qual o rio?',
    'Resposta: Tejo',
    '',
    '**P:** Maior planeta?',
    '**R:** Júpiter',
    '',
    '**Pergunta**: Cor do céu?',
    '**Resposta**: Azul',
  ].join('\n');
  const cards = parseCards(md);
  assert.deepEqual(
    cards.map((c) => [c.front, c.back]),
    [
      ['Qual o rio?', 'Tejo'],
      ['Maior planeta?', 'Júpiter'],
      ['Cor do céu?', 'Azul'],
    ],
  );
});

test('block Q/A question spans several lines, answer stops at blank line', () => {
  const md = [
    'Q: First line of question',
    'second line of question',
    'A: the answer',
    '',
    'not part of the answer',
  ].join('\n');
  const cards = parseCards(md);
  assert.equal(cards.length, 1);
  assert.equal(cards[0].front, 'First line of question\nsecond line of question');
  assert.equal(cards[0].back, 'the answer');
});

test('block Q/A answer stops at a heading and at the next question', () => {
  const md = [
    'Q: one',
    'A: first answer',
    'extra line of answer',
    '# Heading',
    'Q: two',
    'A: second answer',
    'Q: three',
    'A: third answer',
  ].join('\n');
  const cards = parseCards(md);
  assert.deepEqual(
    cards.map((c) => [c.front, c.back]),
    [
      ['one', 'first answer\nextra line of answer'],
      ['two', 'second answer'],
      ['three', 'third answer'],
    ],
  );
});

test('nested list Q/A shape from the user notes', () => {
  const md = [
    '# Engenharia de software',
    '',
    '- **Q:** Types of software systems (*vrste*)',
    '  **A:**',
    '  - Basic (stand-alone applications, ...)',
    '  - Networked (web applications, ...)',
    '- **Q:** Software engineering (*TPO*)',
    '  **A:** The application of systematic approaches',
  ].join('\n');
  const cards = parseCards(md);
  assert.equal(cards.length, 2);
  assert.equal(cards[0].type, 'basic');
  assert.equal(cards[0].front, 'Types of software systems (*vrste*)');
  assert.equal(cards[0].back, '- Basic (stand-alone applications, ...)\n- Networked (web applications, ...)');
  assert.equal(cards[0].topic, 'Engenharia de software');
  assert.equal(cards[1].front, 'Software engineering (*TPO*)');
  assert.equal(cards[1].back, 'The application of systematic approaches');
});

test('cloze card from a ==highlighted== line', () => {
  const md = '- The capital of ==France== is ==Paris==';
  const cards = parseCards(md);
  assert.equal(cards.length, 1);
  assert.equal(cards[0].type, 'cloze');
  assert.equal(cards[0].front, 'The capital of […] is […]');
  assert.equal(cards[0].back, 'The capital of France is Paris');
});

test('topic is the nearest preceding heading for each card', () => {
  const md = [
    '# Top',
    'a :: 1',
    '## Sub One ##',
    'b :: 2',
    '### Deep',
    'c :: 3',
    '#### ',
    'd :: 4',
  ].join('\n');
  const cards = parseCards(md);
  assert.deepEqual(cards.map((c) => c.topic), ['Top', 'Sub One', 'Deep', '']);
});

test('code fences are ignored', () => {
  const md = [
    'Real :: card',
    '```',
    'fake :: inside fence',
    'Q: fake question',
    'A: fake answer',
    'This ==is not== a cloze',
    '```',
    'After :: fence',
  ].join('\n');
  const cards = parseCards(md);
  assert.deepEqual(
    cards.map((c) => [c.front, c.back]),
    [['Real', 'card'], ['After', 'fence']],
  );
});

test('YAML frontmatter is ignored', () => {
  const md = [
    '---',
    'title: Notes',
    'tags: a :: b',
    'Q: nope',
    'A: nope',
    '---',
    'Visible :: yes',
  ].join('\n');
  const cards = parseCards(md);
  assert.equal(cards.length, 1);
  assert.equal(cards[0].front, 'Visible');
});

test('duplicate cards with the same key are dropped, first kept', () => {
  const md = ['# A', 'Same :: first', '# B', 'Same :: second', 'Other :: x'].join('\n');
  const cards = parseCards(md);
  assert.deepEqual(
    cards.map((c) => [c.front, c.back, c.topic]),
    [['Same', 'first', 'A'], ['Other', 'x', 'B']],
  );
});

test('cards come back in document order across syntaxes', () => {
  const md = [
    'one :: 1',
    '',
    'Q: two',
    'A: 2',
    '',
    'Three is ==3==',
  ].join('\n');
  const cards = parseCards(md);
  assert.deepEqual(cards.map((c) => c.type), ['basic', 'basic', 'cloze']);
  assert.deepEqual(cards.map((c) => c.front), ['one', 'two', 'Three is […]']);
});

test('keys are hashKey(type + "|" + front) and stable', () => {
  const [card] = parseCards('Alpha :: beta');
  assert.equal(card.key, hashKey('basic|Alpha'));
  assert.match(card.key, /^[0-9a-f]{8}$/);
  assert.equal(hashKey('abc'), hashKey('abc'));
  assert.notEqual(hashKey('abc'), hashKey('abd'));
});

test('empty or non-string input returns no cards', () => {
  assert.deepEqual(parseCards(''), []);
  assert.deepEqual(parseCards(undefined), []);
});
