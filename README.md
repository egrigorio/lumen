# Lumen

Super app de estudo para macOS: seus materiais da faculdade, notas, flashcards, quizzes e progresso em um só lugar.

- **Arquivos e notas**: navegue pelas pastas das cadeiras, abra PDFs, imagens, vídeos, código e notebooks; escreva notas em Markdown com `[[links]]`, LaTeX e backlinks.
- **Flashcards**: repetição espaçada, cartões escritos direto nas notas (`Pergunta :: Resposta`) ou gerados a partir de um arquivo com o Claude.
- **Quizzes**: múltipla escolha gerada a partir do material ou dos seus próprios cartões.
- **Agentes de IA**: servidor MCP embutido para o seu agente (Claude Code, Claude Desktop, Cursor…) ler os materiais e criar flashcards e quizzes como arquivos JSON, importados automaticamente. A tela "Agente de IA" traz o passo a passo.
- **Zip**: veja o conteúdo de arquivos `.zip` sem extrair.
- **Progresso**: XP, níveis, sequência diária, tempo de estudo automático, domínio por cadeira e pontos fracos.

## Uso

```bash
npm install
npm start
```

Na primeira execução, escolha a pasta de estudo (cada subpasta é uma cadeira). Para gerar um `Lumen.app`:

```bash
npm run dist
```

"Gerar flashcards" e "Gerar quiz" montam um prompt para colar no seu agente. Opcionalmente, "Gerar direto" usa o [Claude Code](https://claude.com/claude-code) instalado e autenticado na máquina.

## Atalhos

| Atalho | Ação |
|---|---|
| ⌘P / ⌘K | Abrir arquivo rapidamente |
| ⌘⇧F | Buscar no texto das notas |
| ⌘N / ⌘⇧N | Nova nota / novo flashcard |
| ⌘R | Revisar cartões do dia |
| ⌘E | Alternar leitura/edição da nota |
| ⌘1–4 | Início, Flashcards, Quizzes, Progresso |
| ⌘\ / ⌥⌘I | Barra lateral / inspetor |
| Espaço, 1–4 | Mostrar resposta e avaliar durante a revisão |

Detalhes de arquitetura e convenções: [AGENTS.md](AGENTS.md).
