// Cria pastas de exemplo (Estudo e Trabalho) na primeira abertura do Lumen para demonstrar os recursos do app.
const fs = require('node:fs');
const path = require('node:path');

function writeIfMissing(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  if (!fs.existsSync(filePath)) fs.writeFileSync(filePath, content, 'utf8');
}

function createStudyExample(rootDir) {
  writeIfMissing(path.join(rootDir, 'Algoritmos', 'Guia de Complexidade.md'), [
    '# Guia de Complexidade',
    '',
    'A análise assintótica mede como o tempo de execução cresce com o tamanho da entrada $n$.',
    '',
    '## Notações principais',
    '',
    '- **$O(1)$**: tempo constante (ex.: acesso em array por índice).',
    '- **$O(\\log n)$**: busca binária em vetor ordenado.',
    '- **$O(n \\log n)$**: ordenação eficiente como Merge Sort.',
    '',
    'Veja também as estruturas usadas nesses algoritmos em [[Estruturas de Dados]].',
    '',
    '```js',
    'function buscaBinaria(lista, alvo) {',
    '  let ini = 0, fim = lista.length - 1;',
    '  while (ini <= fim) {',
    '    const meio = (ini + fim) >> 1;',
    '    if (lista[meio] === alvo) return meio;',
    '    if (lista[meio] < alvo) ini = meio + 1;',
    '    else fim = meio - 1;',
    '  }',
    '  return -1;',
    '}',
    '```',
    '',
    '## Flashcards rápidos na nota',
    '',
    '- Qual a complexidade da busca binária? :: $O(\\log n)$ no pior caso.',
    '- A ==tabela hash== oferece acesso médio em $O(1)$.',
  ].join('\n'));

  writeIfMissing(path.join(rootDir, 'Algoritmos', 'Estruturas de Dados.md'), [
    '# Estruturas de Dados',
    '',
    'Complemento do [[Guia de Complexidade]].',
    '',
    '| Estrutura | Acesso | Inserção | Uso comum |',
    '| :--- | :--- | :--- | :--- |',
    '| Array | $O(1)$ | $O(n)$ | Listas indexadas |',
    '| Pilha (Stack) | $O(n)$ | $O(1)$ | Chamadas e desfazer |',
    '| Tabela Hash | $O(1)$ médio | $O(1)$ médio | Dicionários e cache |',
  ].join('\n'));

  writeIfMissing(path.join(rootDir, 'Algoritmos', 'lumen', 'revisao-algoritmos.flashcards.json'), JSON.stringify({
    lumen: 'flashcards',
    version: 1,
    title: 'Revisão de Algoritmos (Exemplo)',
    source: 'Algoritmos/Guia de Complexidade.md',
    cards: [
      {
        front: 'Qual é a complexidade de tempo da busca binária no pior caso?',
        back: '$O(\\log n)$, pois o intervalo de busca cai pela metade a cada passo.',
        topic: 'Complexidade',
      },
      {
        front: 'Qual é a complexidade média de acesso em uma Tabela Hash?',
        back: '$O(1)$ no caso médio.',
        topic: 'Estruturas de Dados',
      },
      {
        front: 'Qual estrutura segue a ordem LIFO (último a entrar, primeiro a sair)?',
        back: 'Pilha (Stack).',
        topic: 'Estruturas de Dados',
      },
    ],
  }, null, 2));

  writeIfMissing(path.join(rootDir, 'Algoritmos', 'lumen', 'simulado-algoritmos.quiz.json'), JSON.stringify({
    lumen: 'quiz',
    version: 1,
    title: 'Simulado Rápido (Exemplo)',
    source: 'Algoritmos/Guia de Complexidade.md',
    questions: [
      {
        q: 'Qual algoritmo ordena em $O(n \\log n)$ no pior caso?',
        options: ['Bubble Sort', 'Merge Sort', 'Insertion Sort', 'Selection Sort'],
        answer: 1,
        explain: 'O Merge Sort divide o vetor ao meio recursivamente e intercala em $O(n)$, garantindo $O(n \\log n)$ mesmo no pior caso.',
        topic: 'Ordenação',
      },
      {
        q: 'Qual operação em um Array tem custo $O(1)$?',
        options: ['Acesso por índice', 'Inserção no início', 'Busca linear', 'Remoção no meio'],
        answer: 0,
        explain: 'Arrays armazenam elementos contiguamente na memória, permitindo acesso direto pelo índice.',
        topic: 'Estruturas de Dados',
      },
    ],
  }, null, 2));

  writeIfMissing(path.join(rootDir, 'Física', 'Cinemática e Ondas.md'), [
    '# Cinemática e Ondas',
    '',
    'Equações fundamentais renderizadas com KaTeX:',
    '',
    '$$v = v_0 + a \\cdot t$$',
    '',
    '$$\\lambda = \\frac{v}{f}$$',
    '',
    '- $v$: velocidade de propagação',
    '- $f$: frequência em Hertz ($\\text{Hz}$)',
  ].join('\n'));

  writeIfMissing(path.join(rootDir, 'Física', 'analise-experimental.ipynb'), JSON.stringify({
    cells: [
      {
        cell_type: 'markdown',
        metadata: {},
        source: ['# Análise Experimental (Notebook de Exemplo)\n', 'O Lumen renderiza células Markdown, código e saídas de `.ipynb`.'],
      },
      {
        cell_type: 'code',
        execution_count: 1,
        metadata: {},
        outputs: [
          { name: 'stdout', output_type: 'stream', text: ['Velocidade média: 12.5 m/s\n'] },
        ],
        source: ['distancia = 100\n', 'tempo = 8\n', 'print(f"Velocidade média: {distancia / tempo} m/s")'],
      },
    ],
    metadata: { kernelspec: { display_name: 'Python 3', language: 'python', name: 'python3' } },
    nbformat: 4,
    nbformat_minor: 5,
  }, null, 2));
}

function createWorkExample(rootDir) {
  writeIfMissing(path.join(rootDir, 'Produto', 'Roadmap Q4.md'), [
    '# Roadmap Q4 (Exemplo)',
    '',
    'Resumo das entregas planejadas. Veja os detalhes em [[Notas de Reunião]].',
    '',
    '| Iniciativa | Responsável | Estado |',
    '| :--- | :--- | :--- |',
    '| Novo onboarding | Design & Produto | Em revisão |',
    '| Suporte a múltiplos espaços | Engenharia | Concluído |',
    '',
    '## Próximos passos',
    '- [x] Definir fluxo inicial de pastas',
    '- [ ] Validar métricas da primeira semana',
  ].join('\n'));

  writeIfMissing(path.join(rootDir, 'Produto', 'Notas de Reunião.md'), [
    '# Notas de Reunião',
    '',
    'Alinhamento semanal conectado ao [[Roadmap Q4]].',
    '',
    '- Focar em velocidade de leitura e interface limpa.',
    '- No modo **Trabalho**, recursos de estudo (XP, sequência e flashcards) ficam ocultos automaticamente.',
  ].join('\n'));

  writeIfMissing(path.join(rootDir, 'Dados', 'metricas-exemplo.json'), JSON.stringify({
    periodo: 'Q4',
    ativosDiarios: 1280,
    retencao7d: '68%',
    observacao: 'Arquivo de exemplo para testar o leitor de código com numeração de linhas.',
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
  const studyPath = path.join(examplesRoot, 'estudo');
  const workPath = path.join(examplesRoot, 'trabalho');

  createStudyExample(studyPath);
  createWorkExample(workPath);

  const now = Date.now();
  data.spaces = [
    {
      id: 'example-study',
      mode: 'study',
      name: 'Estudos (Exemplo)',
      path: studyPath,
      isExample: true,
      createdAt: now,
      lastOpenedAt: now,
    },
    {
      id: 'example-work',
      mode: 'work',
      name: 'Trabalho (Exemplo)',
      path: workPath,
      isExample: true,
      createdAt: now - 1000,
      lastOpenedAt: now - 1000,
    },
  ];
  data.settings.examplesSeeded = true;
  return true;
}

module.exports = { seedExampleSpaces };
