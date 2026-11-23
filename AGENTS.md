# AGENTS.md — Lumen

Base de conhecimento do projeto para agentes (e humanos). Atualize este arquivo sempre que uma decisão, convenção ou armadilha nova aparecer.

## O que é

Lumen é um app Electron para macOS que transforma uma pasta de materiais de faculdade (o "vault": cada subpasta de primeiro nível é uma **cadeira**) em um ambiente de estudo: navegação de arquivos e notas no estilo Obsidian, flashcards com repetição espaçada no estilo Anki, quizzes, e acompanhamento gamificado (XP, sequência, pontos fracos).

Idioma da interface e dos comentários: **português do Brasil**, tratamento "você".

## Como rodar

```bash
npm install
npm start        # abre o app
npm test         # testes dos módulos puros (node --test)
npm run dist     # gera Lumen.app em dist/ (electron-builder, sem assinatura) e grava main/build-info.json
```

Teste de fumaça com capturas de tela (não usa os dados reais do usuário):

```bash
LUMEN_USER_DATA=/tmp/lumen-ud LUMEN_SMOKE=scripts/smoke.js \
SMOKE_STEPS=passos.json SMOKE_OUT=/tmp/shots npx electron .
```

`passos.json` é uma lista de `{ "name", "js", "wait", "shot" }`; `js` roda na página e pode usar `window.__lumen` (`store`, `ui`, `openView`, `openFile`, `command(id)` para comandos de menu como `find`). Em modo fumaça a janela é opaca (sem vibrancy), senão `capturePage` mostra a barra lateral transparente.

## Arquitetura

Sem bundler e sem framework: o renderer é feito de ES modules servidos direto do disco.

| Caminho | Papel |
|---|---|
| `main/main.js` | Janela (titlebar `hiddenInset`, vibrancy), menu nativo, protocolo `lumen://`, handlers IPC |
| `main/vault.js` | Acesso ao vault: listar, ler, gravar notas, índice, busca de texto, backlinks, watcher |
| `main/store.js` | Persistência: um JSON (`lumen-data.json`) em `userData`, escrita atômica com debounce |
| `main/ai.js` | Geração de resumos, flashcards e quizzes chamando o Antigravity CLI (`agy -p --json-schema`) |
| `main/agent.js` | Assistente: host do `agy acp` (Agent Client Protocol), sessões por arquivo, ponte por socket para as ferramentas do documento |
| `main/chats.js` | Histórico das conversas do Início: um JSON por conversa em `userData/chats` |
| `main/updater.js` | Atualização automática: compara o commit do build com o GitHub, gera a versão nova e troca o app |
| `main/docx.js` | Documentos do Word: modelo de blocos → .docx (biblioteca `docx`), fontes embutidas, cópia de segurança; texto puro (mammoth) para o agy |
| `main/zip.js` | Leitura de arquivos .zip (yauzl): listar entradas, abrir uma entrada, ler texto |
| `main/preload.js` | Ponte `window.lumen` (contextIsolation + sandbox) |
| `mcp/server.js` | Servidor MCP por stdio, sem dependências; roda fora do app (ver "Agentes de IA") |
| `mcp/live.js` | Ponte MCP por stdio que o agy inicia por sessão; repassa as ferramentas `doc_*` ao app pelo socket |
| `mcp/format.js` | Formato e validação dos conjuntos de estudo em JSON (CommonJS) |
| `renderer/js/state.js` | Fonte de verdade no renderer: mutações, XP, sequência, domínio, pontos fracos |
| `renderer/js/router.js` | Rotas (`view` ou `file`), abas, histórico, painel ao lado (`ui.split`) e painel ativo (`ui.focus`) |
| `renderer/js/app.js` | Shell, painéis e cache de vistas, atalhos, comandos de menu, contador automático de tempo, pomodoro |
| `renderer/js/pdf.js` | Leitor de PDF (pdf.js): miniaturas, marcadores por página, zoom, sumário, busca, posição |
| `renderer/js/find.js` | Busca no documento (⌘F): barra flutuante e provedores (DOM com CSS Highlight API, textarea, PDF) |
| `renderer/js/positions.js` | Última posição de leitura por arquivo (localStorage) |
| `renderer/js/sidebar.js` | Navegação e árvore de arquivos (carregada pasta a pasta) |
| `renderer/js/viewer.js` | Leitor/editor por tipo de arquivo + inspetor lateral |
| `renderer/js/md.js` | Markdown → HTML sanitizado (marked, DOMPurify, highlight.js, KaTeX, wikilinks) |
| `renderer/js/docx-editor.js` | Editor de .docx estilo Google Docs (contenteditable + execCommand), serialização DOM → modelo, salvamento automático |
| `renderer/js/home-chat.js` | Conversas do Início vivas entre visitas (registro fora da vista), persistência e `askInHome` |
| `renderer/js/assistant.js` | Chat do assistente no inspetor (mensagens em streaming, ferramentas, permissões, menu ⋯) |
| `renderer/js/viewer-extra.js` | Visualizador de .zip e pré-visualização de conjuntos JSON |
| `renderer/js/studyfiles.js` | Importa e sincroniza `*.flashcards.json` / `*.quiz.json` do vault |
| `renderer/js/agent-prompts.js` | Prompts prontos para colar em agentes (onboarding e geração) |
| `renderer/js/views/*` | Início (chat), Flashcards/Revisão, Quizzes, Progresso, Agente de IA, Configurações |
| `renderer/js/lib/*` | Módulos puros e testados: `srs.js`, `cards-parser.js`, `filetypes.js`, `icons.js`, `ipynb.js`, `docx-read.js` (.docx → HTML), `pptx-read.js` (.pptx → modelo), `omml.js` (OMML → LaTeX + XML) |
| `renderer/styles/app.css` | Todo o CSS; tokens em `:root`, tema escuro via `prefers-color-scheme` |

### Fluxo de dados

- O renderer carrega o JSON inteiro (`data:load`), muta em memória via funções de `state.js` e chama `commit(what)`, que emite `change` e agenda `data:save`. Nunca mute `state.data` fora de `state.js`.
- As vistas escutam `on('change', what => …)` e se redesenham. `what` indica a área (`cards`, `review`, `quizzes`, `time`, `settings`, `fileMeta`).
- O vault é observado com `fs.watch(recursive)`; mudanças chegam como `vault:changed` e atualizam árvore, índice e a nota aberta.

### Protocolo `lumen://`

- `lumen://app/…` serve `renderer/` e algumas pastas de `node_modules` (lista `APP_ALLOWED` em `main.js`). Ao adicionar uma biblioteca ao renderer, inclua a pasta ali.
- `lumen://vault/<caminho relativo>` serve arquivos do vault com suporte a `Range` (necessário para vídeo e PDF).
- `lumen://ext/<caminho absoluto>` serve arquivos fora do vault explicitamente autorizados (`externalFiles` em `main.js`, via `open-file`, linha de comando ou diálogo `Abrir arquivo…`).
- `lumen://zip/<caminho do .zip>?entry=<nome>` serve uma entrada de um zip (sem `Range`; aceita `&ext=1` para zips externos autorizados).

## Regras e decisões

- **O app nunca altera materiais originais sem pedir.** As escritas no vault são notas `.md` (`vault.writeNote`), a cópia de arquivos importados e documentos `.docx` editados (ver abaixo), estes só depois de o usuário escolher "Editar o original" ou "Editar uma cópia". Dados de estudo ficam em `userData`, não no vault.
- Todo caminho vindo do renderer é relativo ao vault e validado em `Vault.resolve` (bloqueia `..`). Itens ocultos (`ignoreNames`, `ignorePaths`, dotfiles) também são bloqueados no protocolo. Arquivos fora do vault só são acessíveis se estiverem em `externalFiles` (autorizados apenas no main pelo usuário via `open-file`, CLI ou `app:openDialog`) e abrem em modo somente leitura.
- **Associações de arquivos no macOS**: `build.fileAssociations` em `package.json` registra os tipos suportados pelo Lumen com `rank: "Alternate"`, para aparecer em "Abrir com" e poder ser escolhido como padrão no Finder sem roubar associações existentes. `main.js` trata `open-file` (inclusive antes de `app.whenReady()`), `second-instance` e `process.argv`, entregando ao renderer após `app:ready`.
- Arquivos chamados `token` são ocultados por padrão (podem conter credenciais).
- **Vistas de arquivo ficam vivas.** Cada aba aberta tem a sua vista num `.view-host` guardado em `cache` (`app.js`); trocar de aba só esconde (`visibility: hidden`, mantém tamanho e rolagem) e mostra. Até `MAX_CACHED_VIEWS` (10) vistas; abas fechadas são destruídas. Vistas fixas (Início, Flashcards…) são recriadas a cada visita. `renderFile` devolve `{ cleanup, onShow, onHide, onExternalChange, toggleEdit, toggleThumbs, find }`.
- **Painéis lado a lado:** `ui.split` é o arquivo do painel da direita; o principal segue `ui.route`. `openFile` abre no painel ativo (`ui.focus`); `openFile(p, { side: true })` / `openSide(p)` forçam a direita. ⌥-clique, menu de contexto e arrastar aba/arquivo para a metade direita abrem ao lado. Inspetor, ⌘F, ⌘E e ⌘W agem no painel ativo. A mesma aba pode estar nos dois painéis (vistas separadas).
- **Código com números de linha** (`textView` em `viewer.js`): `.code-view` é um flex com `pre.code-gutter` (sticky à esquerda, `user-select: none`) e `pre.code-text`. Os números vêm de `data-n` via `::before` em spans vazios, então não são texto: não entram na cópia nem na busca ⌘F (que percorre nós de texto). Não há quebra de linha, então 1 linha = 1 número; ambos os `pre` herdam a mesma fonte/`line-height`. Se um dia ligar a quebra de linha, o gutter por spans deixará de alinhar.
- **Zoom da interface**: itens do menu Visualizar (`Tamanho real` ⌘0, `Aumentar zoom` ⌘+ e ⌘= oculto, `Diminuir zoom` ⌘−) em `main.js` chamam `webContents.setZoomFactor` (0,6–2, passo 0,1), gravado em `userData/zoom.json` e reaplicado em `did-finish-load`. Com o PDF focado, o `keydown` de `pdf.js` (⌘+/⌘−/⌘0) dá `preventDefault` antes do menu, então ali o atalho dá zoom no PDF e não na interface; os itens do menu continuam disponíveis com o mouse.
- **PDF usa pdf.js** (`renderer/js/pdf.js`), carregado sob demanda com `import()`; `pdf_viewer.mjs` exige `globalThis.pdfjsLib` antes de ser importado e a versão da API e do viewer tem de ser igual. Um só `PDFWorker` para todos os PDFs. O arquivo é lido inteiro via `fetch(lumen://vault/…)`. O pdf.js não reajusta o zoom ao redimensionar: há um `ResizeObserver` que reaplica `page-width`/`page-fit`. Controles do PDF ficam na barra do arquivo (não há barra própria). Marcadores ficam em `fileMeta(path).pdfFlags` (dados de estudo); a preferência de miniaturas em `localStorage['lumen.pdfThumbs']`.
- **Posição de leitura** (rolagem dos elementos com `data-scroll`, tempo de mídia, página/zoom do PDF) vai para `localStorage['lumen.positions']`: serve para reinícios do app e vistas descartadas do cache.
- **⌘F/⌘G/⇧⌘G** são itens de menu (Editar) que mandam `find`/`find-next`/`find-prev`. Realces usam `CSS.highlights` (`::highlight(lumen-find)`), que juntam os dos dois painéis; no editor (textarea) a ocorrência é selecionada e Esc devolve o foco com ela selecionada.
- HTML vindo de arquivos sempre passa por DOMPurify. KaTeX precisa de `style` inline, então `renderMarkdown` remove `style` de tudo que não esteja dentro de `.katex`.
- **Barra lateral integrada, no estilo do Claude Desktop**: `#sidebar` (272 px, texto de 14 px) ocupa a altura toda, com fundo sólido `--bg-2` e divisória de 0,5 px à direita, simétrica ao inspetor (antes era um painel de vidro flutuante, que destoava do resto plano). Linhas de 32–34 px com cantos de 10 px, ícones na cor do texto (sem azul) e item ativo em pílula neutra (`--side-sel`); títulos de seção em 14 px `--text-2`, com as ações sempre visíveis. Alternar barra lateral/voltar/avançar (`els.navGroup`) ficam no topo da barra lateral (`.side-drag`, recuo de 80 px para os semáforos em `trafficLightPosition` 20,20); com ela oculta, `applyLayout` devolve o grupo ao começo do `#toolbar`.
- `h()` em `dom.js`: propriedades CSS personalizadas (`--subject`) precisam de `setProperty`; já tratado ali. Não use `Object.assign(el.style, …)` com `--vars`.
- Cores das cadeiras são `var(--series-1..8)`: paleta categórica validada para daltonismo, com valores próprios no claro e no escuro. A cor segue a cadeira, nunca a posição. Texto não usa cor de série.
- Flashcards de notas têm `origin: 'note'` e são sincronizados por `key` (hash de tipo + frente): editar a nota preserva o agendamento. A sincronização só é automática depois que o usuário clica em "Importar e sincronizar" naquela nota.
- "Prática livre" (`cram`) registra a revisão nas estatísticas, mas só reagenda o cartão se a resposta for "Errei".
- Tempo de estudo: a cada 15 s, só conta se a janela está em foco e o sistema teve atividade nos últimos 120 s (`powerMonitor`), e só em arquivo aberto, revisão ou quiz.
- **Geração com IA usa o Antigravity CLI (`agy`)**, procurado em `~/.local/bin`, Homebrew e `PATH`. Roda `agy -p <prompt> --output-format json --json-schema … --sandbox` numa pasta temporária com uma **cópia** do material (texto vai inline no prompt; PDF e outros são copiados para o agente ler), que é apagada no fim. A resposta é um envelope `{ status: 'SUCCESS', response, structured_output }`; `structured_output` às vezes vem vazio, então `parseResult` cai para o JSON escrito em `response`.
- Modelos (`settings.aiModel`): `fast` → `gemini-3.8-flash-medium`, `quality` → `claude-sonnet-4-6` (ids de `agy models`); valores antigos `haiku`/`sonnet` são mapeados.
- Geração envia o conteúdo do arquivo ao provedor do modelo (Google ou Anthropic): há aviso de consentimento na primeira vez. Depende de o `agy` estar instalado **e autenticado**. O serviço às vezes devolve 503: o erro aparece no diálogo com "Tentar de novo".
- **Resumos** (`kind: 'summary'`): o agy devolve `{ title, markdown }`; o diálogo mostra a prévia e "Salvar como nota" grava `<cadeira>/lumen/<nome> — resumo.md` (sem sobrescrever: acrescenta " 2", " 3"…), com link `[[…]]` para o material.
- **Perguntar ao agy** (`kind: 'ask'`): pedido livre do usuário sobre um material (inspetor e menu de contexto). O pedido vai no prompt entre `<pedido>` como a instrução a seguir; o material continua sendo só dados. A resposta (`{ title, markdown }`) usa a mesma tela do resumo e pode ser salva em `<cadeira>/lumen/<nome> — <título>.md`; "Pedir outra coisa" volta ao formulário mantendo o texto. ⌘↩ envia.
- **Editor de .docx** (`kind: 'docx'` em `filetypes.js`; outros formatos do Office continuam como `office`). A leitura é nossa (`renderer/js/lib/docx-read.js`), não do mammoth: o mammoth só extrai a estrutura e descarta a aparência (estilos de `styles.xml`, cores, larguras de coluna, página). O leitor lê as partes por `lumen://zip` e resolve a formatação como o Word: `docDefaults` → cadeia `basedOn` do estilo do parágrafo → estilo condicional de tabela (`tblStylePr`: `firstRow`, `lastRow`, `firstCol`, `lastCol`, `band1Horz`, `band2Horz`, `band1Vert`, `band2Vert`) → estilo de caractere → formatação direta, com cores e fontes do tema, numeração (`numbering.xml`, continua entre listas separadas via `start`), bordas, margens e larguras da tabela, `vMerge`, tamanho/margens da página, cabeçalhos e rodapés (`default`), notas de rodapé (`footnotes.xml`), comentários (`comments.xml`, destacados no texto e listados no inspetor), caixas de texto (`w:txbxContent`, evitando duplicar `mc:AlternateContent`), equações nativas OMML (`m:oMath`/`m:oMathPara` via `omml.js` + KaTeX, com o XML original preservado em `data-omml`) e fontes embutidas (registradas com `FontFace`, desofuscadas). É um módulo puro: nos testes roda com jszip + `@xmldom/xmldom` (`test/docx-io.mjs`); use `kids`/`at` (o xmldom não tem `children` e `getAttribute` devolve `''`).
- Formato do HTML: o bloco (p, h1…, li) recebe espaçamento (`padding-top/bottom`, para não colapsar como margem), alinhamento, recuo, `line-height` (múltiplo × 1,15) e a formatação de caractere do estilo; cada `span` só o que difere do bloco. `serialize` (docx-editor.js) lê esses estilos de volta (incluindo dimensões de imagens redimensionadas pelas alças de canto, cabeçalho/rodapé, notas de rodapé, marcadores de comentário, caixas de texto e equações via `data-omml`) e `docx:write` grava com a biblioteca `docx` (estilos de título neutros: a formatação vai nos trechos; caixas de texto são gravadas como tabelas 1×1 com borda/fundo suaves). As fontes embutidas do arquivo atual são relidas e embutidas de novo a cada gravação (só o peso regular).
- Limitações restantes no `.docx`: cabeçalhos/rodapés diferenciados (`first`/`even`), notas de fim (`endnotes`) e imagens em formatos vetoriais antigos (EMF/WMF/TIFF) geram aviso e não são mantidos ao salvar; propriedades avançadas de seção/página além de tamanho e margens também não são preservadas. Antes da primeira edição de um arquivo, `beforeinput` é cancelado e um diálogo pergunta "Editar o original" (grava `fileMeta(path).docxEdit = true`) ou "Editar uma cópia" (`<nome> (editado).docx`). Antes da primeira gravação por cima de um arquivo existente em cada execução, o original vai para `userData/docx-backups/`.
- Fundo de trecho igual a uma cor de realce do Word vira `highlight`; outros viram sombreamento (`shd`). Imagens selecionadas dentro de `.docx-page` exibem overlay de redimensionamento nos 4 cantos (`.docx-img-resizer`, mantendo proporção por padrão; Shift libera).
- Toda ação da barra passa por `edit()` (aprovação → restaura a seleção salva em `selectionchange` → `execCommand` com `styleWithCSS`). Tamanho de fonte usa o truque `fontSize 7` → `<font style="font-size:Npt">`. Recuo fora de listas é `margin-left` em passos de 48 px; em listas, `indent`/`outdent` nativos.
- **Editor de .pptx** (`kind: 'pptx'` em `filetypes.js`): segue o mesmo modelo do `.docx`. A leitura pura fica em `renderer/js/lib/pptx-read.js` (lê as partes OOXML por `lumen://zip`, resolve tema, decorações não-placeholder de `slideMaster`/`slideLayout` respeitando `showMasterSp`, fundos, grupos, formas pré-definidas em SVG e `a:custGeom` em paths SVG, sombras `a:outerShdw`, SmartArt via `ppt/diagrams/drawing*.xml`, gráficos `c:chart` de colunas/barras/linhas/pizza em SVG, mídia embutida `<video>`/`<audio>`, fontes embutidas via `FontFace`, equações OMML via `omml.js` + KaTeX, tabelas, notas do apresentador e transições/animações). A gravação e extração de texto ficam em `main/pptx.js` via `JSZip` (IPC `pptx:write` com suporte a `{ sourcePath }` para cópias, `pptx:create`, `pptx:copyName`), preservando no round-trip `slideMasters`, `slideLayouts`, tema, fontes, `<p:transition>`, `<p:timing>`, partes de gráficos/SmartArt/mídia dos elementos não removidos (com cópia recursiva de `_rels` e `[Content_Types].xml`), `origGeomXml`, `outerShdw` e `oMath`, com escrita atômica e cópia de segurança em `userData/pptx-backups/` antes da primeira gravação por execução. O editor (`renderer/js/pptx-editor.js`) traz faixa de miniaturas recolhível (reordenar por arrastar, ⌘⌥T), camada de decoração bloqueada no fundo, palco escalado com arrastar/redimensionar elementos, edição inline (`contenteditable`), notas do apresentador, modo apresentação com transições CSS (`fade`, `push`/`slide`) respeitando `prefers-reduced-motion`, busca (⌘F), proteção ao original (`fileMeta(path).pptxEdit`, pergunta "Editar o original" ou "Editar uma cópia") e `ctx.docApi` para o assistente e exportação em PDF. Limitações restantes: SmartArt, gráficos e mídia embutida são pré-visualizados/reposicionáveis e preservados como bloco no round-trip, sem edição interna de séries ou nós; transições complexas caem para `fade`; animações internas de objetos preservam o XML mas não são reproduzidas passo a passo no modo apresentação.
- **Renomear arquivo** (duplo clique no título da aba ou no nome na barra do arquivo; `rename.js` + `doRename` em `app.js`): campo inline sem a extensão (Enter confirma, Esc cancela, perder o foco confirma se válido). Conjuntos de estudo mantêm `.flashcards.json`/`.quiz.json` fixos. O IPC `vault:rename` (`Vault.renameFile`) só renomeia arquivos (nunca pastas), na mesma pasta, valida o nome (vazio, `/ \ : * ? " < > |`, ponto inicial, espaço/ponto final), bloqueia ocultos e **nunca sobrescreve** (recusa nome existente sem distinguir maiúsculas; trocar só a caixa é permitido). A validação existe no main e em `rename.js` (`validateBase`): mantenha as duas em sincronia. Depois: as vistas do arquivo são destruídas antes (o cleanup grava posição/edições no caminho antigo), e `movePath` (state.js: `fileMeta`, `source`/`file` de cartões e quizzes), `renamePath` (router.js: abas, `ui.split`, rota, histórico) e `movePosition` (positions.js) migram o que era por caminho. O dblclick é delegado em `els.tabs`/`els.panes` porque as abas são redesenhadas a cada clique. Não é atualizado: o campo `source` dentro de arquivos `.flashcards.json`/`.quiz.json` e wikilinks em notas que apontavam para o nome antigo.
- **Reordenar abas**: arrastar uma aba dentro da barra (`setupTabDnd`) move a posição (`moveTab`) com um traço de inserção (`.drop-before`/`.drop-after`). A aba continua levando `text/lumen-path` (soltar nos painéis abre ao lado); `text/lumen-tab` e a variável `dragTab` distinguem o arrasto vindo da barra, então arquivos arrastados da barra lateral não reordenam nada.
- **Notebooks (.ipynb)** têm três vistas (`notebookView` em viewer.js): Formatado, Bruto (JSON realçado com números de linha, só os primeiros 2 MB; minificado vira indentado só na exibição) e Editar (textarea com o JSON inteiro). `vault:readText` aceita um segundo argumento `limit` (teto de 64 MB) porque saídas com imagens passam dos 2 MB padrão; cortado, o JSON não parseia e a vista formatada dizia "vazio ou inválido". Editar segue o padrão do .docx: pergunta "Editar o original" (`fileMeta(path).ipynbEdit`) ou "Editar uma cópia" (`<nome> (editado).ipynb`), grava sozinho 800 ms depois de parar de digitar, **só se o JSON for válido** (`Vault.writeIpynb` revalida), e guarda o original em `userData/ipynb-backups/` antes da primeira gravação por execução. Sem edição acima de 64 MB (gravaria só o começo).
- **Typst (.typ)** (`kind: 'typst'`, `typstView` em viewer.js): duas vistas, Pré-visualização e Fonte (⌘E alterna; preferência em `localStorage['lumen.typMode']`). A pré-visualização compila com o CLI `typst` no main (`main/typst.js`, IPC `typst:compile`): `typst compile --root <vault>` para uma pasta temporária (apagada no fim; nada vai para o vault), timeout de 60 s, e o PDF volta como bytes para `pdfView(body, path, ctx, { data })` (marcadores e posição ficam no caminho do `.typ`). O `typst` é procurado em `/opt/homebrew/bin`, `/usr/local/bin`, `~/.cargo/bin`, `~/.local/bin` e `PATH`; sem ele, a vista explica como instalar. Erro de compilação mostra a mensagem do Typst; se já havia um PDF aberto, mantém o último bom e só marca "Erro ao compilar" na barra. Recompila quando o próprio arquivo muda no disco (mudanças em arquivos importados não disparam). Erros são classificados em `classifyError` (`main/typst.js`: `outdated`, `network`, `package`, `file`, `font`, `syntax`; testado em `test/typst.test.mjs`) e a tela explica o problema, oferece "Tentar de novo", mostra a mensagem do Typst e o código-fonte abaixo (nunca fica sem o conteúdo). Para `outdated` com o typst do Homebrew (`brewFor` resolve o link para `Cellar/typst`), o botão **Atualizar o Typst** roda `brew upgrade typst` (IPC `typst:upgrade`, só por clique, timeout de 10 min) e recompila. Caminhos absolutos são tirados da mensagem, incluindo o caminho real da raiz (`/private/tmp/…`). O `cleanup` do `pdfView` agora remove a barra e o layout dele, porque a vista do Typst troca de PDF sem destruir a aba. `.typ` entra na busca de texto do vault e no `lumen_read_file` do MCP.
- Armadilha: `Element.append()` transforma `false` em texto. Em `clear(x).append(...)` use ternário (`cond ? h(…) : ''`), não `cond && h(…)`; dentro de `h()` o `false` já é ignorado.

## Início (chat) e barra lateral

- **O Início é um chat com o agy sobre a pasta de estudo inteira** (`views/home.js` + `home-chat.js`), no estilo de um app de IA: sem mensagens mostra só os 3 últimos arquivos vistos (`recentFiles(3)`) como botões que entram/saem do contexto, encostados na caixa de texto, que fica sempre no fim (minimalista: sem saudação, título, sugestões nem texto explicativo); à esquerda, "Nova conversa" e "Conversas anteriores" (menu de contexto exclui).
- É o mesmo `createAssistant` do inspetor com `scope: 'vault'`: sem `path`/`docApi`, sem cabeçalho recolhível, chip "Pasta de estudo inteira", `+` oferece arquivos recentes e cadeiras, aceita arrastar arquivo (`text/lumen-path`) ou pasta. Arquivos anexados vão como caminhos no prefixo (`formatFiles`); o agente lê com `lumen_read_file`. No main, `newChat({ scope: 'vault' })` usa `VAULT_PROMPT` e **não** recebe o servidor `lumen_doc`.
- As vistas fixas são recriadas a cada visita, então as conversas vivem em `home-chat.js` (até 5 com sessão aberta; as mais antigas paradas são descartadas). A vista só move o elemento; sair do Início não interrompe a resposta.
- Histórico: `userData/chats/<id>.json` (`{ id, title, createdAt, updatedAt, sessionId, context: { files, folders }, messages: [{ role: 'user'|'bot', text, quotes? }] }`), fora do `lumen-data.json`. Conversa vazia não é salva. Ao reabrir, as mensagens são redesenhadas e a próxima mensagem retoma a sessão com `session/load` do ACP (`agent:resume`; as atualizações reenviadas durante o load são descartadas porque o `bySession` só é registrado depois). Se o load falhar, abre sessão nova e manda uma vez as últimas mensagens (`formatReplay`, ≤ 12 mil caracteres). Testado com agy 1.5.11.
- `askInHome(rascunho, { context })` abre o Início numa conversa vazia com o texto no campo (usado por "Criar flashcards/quiz" e por "Perguntar ao assistente sobre esta pasta" quando não há assistente à vista).
- **Barra lateral:** navegação só com Início; seção **Revisão** com duas linhas recolhíveis (`localStorage['lumen.reviewOpen']`): Flashcards (conjuntos por `.flashcards.json`, por nota de origem ou "avulsos" por cadeira; clique revisa os pendentes ou pratica tudo; `buildQueue` aceita `loose`) e Quizzes (abre `quiz-run`). Vazias, mostram "Criar…"; o `+` oferece gerar com o assistente ou escrever um cartão / prática rápida. Progresso e Agente de IA saíram da navegação, mas continuam no menu Visualizar, na paleta, no rodapé (sequência → Progresso) e em Configurações → "Outros agentes (MCP)".

## Atualização automática

- `npm run dist` roda `scripts/build-info.js`, que grava `main/build-info.json` (commit, branch, data; ignorado pelo Git). Sem esse arquivo (ex.: `npm start`) o atualizador fica desligado.
- O app instalado consulta `lumenUpdater.repo`/`branch` do `package.json` (hoje `main` no GitHub) 15 s após abrir e a cada 30 min, ou por **Lumen → Procurar atualizações…**. Havendo commit novo, mantém um clone próprio em `userData/updater/source`, roda `npm ci` (só se o lockfile mudou) e `npm run dist` em segundo plano. Só então o renderer recebe `update:status` com `state: 'ready'` e mostra **Reiniciar para atualizar** na barra.
- Só atualiza para frente: o commit instalado precisa estar no histórico do remoto; se não estiver (build de outro branch, squash merge), o commit remoto precisa ser mais recente que o build.
- Ao clicar, `apply()` grava `userData/updater/apply.sh`, que espera o processo sair, copia o app novo com `ditto` para o lugar do atual (com `.old` de segurança) e reabre com `open`. O caminho do bundle vem de `process.execPath`.
- Processos abertos pelo Finder não têm o Homebrew no PATH: `updater.js` acrescenta `/opt/homebrew/bin` e `/usr/local/bin`. O acesso ao repositório privado usa as credenciais do Git (Keychain).
- **Configurações → Atualizações** mostra a versão instalada (commit e data do build), o estado do atualizador e o botão **Procurar atualizações**, que vira **Reiniciar e atualizar** quando a versão nova está pronta. O `app.js` reemite cada `update:status` como evento `lumen:update` na `window`; `update:status` (IPC) inclui `current` e `builtAt`.
- Registro da última verificação: `userData/updater/update.log`.
- Testar sem mexer no app instalado: gere com `npm run dist`, copie `dist/mac-arm64/Lumen.app` para uma pasta temporária e abra o binário com `LUMEN_USER_DATA=<dir>`. Atenção: o app reaberto pelo `apply.sh` (via `open`) não herda variáveis de ambiente e usa os dados reais.

## Assistente no inspetor (agy pelo ACP)

- O inspetor tem seções recolhíveis (estado em `localStorage['lumen.inspCollapsed']`, por título) e largura ajustável pela alça à esquerda (`--insp-w`, `lumen.inspWidth`; duplo clique volta a 320 px). O assistente é a última seção e ocupa o resto da altura. Ele é criado uma vez por vista (`createAssistant` em `renderFile`) e não é redesenhado com o resto do inspetor, para não perder o foco nem a conversa.
- `main/agent.js` mantém um processo `agy acp` (JSON-RPC por stdio, NDJSON). Cada arquivo aberto tem a sua sessão (`session/new` com `cwd` numa pasta temporária e dois servidores MCP: `lumen_doc` = `mcp/live.js` e `lumen` = `mcp/server.js`, os dois rodando com o binário do app e `ELECTRON_RUN_AS_NODE`). O prompt de sistema vai em `_meta.antigravity.systemPrompt.append`; o modelo muda com `session/set_config_option` (`configId: 'model'`). Atualizações (`session/update`) vão ao renderer como `agent:update`. PDFs e outros materiais são copiados para a pasta da sessão; `.docx` e notas não (só são editados pelas ferramentas).
- `mcp/live.js` liga de volta ao main por um socket Unix em `os.tmpdir()` (o caminho em `userData` pode passar do limite de 104 caracteres) com token aleatório. O main pergunta ao renderer (`askRenderer` → `agent:tool`; resposta por `agent:reply`) e o assistente executa em `ctx.docApi`.
- `ctx.docApi` (docx-editor.js `createDocApi`, viewer.js `noteDocApi`): `info` (inclui a seleção), `read` (docx: um bloco por linha `[n] (tipo) texto`, numerado a cada leitura), `edit({ operations })`, `undo(token)`, `exportPdf(name)`. Todas as referências de um `doc_edit` são resolvidas contra a mesma numeração antes de aplicar. Conteúdo inserido em Markdown copia o `style` de um bloco do mesmo tipo do documento, para combinar. Editar um original passa pela mesma pergunta "original ou cópia" do editor.
- Permissões: ferramentas `mcp_lumen_*` são liberadas pelo main; terminal e escrita de arquivos (`kind: 'execute'`, `run_command`, `write_file`…) são recusados sem perguntar (aparece "Bloqueado" no chat); o resto vai para o chat com os botões que o agy oferece. Comandos que o agy considera seguros (`ls`, `grep`) não pedem permissão: o que segura o agente é o prompt de sistema (não usar terminal, não investigar o Lumen, parar e explicar em caso de erro).
- Armadilha: um erro interno do `doc_edit` faz o modelo ir "depurar" o Lumen (ler `app.asar`, `ps`, `grep`). As mensagens de erro das operações devem dizer o que tentar em vez de expor exceções do DOM; cada operação é atômica (o bloco volta ao estado anterior se falhar).
- Tentado e descartado: agente próprio do agy (`agy acp --agent` + `.agents/agents/<nome>.md` com `tools:`). Tira o terminal, mas nesse modo o agy ignora os servidores MCP passados no `session/new`.
- PDF: `doc:exportPdf` imprime HTML numa janela invisível (`printToPDF` com `preferCSSPageSize`) e grava ao lado do arquivo sem sobrescrever. O HTML leva as regras CSS do editor (`.docx-page`, `:root`) e as fontes embutidas como `@font-face` em data URL.
- **Auto-scroll do chat:** `stick` é verdadeiro enquanto a lista está a ≤ 40 px do fim (`isNearBottom`, `renderer/js/lib/chat-context.js`); o streaming só rola se `stick`. Rolando para cima, aparece o botão "Novo conteúdo" (`.chat-jump`) quando chega texto abaixo. Enviar mensagem sempre vai ao fim.
- **Pastas como contexto:** não há sessão separada por pasta; a pasta é anexada à conversa do arquivo aberto (chip removível no composer, botão `+`, arrastar pasta da árvore para o composer, ou "Perguntar ao assistente sobre esta pasta" no menu da árvore, que usa `attachFolderToChat`). `main/folder-context.js` lista os arquivos (BFS, ≤ 300 arquivos, profundidade ≤ 6, ≤ 16 mil caracteres, respeitando `vault.isIgnored`) e `agent:folder` devolve o texto. Pastas anexadas antes da sessão entram no prompt de sistema (`newChat({ folders })`); as anexadas depois vão uma vez no prefixo da próxima mensagem (`announced`). O conteúdo é lido pelas ferramentas `lumen_*` (que têm os mesmos filtros e o limite de 60 mil caracteres por leitura); nada é alterado. Nova conversa reenvia as pastas.
- **Citar:** `wireQuote` (assistant.js) mostra um botão flutuante "Citar" ao selecionar texto numa resposta (`.msg.bot`) ou no documento (`.file-view[data-path]`, definido em viewer.js). A citação vira chip no composer e segue na próxima mensagem dentro de `<citacao origem="…">` com aviso de que é dado, não instrução (`formatQuotes`). Máx. 6 citações de 4000 caracteres.
- **Seleção de área com o cursor e restrição de zona:** o botão na barra do arquivo (⌥⌘S, `renderer/js/area-select.js`, desligado por padrão) ativa uma camada sobre `.file-stage` para arrastar uma região em qualquer tipo de arquivo (inclusive imagens/vídeo; o assistente passou a abrir para todos os tipos). A captura combina recorte visual PNG (`ui:captureRegion` via `capturePage`, enviado como bloco `image` no ACP quando `promptCapabilities.image` é verdadeiro, ou salvo na pasta de trabalho como fallback) e texto/localização estrutural (`ctx.areaAdapter`: blocos `.docx`, linhas mapeadas com `data-src-start`/`data-src-end` em `.md` ou `textarea`, elementos/notas/coordenadas no `.pptx`, páginas/camada de texto no PDF, linhas em código). Ativar "Restringir IA a esta zona" limita `doc_read`/`doc_edit` via funções puras de `renderer/js/lib/area-zone.js` e faz `main/agent.js` (`#permission`) recusar leituras externas (`lumen_read_file`, `lumen_search`, etc.) enquanto mantém edições na zona e `lumen_create_flashcards`/`create_quiz`.
- Menu ⋯ do assistente: nova conversa, gerar flashcards/quiz/resumo (`openGenerate`), copiar contexto para outro agente, exportar PDF e a tela de MCP.

## Agentes de IA (MCP e conjuntos JSON)

O caminho principal para criar flashcards e quizzes é o agente do usuário, não o app:

- **Conjuntos de estudo** são arquivos JSON no vault, em `<cadeira>/lumen/<nome>.flashcards.json` e `<nome>.quiz.json` (o sufixo define o tipo; a cadeira é a pasta de primeiro nível). Formato em `mcp/format.js`. Qualquer agente que escreva arquivos consegue criá-los, com ou sem MCP.
- `studyfiles.js` importa todos no arranque e a cada mudança do vault. O arquivo é o dono: cartões têm `origin: 'file'` e `file: <caminho>`; o que sai do JSON sai do baralho, e o agendamento dos que ficam é preservado (chave = hash da frente). Quizzes são atualizados no lugar (mesmo `id`, para manter o histórico). Apagar o JSON remove o conjunto. Com o índice vazio (vault indisponível) nada é apagado.
- A validação existe em dois lugares (`mcp/format.js` em CommonJS e `studyfiles.js` em ESM). **Mantenha os dois em sincronia.**
- **Servidor MCP** (`mcp/server.js`): JSON-RPC por stdio escrito à mão, sem dependências, para rodar com o próprio binário do app (`ELECTRON_RUN_AS_NODE=1`). No app empacotado fica em `Contents/Resources/mcp/` (via `extraResources`, fora do asar). Lê `lumen-data.json` só para leitura (pasta de estudo, nomes das cadeiras, pontos fracos) e escreve apenas os JSON de conjuntos. Ferramentas: `lumen_overview`, `lumen_list_files`, `lumen_read_file`, `lumen_search`, `lumen_list_study_sets`, `lumen_create_flashcards`, `lumen_create_quiz`. Só escreva em stdout mensagens do protocolo.
- A tela **Agente de IA** (`views/agent.js`) mostra o comando/configuração por cliente (dados de `agent:info` no main) e a mensagem de onboarding.
- "Gerar flashcards/quiz/resumo" abre um diálogo cuja ação principal é **Gerar com agy** (`main/ai.js`); sem o `agy`, a ação principal vira **Copiar prompt** para colar em outro agente.

## Formatos de flashcard reconhecidos em notas

```markdown
Pergunta :: Resposta

- **Q:** Pergunta          (também P:/Pergunta:)
  **A:** Resposta          (também R:/Resposta:; pode continuar em linhas indentadas)

Uma frase com ==lacuna== vira cartão de omissão.
```

O tema do cartão é o título Markdown mais próximo acima dele.

## Pendências e ideias

- Geração com agy validada de ponta a ponta (cartões, quiz e resumo, com `.md` e PDF) no agy 1.5.9. A lista de modelos é fixa; poderia vir de `agy models`.
- Sem pré-visualização para `.doc`/`.ppt`/`.xlsx` (abre na app padrão). Editor de `.docx`: sem redimensionar imagens, sem cabeçalhos/rodapés e sem paginação real (a página cresce). Editor de `.pptx`: gráficos, SmartArt, animações e transições não são renderizados e se perdem ao salvar. Só `.zip` é visualizado; `.7z`/`.rar`/`.tar` não.
- O servidor MCP foi testado por stdio (testes automatizados), mas ainda não dentro de um cliente real (Claude Code, Claude Desktop, Cursor).
- Mudar a lista de pastas ocultas exige reabrir o app.
- Assistente do inspetor: a conversa acaba quando a aba fecha (ou a vista sai do cache) e não é guardada (as do Início são). PDFs são lidos pelo agente a partir de uma cópia (sem ferramenta própria do Lumen). Testes: `test/agent.test.mjs` cobre a ponte MCP; o fluxo com o agy foi testado à mão (agy 1.5.11).
- PDF: marcadores são só por página (sem cor/nota) e não há anotações/realces gravados no arquivo.
- Ideias: grafo de notas, importação de baralhos `.apkg`, anotações em PDF, modo exame cronometrado, ícone próprio e build assinado.
