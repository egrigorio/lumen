// Cria pastas de exemplo (Estudo e Trabalho) na primeira abertura do Lumen para demonstrar os recursos do app.
const fs = require('node:fs');
const path = require('node:path');

function writeIfMissing(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  if (!fs.existsSync(filePath)) fs.writeFileSync(filePath, content, 'utf8');
}

function createStudyExample(rootDir) {
  writeIfMissing(path.join(rootDir, 'Algorithms', 'Complexity Guide.md'), [
    '# Complexity Guide',
    '',
    'Asymptotic analysis measures how runtime grows with input size $n$.',
    '',
    '## Main notations',
    '',
    '- **$O(1)$**: constant time (e.g., array access by index).',
    '- **$O(\\log n)$**: binary search in a sorted array.',
    '- **$O(n \\log n)$**: efficient sorting like Merge Sort.',
    '',
    'Also see the structures used in these algorithms in [[Data Structures]].',
    '',
    '```js',
    'function binarySearch(list, target) {',
    '  let low = 0, high = list.length - 1;',
    '  while (low <= high) {',
    '    const mid = (low + high) >> 1;',
    '    if (list[mid] === target) return mid;',
    '    if (list[mid] < target) low = mid + 1;',
    '    else high = mid - 1;',
    '  }',
    '  return -1;',
    '}',
    '```',
    '',
    '## Quick flashcards in note',
    '',
    '- What is the complexity of binary search? :: $O(\\log n)$ in the worst case.',
    '- A ==hash table== offers average $O(1)$ lookup.',
  ].join('\n'));

  writeIfMissing(path.join(rootDir, 'Algorithms', 'Data Structures.md'), [
    '# Data Structures',
    '',
    'Companion to [[Complexity Guide]].',
    '',
    '| Structure | Access | Insertion | Common use |',
    '| :--- | :--- | :--- | :--- |',
    '| Array | $O(1)$ | $O(n)$ | Indexed lists |',
    '| Stack | $O(n)$ | $O(1)$ | Call stacks and undo |',
    '| Hash Table | $O(1)$ avg | $O(1)$ avg | Dictionaries and caches |',
  ].join('\n'));

  writeIfMissing(path.join(rootDir, 'Algorithms', 'lumen', 'algorithms-review.flashcards.json'), JSON.stringify({
    lumen: 'flashcards',
    version: 1,
    title: 'Algorithms Review (Example)',
    source: 'Algorithms/Complexity Guide.md',
    cards: [
      {
        front: 'What is the worst-case time complexity of binary search?',
        back: '$O(\\log n)$, because the search interval is halved at each step.',
        topic: 'Complexity',
      },
      {
        front: 'What is the average lookup complexity of a Hash Table?',
        back: '$O(1)$ on average.',
        topic: 'Data Structures',
      },
      {
        front: 'Which structure follows LIFO order (last in, first out)?',
        back: 'Stack.',
        topic: 'Data Structures',
      },
    ],
  }, null, 2));

  writeIfMissing(path.join(rootDir, 'Algorithms', 'lumen', 'algorithms-quiz.quiz.json'), JSON.stringify({
    lumen: 'quiz',
    version: 1,
    title: 'Quick Quiz (Example)',
    source: 'Algorithms/Complexity Guide.md',
    questions: [
      {
        q: 'Which algorithm sorts in $O(n \\log n)$ in the worst case?',
        options: ['Bubble Sort', 'Merge Sort', 'Insertion Sort', 'Selection Sort'],
        answer: 1,
        explain: 'Merge Sort recursively splits the array in half and merges in $O(n)$, guaranteeing $O(n \\log n)$ even in the worst case.',
        topic: 'Sorting',
      },
      {
        q: 'Which operation on an Array has $O(1)$ cost?',
        options: ['Access by index', 'Insertion at the beginning', 'Linear search', 'Deletion in the middle'],
        answer: 0,
        explain: 'Arrays store elements contiguously in memory, allowing direct access by index.',
        topic: 'Data Structures',
      },
    ],
  }, null, 2));

  writeIfMissing(path.join(rootDir, 'Physics', 'Kinematics and Waves.md'), [
    '# Kinematics and Waves',
    '',
    'Fundamental equations rendered with KaTeX:',
    '',
    '$$v = v_0 + a \\cdot t$$',
    '',
    '$$\\lambda = \\frac{v}{f}$$',
    '',
    '- $v$: propagation velocity',
    '- $f$: frequency in Hertz ($\\text{Hz}$)',
  ].join('\n'));

  writeIfMissing(path.join(rootDir, 'Physics', 'experimental-analysis.ipynb'), JSON.stringify({
    cells: [
      {
        cell_type: 'markdown',
        metadata: {},
        source: ['# Experimental Analysis (Example Notebook)\n', 'Lumen renders Markdown cells, code, and outputs from `.ipynb` files.'],
      },
      {
        cell_type: 'code',
        execution_count: 1,
        metadata: {},
        outputs: [
          { name: 'stdout', output_type: 'stream', text: ['Average speed: 12.5 m/s\n'] },
        ],
        source: ['distance = 100\n', 'time = 8\n', 'print(f"Average speed: {distance / time} m/s")'],
      },
    ],
    metadata: { kernelspec: { display_name: 'Python 3', language: 'python', name: 'python3' } },
    nbformat: 4,
    nbformat_minor: 5,
  }, null, 2));
}

function createWorkExample(rootDir) {
  writeIfMissing(path.join(rootDir, 'Product', 'Q4 Roadmap.md'), [
    '# Q4 Roadmap (Example)',
    '',
    'Summary of planned deliverables. See details in [[Meeting Notes]].',
    '',
    '| Initiative | Owner | Status |',
    '| :--- | :--- | :--- |',
    '| New onboarding | Design & Product | In review |',
    '| Multi-space support | Engineering | Completed |',
    '',
    '## Next steps',
    '- [x] Define initial folder flow',
    '- [ ] Validate first-week metrics',
  ].join('\n'));

  writeIfMissing(path.join(rootDir, 'Product', 'Meeting Notes.md'), [
    '# Meeting Notes',
    '',
    'Weekly sync linked to [[Q4 Roadmap]].',
    '',
    '- Focus on reading speed and clean UI.',
    '- In **Work** mode, study features (XP, streak, and flashcards) are automatically hidden.',
  ].join('\n'));

  writeIfMissing(path.join(rootDir, 'Data', 'sample-metrics.json'), JSON.stringify({
    period: 'Q4',
    dailyActive: 1280,
    retention7d: '68%',
    note: 'Sample file to test the code viewer with line numbers.',
  }, null, 2));
}

function seedExampleSpaces({ userDataDir, data }) {
  if (!data || !data.settings) return false;
  if (data.settings.examplesSeeded) return false;
  if (Array.isArray(data.spaces) && data.spaces.length > 0) {
    data.settings.examplesSeeded = true;
    return false;
  }

  const examplesRoot = path.join(userDataDir, 'examples');
  const studyPath = path.join(examplesRoot, 'study');

  createStudyExample(studyPath);

  const now = Date.now();
  data.spaces = [
    {
      id: 'example-study',
      mode: 'study',
      name: 'Studies (Example)',
      path: studyPath,
      isExample: true,
      createdAt: now,
      lastOpenedAt: now,
    },
  ];
  data.settings.examplesSeeded = true;
  return true;
}

module.exports = { seedExampleSpaces };
