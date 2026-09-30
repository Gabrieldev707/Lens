# LENS — Arquitetura e decisões (ADRs)

Fonte de verdade do produto: [`LENS_SPEC_v1.0.md`](./LENS_SPEC_v1.0.md).
Este documento registra **como** o spec é implementado e **por que** certas escolhas
foram feitas quando o spec deixa espaço, ou quando uma parte dele é tecnicamente
problemática. Toda decisão aqui é subordinada ao spec.

Princípio técnico (spec §72): **Persist state, retrieve selectively, stream early, keep the video central.**

---

## Visão geral

```text
┌──────────────────────── apps/desktop (Tauri v2) ────────────────────────┐
│ React 19 + TS + Tailwind v4 + Zustand                                   │
│  player (YouTube IFrame API) · companion · timeline · voice · diagrams  │
│  stores: ui / player / session / voice / companion / persistence        │
└───────────────┬─────────────────────────────────────────────────────────┘
                │ HTTP JSON + SSE (turnos em streaming)   127.0.0.1 only
┌───────────────▼──────────── services/api (Node 24 + Fastify 5) ──────────┐
│ modules: videos · transcripts · sessions · companion · retrieval ·      │
│          memory · markers · voice · quizzes · hypotheses · settings ·   │
│          telemetry                                                      │
│ ai/: OpenAI (Responses API gpt-6-luna, gpt-transcribe, embeddings, TTS) │
└───────────────┬─────────────────────────────────────────────────────────┘
                │ pg
┌───────────────▼─────────────────────────────────────────────────────────┐
│ PostgreSQL 17 + pgvector (HNSW, cosine) — docker compose, porta 5433    │
└─────────────────────────────────────────────────────────────────────────┘

packages/schemas  contratos zod compartilhados (DTOs, eventos SSE, settings, diagramas)
packages/domain   lógica pura compartilhada (tempo, intents/comandos de voz, dêixis)
```

---

## ADR-001 — Monorepo e fronteiras de pacote

**Decisão.** pnpm workspaces com `apps/desktop`, `services/api`, `packages/schemas`,
`packages/domain`.

**Por quê.** O spec (§58) sugere ~10 pacotes (`ui`, `player`, `voice`, `ai`, `memory`,
`retrieval`, `diagrams`, `telemetry`...). Criar todos agora seria overengineering: a
maioria tem um único consumidor. Regra adotada: **um pacote só existe quando tem ≥2
consumidores**. `schemas` (contratos API ↔ desktop) e `domain` (parser de intents
usado no cliente para comandos instantâneos e no servidor para roteamento de modo)
atendem a regra. Os demais existem como módulos dentro do app/serviço
(`services/api/src/modules/*`, `apps/desktop/src/features/*`) e podem ser extraídos
sem mudança de interface.

Pacotes internos exportam o código-fonte TS (sem build próprio); a API é empacotada
com tsup e o desktop com Vite.

## ADR-002 — YouTube dentro do Tauri: erro 153 → `tauri-plugin-localhost`

**Problema (spec §38 assume que o IFrame API “simplesmente funciona”).** Em builds de
produção o Tauri serve o frontend por `tauri://localhost` (macOS) / `http://tauri.localhost`
(Windows). Desde 2025 o player embutido do YouTube exige um HTTP Referer válido e
responde com **Error 153 (“Video player configuration error”)** — ver
[tauri-apps/tauri#14422](https://github.com/tauri-apps/tauri/issues/14422). Em dev
funciona (Vite serve em `http://localhost`), o que mascara o problema.

**Decisão.** Usar o plugin oficial `tauri-plugin-localhost` em builds de produção: o
frontend passa a ser servido por `http://localhost:<porta>`; o iframe usa
`referrerpolicy="strict-origin-when-cross-origin"` e `origin` no `playerVars`.

**Trade-off.** O conteúdo fica acessível numa porta local. Mitigação: nenhuma
permissão IPC perigosa é exposta (capabilities mínimas) e a API continua com CORS
restrito + header obrigatório (ADR-007).

## ADR-003 — Aquisição de transcript

**Problema.** O spec (§8.1) pede “captions existentes se confiáveis; senão pipeline de
transcrição”. Não existe API oficial do YouTube para baixar legendas de vídeos de
terceiros (a Data API exige OAuth do dono do vídeo). Testado em 2026-09-27:

| Via | Resultado |
|---|---|
| InnerTube `get_transcript` (youtubei.js `getTranscript`) | **HTTP 400** |
| InnerTube player, clientes WEB/MWEB/TV | `UNPLAYABLE`, sem caption tracks |
| InnerTube player, clientes **IOS/ANDROID** + timedtext `fmt=json3` | **OK** (ex.: aula de 1h56 → 5 909 eventos com tempo) |

O caminho “pipeline de transcrição” para YouTube exigiria baixar o áudio do vídeo, o
que contraria os termos da plataforma e o próprio spec (§7.2: “Do not design V1 around
bypassing ... platform controls”).

**Decisão.** Arquitetura de *providers* em ordem de prioridade:

1. `YouTubeCaptionsProvider` — youtubei.js (mantido pela comunidade) com clientes
   IOS → ANDROID; escolhe a faixa manual no idioma falado, senão ASR.
2. `ManualTranscriptImport` — importação de VTT/SRT pelo usuário. **Sempre disponível**,
   é o fallback robusto exigido por §65 (“Transcript unavailable → offer import path”).
3. (Futuro, spec §7.3) mídia local + `gpt-transcribe` — áudio de propriedade do usuário.

O transcript é buscado **uma vez** e persistido (segmentos brutos + chunks com
embeddings), então uma quebra futura do endpoint não afeta vídeos já ingeridos.
Esse é o único ponto do produto que depende de API não oficial — está isolado atrás
de uma interface e tem fallback manual.

## ADR-004 — Transporte de streaming: SSE sobre POST

**Decisão.** Cada turno do companion é um `POST /v1/sessions/:id/turns` cuja resposta é
`text/event-stream`. O cliente lê via `fetch` + `ReadableStream`; cancelar = abortar o
fetch (o servidor propaga o abort para a OpenAI).

**Por quê.** O spec (§37.4) diz “WebSocket *where needed*”. O turno é unidirecional
(pedido → stream de eventos), então SSE entrega o mesmo resultado com menos estado
(sem reconexão, sem roteamento de mensagens, funciona com CORS/HTTP normal).
WebSocket/WebRTC ficam reservados para áudio ao vivo (transcrição parcial), onde são
de fato necessários.

## ADR-005 — Saída do companion: texto em streaming + ferramentas estreitas + reflexão pós-turno

**Problema.** §39 pede metadados estruturados (modo, confiança, referências, ações,
candidatos a memória) “junto” da resposta, mas §9.3/§32 exigem streaming de texto.
Gerar um JSON único impede mostrar tokens ao usuário cedo.

**Decisão.**
- **Caminho crítico:** Responses API com `stream: true`. O texto é transmitido
  imediatamente. Ações do modelo usam **function calling com ferramentas estreitas e
  tipadas** (§60): `seek_video`, `render_diagram`, `create_marker`, etc. Referências de
  tempo aparecem no texto como `[mm:ss]` e viram chips clicáveis na UI.
- **Fora do caminho crítico (reflexão pós-turno):** após a resposta terminar, uma
  chamada barata com *structured output* (json_schema) atualiza título/resumo da thread,
  detecta hipóteses, perguntas abertas e candidatos a memória segundo a política §40.
  O usuário já leu a resposta; a reflexão chega como eventos adicionais no mesmo stream.

Isso mantém TTFT baixo e ainda persiste o estado que torna a retomada possível.

## ADR-006 — Banco: SQL puro, migrations versionadas, sem ORM

**Decisão.** `pg` + repositórios tipados + migrations em `.sql` numeradas, aplicadas por
um runner próprio (tabela `schema_migrations` com checksum; cada migration numa
transação; checksum divergente = erro).

**Por quê.** O núcleo do LENS são consultas pgvector/HNSW e janelas temporais
(`start_ms`/`end_ms`), que ficam mais claras em SQL. ORMs populares tratam `vector` como
tipo não suportado ou exigem extensões. A abstração exigida pelo spec (§10.5) é
`MemoryStore` — implementada como `PgVectorMemoryStore`.

Dimensão do embedding (1536, `text-embedding-3-small`) é fixada na migration e
**verificada na inicialização** contra a configuração; divergência aborta o boot.

## ADR-007 — Postura de segurança local (V1 pessoal)

- API escuta **somente em 127.0.0.1**.
- Chave da OpenAI só no backend (`services/api/.env`); nunca no frontend (§54).
- CORS com allowlist (origens do Tauri e do Vite dev) + header obrigatório
  `X-Lens-Client`, o que força preflight e bloqueia CSRF de páginas web arbitrárias
  contra `localhost`.
- Usuário único semeado (`users`), mas todas as tabelas têm `user_id` para permitir
  auth real depois (§37.3 lista auth como responsabilidade futura do backend).
- Áudio do microfone **não é persistido** (§54): o upload vai da memória direto para
  a transcrição; só o texto é salvo.

## ADR-008 — Toolchain

- **TypeScript 6.0.x**, não 7.x: o TS 7 (port nativo) é `latest` no npm, mas
  `typescript-eslint` exige `<6.1`. Reavaliar quando houver suporte.
- Node 24, pnpm 11, Vite 8, React 19, Tailwind 4, Fastify 5, Zod 4, Vitest 5.
- Testes de integração rodam contra PostgreSQL real (banco `lens_test`), não mocks.
- Embeddings/LLM atrás de interfaces (`EmbeddingProvider`, `CompanionModel`); os testes
  usam dublês determinísticos. Funcionalidade que só foi validada com dublê é
  reportada como **não validada end-to-end**.

## ADR-009 — Modelos e custos são configuração

Nomes de modelos, esforço de raciocínio por modo e preços vivem em
`services/api/src/config/ai.ts` (sobrescrevíveis por env), nunca na lógica de domínio
(§33.1, §57). Custos por turno são calculados a partir dessa tabela e gravados na
telemetria local.

| Papel | Modelo (default) |
|---|---|
| Companion | `gpt-6-luna` (effort `none`/`low`; `medium` em debate, síntese, desafio) |
| Transcrição de gravação | `gpt-transcribe` (com `keywords` de terminologia, §6.2) |
| Transcrição ao vivo | `gpt-live-transcribe` (WebRTC + client secret efêmero) |
| Embeddings | `text-embedding-3-small` (1536) |
| Voz | `gpt-4o-mini-tts` |

## ADR-010 — Transcript em dois níveis e retrieval filtrado

- **Segmentos** (`transcript_segments`, frases de poucos segundos) servem a janela temporal
  exata e a transcrição sincronizada na UI. **Chunks** (`transcript_chunks`, 20–60 s,
  overlap ~5 s) servem a busca semântica.
- Legendas automáticas (ASR) do YouTube são *rolling captions* sem pontuação: o tempo de
  cada linha esconde as pausas da fala. Reconstruímos frases a partir do tempo de cada
  palavra (`tOffsetMs`), preservando pausas reais como fronteiras de chunk. Medido na aula
  de 1h56: chunks com média 40,5 s (mín. 35,1, máx. 60,2 com overlap), contra média 64 s
  antes da correção.
- Toda busca vetorial é filtrada (por vídeo, por usuário). Usamos o *iterative index scan*
  do pgvector ≥ 0.8 (`hnsw.iterative_scan = relaxed_order`, definido na conexão) para que o
  filtro não reduza o número de resultados; o resultado é reordenado por distância.
  Parâmetros do HNSW (`m`, `ef_construction`) ficam no default até haver benchmark real (§36).
- Cada trecho semântico carrega `watched` (já assistido ou não), para o companion distinguir
  "já apareceu no vídeo" de "vai aparecer mais à frente" (§41).

## ADR-011 — Retomada, thread e memória

- **Thread (§14) mantida por reflexão pós-turno** (ADR-005): `continue` / `new` / `resolve`, com
  título curto e resumo escrito *para a retomada* ("A gente estava discutindo…"). Falha na
  reflexão nunca bloqueia a resposta; a thread apenas não muda. A reflexão não é cancelada
  quando o cliente fecha o stream, para o estado não ficar inconsistente.
- **Retomada (§12.2)** em uma chamada (`/v1/sessions/resume-candidate`): posição, thread,
  última pergunta, transcrição local e o ponto de "Começar de antes" (início do capítulo
  se estiver a ≤ 10 min, senão −2 min). O card de retomada é o único momento "enfático" da UI.
- **Posição**: sincronizada ao pausar/seek/fim e a cada 5 s tocando, com cache local síncrono
  no `pagehide`; escritas carregam o horário de observação, então uma escrita atrasada nunca
  vence uma mais nova (§64).
- **MemoryStore (§10.5)**: `PgVectorMemoryStore` atrás da interface. O vetor da pergunta é
  calculado uma vez e serve transcrição **e** memória em paralelo. Memórias criadas sem
  chave ficam com `embedding NULL` e são preenchidas depois (`backfillEmbeddings`).
- **Política anti-poluição (§40)** nesta fase: só entram na memória insights salvos
  explicitamente e o resumo de sessão; regenerar o resumo **substitui** a memória anterior.

## ADR-012 — Estudo ativo: diagramas, quiz e modos conversacionais

- **Strict structured outputs não aceitam `maxLength`/`minLength`** (docs 2026-09: strings só
  `pattern`/`format`; arrays `minItems`/`maxItems`). Como as ferramentas vão em todo turno, um
  keyword inválido derrubaria *todos* os turnos. Decisão: schemas enviados ao modelo não usam
  limites de string; o zod no servidor **recorta** textos longos em vez de rejeitar o diagrama.
  Um teste (`tools.test.ts`) percorre todos os schemas enviados e falha em keyword não suportado.
- **Diagramas (§19 nível 1)**: o modelo preenche um spec tipado (flow com grupos = trust
  boundaries, sequence, timeline, matrix, comparison); o app faz layout puro (camadas por caminho
  mais longo, ordenação por baricentro, arestas de retorno contornadas) e desenha SVG/HTML
  controlado. Nada gerado pelo modelo vira markup. Cada diagrama tem texto alternativo (§66).
- **Quiz (§22, §44)**: só pergunta sobre o que já foi assistido; a chave de resposta nunca vai ao
  cliente antes da tentativa; múltipla escolha é corrigida de forma determinística (sem chamada
  ao modelo); respostas abertas recebem feedback do §44.3 (certo / faltou / confusão / onde rever).
- **Pontos fracos seletivos (§40)**: no fim do quiz, no máximo **um** ponto fraco, e só quando há
  lacuna real (tudo certo → nenhuma chamada, nenhuma memória). Um ponto fraco que se repete é
  **fundido** (similaridade ≥ 0,85, a calibrar com embeddings reais) e ganha importância, em vez
  de virar outra memória.
- **Modos conversacionais (§20, §23)**: debate continua entre mensagens até o usuário sair (frase
  ou botão "Sair do debate"); depois de uma pergunta de quiz/explain-back a próxima mensagem é
  avaliada; responder a um desafio vira debate. Decidido por `resolveMode` (domínio, testado).
- **"Eu viajei" (§27)**: janela temporal de 5 min em vez de 2; o modelo sugere o ponto de replay
  via `seek_video(auto=false)`; a UI oferece "Recap de 20 segundos" e "Continuar mesmo assim".
- **Next step (§25)**: só nesse modo o contexto recebe `<study_signals>` (pontos fracos, erros de
  quiz, incertezas e perguntas abertas do último resumo, linhas de raciocínio, outros vídeos).

## ADR-013 — Memória longa seletiva (Fase 7)

- **Onde vive cada coisa.** Hipóteses (§15) e perguntas abertas (§16) têm tabelas próprias, no
  nível do usuário (viajam entre vídeos, §11.3), com embedding. Hipóteses guardam o **histórico de
  eventos** (criada / apoio / contestação / revisão / aposentada / reaberta, com formulação anterior
  e motivo), matéria-prima do Thought Trail (§48). Threads ganharam embedding do título + resumo
  para recuperar linhas de raciocínio antigas por significado.
- **Quem escreve.** A reflexão pós-turno (ADR-005) propõe; o servidor **filtra de novo**, sem
  confiar no modelo: referências só a itens que estavam no contexto (H1/Q1), quase-duplicatas
  fundidas ou ignoradas (≥ 0,85), candidatos fracos descartados (importância < 0,5, exceto pedido
  explícito), o mesmo veredito na mesma sessão não gera evento novo, no máximo 2 itens por tipo por
  turno. O padrão é **não guardar nada**. O usuário edita/aposenta hipóteses, resolve/dispensa
  perguntas e remove memórias; desligar "memória" nos ajustes impede leitura e escrita.
- **Quem lê.** Um único vetor da pergunta alimenta, em paralelo: transcrição, memórias do vídeo e
  globais, hipóteses, perguntas abertas e estudo anterior de outros vídeos. Conexões com outros
  vídeos só entram com similaridade alta (0,5); um pedido explícito de recall ("lembra daquela
  aula…") amplia a busca (0,3, até 5 itens) e, se nada aparece, o contexto diz isso e o companion
  responde "Não encontrei…" (§65). Ranking §42: similaridade (0,75) + recência (0,1, meia-vida
  45 dias) + importância (0,15).
- **Reabrir outro vídeo (§42.7)**: ferramenta `offer_reopen` que só aceita rótulos S1…; o servidor
  resolve vídeo e timestamp — o modelo nunca produz ids.
- **Pergunta aberta resgatada pelo conteúdo (§16)**: enquanto o vídeo toca, o cliente pergunta a
  cada ~20 s (se a posição mudou ≥ 30 s); o servidor compara o embedding do chunk atual com as
  perguntas abertas **em SQL, sem chamada de API**; nunca na sessão em que a pergunta nasceu e no
  máximo uma vez por sessão.
- **Sem chave**: hipóteses/perguntas do vídeo ainda entram no contexto (lista simples); tudo que foi
  escrito sem embedding é indexado no boot quando a chave existir.
- Todos os limiares estão em `config/ai.ts` (`MEMORY_THRESHOLDS`) e **precisam de calibração com
  embeddings reais** (§68).

## ADR-014 — Polimento (Fase 8): orb, atalhos, ajustes e latência

- **Atalhos (§50) — divergências do spec, por conflito real de plataforma:**
  - **Quiz: ⌘⇧K / Ctrl+Shift+K em vez de ⌘⇧Q.** No macOS, ⌘⇧Q é o atalho do sistema para
    "Encerrar sessão" (log out); o spec pede que os atalhos finais evitem conflitos do macOS. Usamos
    a mesma letra nas duas plataformas para a lista de atalhos ser uma só.
  - **Salvar insight: ⌘⇧I no macOS, Ctrl+Shift+S no Windows.** No WebView2, Ctrl+Shift+I é o
    acelerador do navegador para abrir o DevTools e não chega à página de forma confiável.
  - **Voz: ⌥Espaço no macOS, Ctrl+Shift+Espaço no Windows** (já na Fase 5: Alt+Espaço abre o menu
    da janela no Windows).
  - Letras casam por `event.code` (tecla física), então ⌥/Shift não trocam o caractere e o layout
    ABNT2 funciona igual. Espaço só alterna play/pause fora de campos de texto e de controles que
    usam Espaço (botões, abas, links); o iframe do YouTube, quando focado, trata as próprias teclas.
  - Esc: cada sobreposição fecha a si mesma; sem sobreposição, Esc no painel devolve o foco ao vídeo.
- **Orb (§31)**: uma esfera icosaédrica de baixa subdivisão com shader de ruído (sem
  pós-processamento/bloom: num orb de 30 px o custo não se paga). Renderização sob demanda num
  ritmo próprio (20–60 fps conforme qualidade; estados calmos a 8–20 fps), DPR limitado (1–2), 0 fps
  com a janela oculta, 15 fps e DPR 1 na bateria (só onde a Battery API existe — WebView2), um único
  quadro estático com movimento reduzido. `orbQuality: off` ou WebGL indisponível → ponto CSS com os
  mesmos estados. O estado sempre aparece também como texto (§66). "streaming" (resposta em texto)
  é um estado a mais além dos do §4.3; "waiting" = o companion fez uma pergunta (debate, quiz,
  explain-back, desafio) e espera o usuário; "muted" = microfone indisponível/negado.
- **Tamanho × profundidade das respostas (§49)**: o spec lista "answer length" (Estudo) e
  "default answer depth" (IA); até a Fase 7 só a profundidade tinha efeito e controlava o tamanho.
  Agora o tamanho define `verbosity` e o orçamento de saída (curta ×1, média ×1,3, longa ×1,8) e
  a profundidade só orienta o prompt (intuição → mecanismo → casos-limite). Padrões inalterados.
- **Marcadores proativos (§29 "proactive concept markers")**: o prompt fixo dizia que o modelo podia
  marcar conceitos "raramente" sem pedido; isso agora depende de `proactiveSuggestions` (desligado
  por padrão, §29 "nada forçado por padrão").
- **Pré-carregar transcrição**: desligado, o vídeo fica `pending` sem entrar na fila; a abertura
  da sessão enfileira, e o boot só retoma ingestões já iniciadas. Sem estado novo no banco.
- **Sugestão de quiz**: o spec não define o gatilho. Regra: ao cruzar o fim de um capítulo depois
  de ≥ 3 min assistidos de fato (reprodução contínua; seek não conta), ou a cada 12 min sem
  capítulos. Convite discreto no painel; nunca pausa o vídeo.
- **Pausar ao perder o foco**: só com Modo estudo ligado. Clicar no player do YouTube move o foco
  para o iframe e dispara `blur` na janela, então a pausa só acontece se `document.hasFocus()` for
  falso (o app realmente perdeu o foco) ou a janela ficou oculta.
- **Esc**: uma pilha de sobreposições; Esc fecha só a do topo (antes, Ajustes sobre o cartão de
  retomada fechavam os dois).
- **Acessibilidade**: a conversa deixou de ser `aria-live` (anunciava cada fragmento do streaming);
  uma região oculta anuncia cada resposta uma vez, quando termina. Abas do painel seguem o padrão
  ARIA (setas, Home/End). Tamanho do texto escala só os tokens de texto (sem zoom de layout).
  Tema claro e alto contraste por tokens; o sistema pedindo mais contraste/menos movimento é
  respeitado mesmo com o ajuste desligado. Contrastes medidos no DOM: texto secundário ≥ 5,9:1 nos
  dois temas; no alto contraste secundário/terciário ≥ 8:1.
- **Serviço local fora do ar (§64/§65)**: detectado pelas próprias falhas de rede; só enquanto fora
  o cliente consulta `/health` a cada 5 s; um banner diz o que continua funcionando e some sozinho.
- **Custo do orb**: o R3F registra o namespace inteiro do three.js, então o chunk do orb tem ~916 kB
  (244 kB gzip). Fica fora do bundle principal (import dinâmico, só quando o painel aparece e o orb
  está ligado); o aviso de chunk grande do Vite se refere a ele.
- **Ajustes (§49) fora do V1, documentados em vez de fingidos:** "idioma" governa o idioma das
  respostas do companion, não a interface (a UI é pt-BR; i18n da UI fica fora do escopo); "permissão
  de busca na web" não existe porque o companion não faz busca na web no V1; "tamanho do cache
  local" não se aplica — o cache é o Postgres local, sem cache de disco separado no cliente;
  "mostrar transcrição ao vivo" (voz) não tem efeito porque a transcrição acontece ao parar de gravar
  (sem transcrição em streaming no V1) — o campo existe no schema mas não aparece nos Ajustes.
- **Latência (§32)**: o servidor já mede recuperação, montagem de contexto, primeiro token e duração
  (Fase 3). O cliente acrescenta início de voz (toque → microfone ativo), transcrição final (parar →
  texto), primeiro áudio (primeira frase pedida → áudio tocando), falhas de transcrição e erros não
  tratados (só contagem, nunca conteúdo). Eventos vão em lote para `/v1/telemetry/events`; os p50/p95
  aparecem em Ajustes → Diagnóstico.

## ADR-015 — Provedor temporário de validação: OpenRouter (Etapa 1)

- **Por quê:** validar o "cérebro" do companion com um modelo real antes de contratar o GPT-6
  Luna. O Luna continua sendo o provedor principal; nada foi ajustado ao modelo temporário.
- **Como:** o domínio já dependia só de `CompanionModel` (streaming + tools) e `StructuredModel`
  (JSON Schema estrito). `OpenRouterChatModel` implementa as duas sobre Chat Completions;
  `createAiProvider` escolhe por `LENS_AI_PROVIDER` (padrão: `openai` se `OPENAI_API_KEY` existir).
  Voltar ao Luna = configuração. Embeddings e voz são integrações separadas e seguem na OpenAI.
- **Diferenças absorvidas no adaptador, não nos prompts:** o contexto do turno (mensagem
  `developer`) é dobrado na pergunta, porque vários modelos abertos rejeitam system no meio da
  conversa; folga de tokens para raciocínio; estruturados com orçamento 2,5× (JSON indentado);
  JSON dentro de cercas markdown é aceito; `models` com reservas; `require_parameters` para só rotear
  a quem suporta tools/schema; `data_collection: deny` por padrão (§54).
- **Embeddings gratuitos não servem sem mudar o esquema:** o gratuito disponível
  (`nvidia/nemotron-3-embed-1b:free`) só gera 2048 dimensões; o HNSW do pgvector indexa `vector`
  até 2000. Truncar degradaria a busca. Fica pendente (plano: `text-embedding-3-small`).

## ADR-016 — Refinamento visual (aproximação do mockup aprovado)

Só apresentação e layout; nenhum comportamento de estudo mudou.

- **Layout:** superfícies arredondadas sobre fundo quase preto; coluna do vídeo com ~70% (player,
  timeline de estudo e barra de ações pertencem a ela) e companion com 30% (340–460 px).
- **Player:** os controles do YouTube ficam ocultos (`controls=0`, `disablekb=1`, `fs=0`) e o LENS
  desenha os seus sobre a imagem: linha de progresso fina, play/pausa, volume, tempo, legendas,
  velocidade e tela cheia; aparecem com o movimento e somem após 2,5 s tocando. Uma camada sobre o
  iframe recebe os cliques (clique = play/pausa, duplo = tela cheia). Legendas usam o módulo
  `captions` da IFrame API (melhor esforço: depende das faixas do vídeo). Antes do primeiro play o
  YouTube ainda mostra a própria capa.
- **Timeline de estudo:** sem play/tempo (estão no player); pinos com ícone por tipo e uma fileira
  de marcações (ícone · tempo · rótulo). "Pergunta" passou a se chamar "Dúvida" na interface.
- **Companion:** cabeçalho com orb (40 px), nome, status e menu de opções (só ações existentes:
  recapitular, ajustes); abas como controle segmentado com indicador deslizante; mensagens em
  cartões leves; composer arredondado com voz (o mesmo fluxo da barra de ações) e enviar.
- **Status:** avisos quietos viraram uma linha compacta ("Contexto local ativo · busca semântica
  indisponível"); só o que pede ação usa cartão.
- **Tokens:** fundo #111113, superfícies em tons de grafite com sombra suave em vez de bordas;
  accent azul-violeta (#8fa2ff) com brilho só em estados ativos; legenda de 11→12 px; títulos com
  peso médio. O mockup aprovado não está no repositório: a direção seguiu a descrição do usuário.

## ADR-017 — Integridade da memória: proveniência de evidências

Problema (Etapa 2): a reflexão marcou uma hipótese do usuário como "apoiada" citando a própria
fala do companion. Regra do domínio, válida para qualquer modelo (inclusive o GPT-6 Luna):

- **Uma hipótese só muda para `supported`, `challenged` ou `revised` com evidência de fora do
  raciocínio do companion.** Mensagens anteriores do assistant nunca contam. O companion pode
  sugerir, interpretar, levantar hipóteses e propor objeções, mas não promove status sozinho.
- **Proveniência explícita:** cada evidência declara a fonte — `video_transcript`, `video_memory`,
  `external_source`, `user_statement` ou `assistant_statement` — com referência e citação.
- **O servidor verifica, não confia:** citação do vídeo tem de aparecer (≥ 60% das palavras) na
  transcrição a até 20 s do timestamp citado, em qualquer parte do vídeo; memória só é
  independente se a própria memória veio do vídeo; fala do usuário tem de estar nas mensagens dele;
  fonte externa não existe no V1 (nenhuma consulta), então nunca verifica; fala do assistant nunca.
- **O que cada mudança aceita:** apoio exige vídeo ou memória independente (o usuário repetindo a
  hipótese não é apoio); contestação aceita também uma objeção nova do próprio usuário (não uma
  reformulação); revisão e abandono são atos do usuário e exigem as palavras dele, verificadas.
- **Repetição não soma:** evidência já usada para aquela hipótese (mesma fonte, citação ≥ 80%
  igual) não conta de novo, então nem o companion repetindo nem a mesma linha do vídeo citada em
  outra sessão aumentam status ou confiança. A evidência verificada fica em `hypothesis_events.evidence`.
- **Memórias têm origem** (`memories.origin`); as existentes ficam como `assistant_statement`, a
  escolha conservadora. Uma memória só ganha origem "vídeo" ou "usuário" com citação verificada.
- A reflexão agora recebe o trecho da transcrição e as memórias em jogo (M1…, com a origem), para
  poder citar. A referência de uma citação aceita os formatos que a própria reflexão vê
  (`43:30`, `[43:30]`, intervalos de até 60 s); as palavras têm de aparecer naquele trecho.
- Recusas ficam num registro de auditoria no log local (hipótese, ação e evidências verificadas).
- **Recuperação da thread:** `messages.reflected_at` marca o que uma reflexão processou (as
  mensagens já nascem vinculadas à thread ativa, então o vínculo não serve de marca). Uma reflexão
  bem-sucedida inclui as mensagens ainda sem marca (até 8) e as marca. O prompt do companion também passou a tratar hipóteses como conjecturas do usuário,
  nunca como fato, e a própria concordância como não-evidência.
- **Apresentação da resposta ao vivo** (revalidação: o modelo ignorou a regra do prompt e mostrou
  "H1" e uma citação inventada como fala do vídeo). Antes de persistir, o texto final passa por duas
  etapas determinísticas no servidor, sem chamada ao modelo; o `answer.done` substitui o texto
  transmitido por esse. (1) Os rótulos que o modelo **viu naquele turno** (H/Q/S) viram "sua
  hipótese" etc.; outros parecidos ("Q1 de 2024", "chip M1") ficam. (2) Uma frase que atribui algo
  ao vídeo e traz timestamp ou citação é conferida com a mesma medida de evidência acima: mantida
  se confere; refutada se a citação não está no trecho, se não há transcrição no momento citado, se
  só repete a fala do usuário, ou se é comparável com a transcrição e não confere. A refutada vira
  "Uma possível interpretação é que…" ou, sem forma segura, a frase sai. Paráfrase em outro idioma
  que o da transcrição não é comparável palavra a palavra e fica como está.

## ADR-018 — Prontidão para o GPT-6 Luna (Etapa 2.9)

A troca OpenRouter → OpenAI acontece só por configuração/factory (`createAiProvider`); nenhum
módulo de domínio, companion, quiz, reflexão ou resumo importa um adaptador. Preparado sem
nenhuma chamada real:

- **O id do Luna não é assumido.** O spec (§9.1) nomeia `gpt-6-luna`, mas o id aceito pela API é
  confirmado com a chave. O chat da OpenAI vem de `OPENAI_CHAT_MODEL`; sem ele, o companion fica
  indisponível ("OPENAI_CHAT_MODEL" no log de boot), e nada adivinha o nome.
- **Seleção:** `LENS_AI_PROVIDER` explícito vence. Sem ele, OpenAI só quando chave **e** id existem;
  senão OpenRouter, se houver chave, como fallback de desenvolvimento. Só a chave da OpenAI (por
  exemplo, para embeddings) não move o companion para um modelo desconhecido.
- **Preço junto do id:** o preço do chat vem de `OPENAI_CHAT_PRICING` (US$ por 1M tokens); sem
  ele, custo `null`, nunca um valor presumido (§33.1: preço é configuração).
- **Capacidades independentes:** chat (`OPENAI_CHAT_MODEL`, `LENS_REFLECTION_MODEL`), embeddings
  (`OPENAI_EMBEDDING_MODEL`, padrão `text-embedding-3-small`, 1536 dimensões), transcrição e TTS
  (`LENS_TRANSCRIBE_MODEL`, `LENS_TTS_MODEL`) têm ids próprios. `LENS_EMBEDDINGS=off` mantém os
  embeddings desligados mesmo com a chave: antes, a chave ligava embeddings **e** o backfill de
  boot (transcrições pendentes, memórias, hipóteses, threads) automaticamente.
- **Adaptador OpenAI:** 404 vira "modelo configurado não existe"; 400/422 e falta de saldo deixam
  de oferecer "tentar de novo"; status, código, parâmetro e request id vão em `details`, e a falha
  de turno passa a ir para o log mesmo quando é um erro esperado. JSON estruturado inválido vira a
  mensagem clara, como no OpenRouter. Uma recusa do modelo aparece como texto.
- **Primeiro contato:** `pnpm --filter @lens/api luna-check` faz as chamadas mínimas em ordem e
  para na primeira falha (procedimento em `docs/VALIDATION.md`).
- **Rodada 2 (2026-09-28):** preços só por ambiente (`OPENAI_CHAT_PRICING`,
  `OPENAI_EMBEDDING_PRICING`), sem tabela embutida. Cada requisição à OpenAI é registrada no log
  local (`ai usage`: tipo, modelo, tokens com cache e reasoning, `service_tier`, latência, custo
  estimado), e o boot registra o resumo do backfill de embeddings. Observado na validação e
  deixado para decisão: a reflexão só recebe a transcrição da janela temporal, não os trechos
  recuperados por embeddings, então não pode citar evidência de fora da janela.

## ADR-019 — Retrieval e grounding da memória (Etapa 3.1)

O retrieval real (Rodada 2 do Luna) mostrou quatro problemas: contexto irrelevante acima dos
limiares, perguntas com "isso" buscadas pelo que acabou de ser dito, uma reflexão cega para o que
foi recuperado e um resumo que punha hipótese aberta entre os conceitos sólidos. Decisões, todas
independentes de modelo:

- **Limiares decididos por benchmark, não por exemplo.** `bench/retrieval.json` tem 39 consultas
  com gabarito manual (relevantes próximas e parafraseadas, mesmo assunto em outro trecho, não
  relacionadas, dêiticas), rodadas pela busca oficial (`pnpm --filter @lens/api bench:retrieval`).
  - O piso absoluto não separa relevantes de não relacionadas vizinhas ao domínio, e subi-lo só
    troca recall por precisão.
  - A seleção usa então piso (0,25) + **margem relativa ao melhor** (0,06) + orçamento (3 trechos).
  - Memórias: piso 0,40, margem 0,08, até 2.
  - Os números ficam em `RETRIEVAL_POLICY`.
- **Seleção explícita e rastreada** (`selectContext`): cada item recuperado é escolhido ou
  descartado com motivo (`low_score`, `redundant`, `context_budget`, `provenance_not_useful`). O
  trace vai para `messages.metadata.retrieval`, porque log se perde.
- **Consulta semântica = a pergunta.**
  - Uma pergunta com assunto próprio é buscada como foi feita, mesmo com "isso".
  - Só a referência pura ("o que ele quis dizer com isso?", "você concorda comigo?") é buscada
    pelo referente, os últimos 45 s. Nada é colado à pergunta.
  - A janela temporal continua no contexto para resolver o "isso".
- **Reflexão com proveniência.**
  - Os trechos escolhidos vão para a reflexão linha a linha, com timestamp e o vídeo de origem, e
    a citação deles passa pelo verificador do ADR-017.
  - Memórias só entram se a origem puder ser evidência (vídeo, fonte externa).
  - Similaridade nunca é prova; o servidor segue sendo a autoridade.
  - Limite conhecido: o servidor verifica que a citação existe, não que ela sustenta a afirmação.
- **Resumo com status persistido.**
  - As hipóteses aparecem pelas seções do seu status no banco, preenchidas pelo servidor.
  - "O que o vídeo sustenta" exige citação verificada da transcrição.
  - O modelo não escreve status.
- **Latência medida por etapa** (telemetria). O embedding da pergunta roda junto com as buscas
  locais quando não depende da janela. Nenhuma infraestrutura nova.
- **Referências por intervalo** (`[43:14–43:23]`) viram referência ao início do trecho, com
  `endMs`, sem alterar o texto do modelo.

## ADR-020 — Memória entre vídeos em camadas (Etapa 3.2)

Antes, o que vinha de outros vídeos entrava sem barreira própria:
- um top-2 único misturava memórias de outros vídeos, todas as memórias globais (que também
  entravam pela camada de memória) e conversas de outras sessões, inclusive do mesmo vídeo;
- hipóteses e perguntas de qualquer vídeo entravam a 0,35;
- a verificação do ADR-017 só conhecia o vídeo atual.

Decisões, todas independentes de modelo:

- **Camadas, não um top-k global.**
  - Janela temporal → vídeo atual → esta sessão e sessões anteriores deste vídeo → outros
    vídeos.
  - "Aqui" e "outros vídeos" são buscas separadas, em paralelo. Cada camada tem política e
    orçamento próprios: outro vídeo nunca tira espaço do vídeo atual.
  - Cada candidato carrega `scope`, `sourceType`, `videoId`, `sessionId`, tempo ou intervalo,
    `origin`, `similarity`, status e datas.
- **Elegibilidade.**
  - Reaparece em outro vídeo o que já é durável: memórias (que passam pela política seletiva do
    §40), hipóteses não aposentadas, perguntas abertas, conversas e **trechos já assistidos** de
    vídeos estudados.
  - Mensagens, preferências do usuário e partes não vistas não reaparecem.
  - Nada foi promovido a global: cada item continua no escopo em que foi gravado.
- **Política decidida por benchmark** (`bench/cross-video.json`: 48 consultas, dois vídeos reais,
  gabarito manual).
  - Trechos de outro vídeo: ≥ 0,40 e pelo menos o melhor trecho do vídeo atual.
  - Itens de outro vídeo: ≥ 0,50 e perto do melhor deles.
  - Orçamento: 2 itens e 450 tokens (`cross_video_budget`).
  - "Lembra…" alarga a rede (0,30, até 4 itens).
  - A preferência pelo vídeo atual não vale para itens: não mudou nada no benchmark e bloquearia
    a continuidade (a hipótese do próprio usuário esconderia a memória do outro vídeo).
  - Números em `RETRIEVAL_POLICY.crossVideo`.
- **Proveniência até o fim.**
  - O companion recebe cada item com vídeo, tipo, tempo, origem, data e similaridade.
  - Os tempos de outro vídeo nunca viram link para o vídeo atual: a apresentação os reescreve
    como texto com o nome do vídeo.
  - Frases sobre outro vídeo são checadas contra a transcrição dele.
- **ADR-017 entre vídeos.**
  - A reflexão vê os trechos de outros vídeos rotulados (X1…).
  - Uma citação de outro vídeo só vale se aquele trecho foi mostrado e o tempo cai nele. É
    verificada contra aquele vídeo e gravada com o `videoId`.
  - Evidências de vídeos diferentes nunca se fundem, mesmo com as mesmas palavras.
  - Memórias só viram "do vídeo" com citação do próprio vídeo.
  - Memória do companion continua sem ser evidência, venha de onde vier. Repetição não soma
    confiança.
- **Deduplicação sem apagar proveniência.** Itens repetidos de vídeos diferentes viram um item
  com a segunda fonte (`alsoFrom`); o trace diz "kept as a second source".
- **UX discreta.**
  - `metadata.connections` registra o que veio de outros vídeos e se a resposta usou.
  - Só as usadas aparecem, numa linha "De outro estudo" que abre aquele vídeo naquele ponto.
- **Limites conhecidos:**
  - o servidor verifica a proveniência, não a lógica; com dois vídeos, uma citação real de um
    pode "apoiar" uma hipótese de outro sem sustentá-la (fechado pelo ADR-021);
  - conexões legítimas que o vídeo atual já cobre, ou que ficam abaixo dos pisos, não aparecem;
  - resolver uma pergunta aberta não exige evidência.

## ADR-021 — Relação da evidência depois da proveniência (Etapa 3.3)

O ADR-017 garante que uma evidência existe onde diz existir; ele não diz se ela sustenta a
hipótese. Com vários vídeos, isso deixou de ser teórico: na Etapa 3.2, uma frase real do makemore
entrou num `supported` de uma hipótese do GPT sem sustentá-la. O ADR-017 não mudou; esta decisão
acrescenta uma etapa depois dele.

- **Proveniência e relação são perguntas separadas.**
  - Fluxo: candidato → proveniência (ADR-017) → relação → transição.
  - `EvidenceRelation = supports | challenges | related | insufficient`.
  - Só é checada a evidência que o ADR-017 aceitou e que ainda não foi usada para aquela
    hipótese. Similaridade de retrieval nunca entra na decisão.
- **A checagem vê só a hipótese e a evidência.**
  - Hipótese e status. O texto do vídeo de onde a citação saiu (`quotedLines`, ou as linhas de um
    intervalo citado), não a citação que o modelo escreveu. Fonte, vídeo e tempo.
  - Nenhuma resposta do companion, pergunta ou conversa.
  - Linhas vizinhas do mesmo vídeo citadas juntas (a até 60 s) são julgadas como um trecho.
- **Veredito decomposto, com schema estrito:** assunto (`same | different | unclear`), cobertura
  (`all | part | none`), relação, justificativa e confiança.
  - A decomposição veio dos erros da primeira versão (uma pergunta só): falso apoio e falsa
    contestação em conceitos vizinhos.
  - Validada num held-out escrito antes dela.
- **O modelo propõe; o domínio decide** (`effectiveRelation`, `justifies`):
  - apoio exige `supports` com mesmo assunto e cobertura total;
  - contestação exige `challenges` com mesmo assunto; contradizer uma parte basta;
  - o resto é `related`, e `related` e `insufficient` não mudam nada;
  - piso de confiança `RELATION_POLICY.minConfidence`, hoje 0: no benchmark não separou nada.
- **Precisão antes de recall.** No benchmark manual (dev 41, held-out 25, gabarito à mão): zero
  falsos apoios e zero falsas contestações. Os erros são todos conservadores: um apoio real pode
  ficar `related`, e a hipótese continua como estava.
- **Um veredito por evidência.**
  - Cache por texto da hipótese + `sameEvidence`: a mesma evidência nunca é rejulgada, e o
    veredito não vira.
  - Evidências de vídeos diferentes continuam sendo fontes diferentes.
  - Repetição não soma confiança (ADR-017).
- **Falha fechada:** sem veredito válido, nada muda e nada fica em cache.
- **Tudo rastreado:**
  - o evento guarda só as evidências que justificam a mudança, com `relation` e
    `relationRationale`;
  - toda checagem vai para `hypothesis_evidence_checks`, justificando ou não;
  - o turno guarda `metadata.reflection.evidenceChecks`, e a telemetria
    `companion.evidence_relation`.
- **Modelo e custo:**
  - `LENS_RELATION_MODEL` (senão o da reflexão), reasoning baixo, até 800 tokens;
  - roda depois da resposta, junto da reflexão: não atrasa a primeira palavra nem o `answer.done`;
  - cerca de US$ 0,00018 por checagem com o GPT-6 Luna.
- **Continuidade entre estudos:**
  - uma conexão guarda se foi usada na resposta (`used`, 3.2) e se foi usada na reflexão
    (`usedInReflection`, com `outcome`: pergunta resolvida, hipótese apoiada ou contestada);
  - a reflexão atualiza os metadados da resposta (`connections.updated`);
  - a UI mostra, por exemplo, "Uma dúvida de outro estudo foi resolvida", com acesso ao estudo
    original.
- **Tempos em vídeos longos:**
  - `[1:48]` é sempre 1 min 48 s; o app nunca adivinha as horas;
  - a reflexão e o resumo escrevem o tempo como o viram (h:mm:ss depois da primeira hora);
  - em vídeos com mais de 1 h, uma referência curta que não bate com nada mostrado no turno fica
    sem link.
- **Limites conhecidos:**
  - a checagem julga a evidência que a reflexão propôs; se a reflexão não propõe apoio, nada é
    checado (recall anterior à checagem);
  - resolver uma pergunta aberta continua sem exigir evidência.

## ADR-022 — O modelo propõe, as palavras do usuário autorizam (Dogfood RC)

**Problema.** Na validação pré-dogfood, o Luna moveu o vídeo sem o usuário pedir.

- **O que aconteceu:** `seek_video` com `auto: true`, na primeira requisição da resposta, para
  "Ainda não entendi… Continuo com essa dúvida, reabre ela.".
- **Por que passou:** o contrato do turno tinha classificado certo (nenhuma ação pedida), mas
  ninguém o consultava. Quem decidia se o player se movia era o próprio `auto` do modelo, e o
  desktop executa todo seek com `auto`.

**Decisão.** Uma chamada de ferramenta válida é uma proposta, não uma autorização. Antes de
qualquer efeito, um portão determinístico no servidor lê a mensagem real do usuário
(`turnContract`: `navigate`, `keep`, `locate`, `answer`). Ele nunca lê o que o modelo diz ter
sido pedido. Não há chamada extra para perguntar isso ao modelo.

| Ferramenta | Efeito | O que autoriza |
|---|---|---|
| `seek_video` (mover) | PLAYER_CONTROL | o usuário pediu para mover o vídeo: "volta pra 43:20", "vai para onde ele explica attention", "pula essa parte", "volta um pouco", "me mostra onde ele falou isso" |
| `seek_video` (sugerir) | SUGGESTION | sempre: chip "Rever a partir de…", só move se o usuário clicar |
| `create_marker` | USER_STATE_WRITE | o usuário pediu para guardar ("marca isso", "anota…", "salva…"), ou ligou "Marcar conceitos-chave por conta própria" nos Ajustes |
| `render_diagram` | READ_ONLY | sempre: faz parte da resposta, não muda nada |
| `offer_reopen` | SUGGESTION | sempre: um botão, só abre o outro vídeo se o usuário clicar |
| Reflexão, resumo, checagem de relação | — | nunca executam ferramentas: são saídas estruturadas, sem ferramentas; um tempo que citam é texto |

- **Sem autorização, nada executa:**
  - um seek vira sugestão;
  - um marcador não é criado (com os marcadores proativos desligados, o usuário disse que não
    quer marcador sem pedir);
  - a resposta em texto continua.
- **Com pedido de navegação:** o primeiro momento proposto move o vídeo, mesmo que o modelo tenha
  marcado só sugestão. `auto` numa ação passou a ser decisão do servidor. Os demais momentos
  propostos viram sugestões (um movimento por turno).
- **A requisição só-texto** depois de uma ferramenta não executa nada que o modelo proponha nela.
- **Trace:** toda proposta vai para `metadata.tools` como
  `{ toolProposed, effect, toolExecuted, reason?, shownAs? }`. As razões possíveis são
  `not_user_authorized`, `text_only_continuation`, `one_move_per_turn` e `invalid_call`.

**Reflexões em ordem, por sessão.** A resposta nunca espera a reflexão (ADR-005), então o usuário
pode mandar a próxima pergunta enquanto a reflexão anterior ainda roda.

- **Fila por sessão:** as reflexões de uma sessão rodam uma de cada vez, na ordem dos turnos. O
  lugar na fila é reservado antes do `answer.done`.
- **Sem espera para o usuário:** só a reflexão do turno seguinte espera; a resposta sai na hora.
- **Estado fresco:** quando chega a vez dela, a reflexão relê do banco o thread ativo e os itens em
  jogo, com o status atual. Com isso, um item nunca é criado duas vezes pela corrida, uma troca não
  é refletida duas vezes e o thread termina como o último turno o deixou.
- **Um processo só:** a API é um processo para um usuário, então basta uma fila em memória.

**Contexto transitório do follow-up.** Um follow-up curto enviado enquanto a reflexão anterior
ainda roda continua a conversa sem inventar o que a reflexão vai criar. Ele usa:

- a âncora (a última mensagem do usuário com assunto próprio);
- as trocas desde então;
- o momento do vídeo daquela troca, quando o vídeo já saiu dele;
- o que aquelas respostas viram.

O trace marca `continuity.pending`. Quando a reflexão termina, o estado persistido vira a
autoridade: a reflexão do follow-up enxerga o que a anterior criou.

`LENS_DEBUG_REFLECTION_DELAY_MS` segura as reflexões em desenvolvimento, para testar essa situação
de propósito. Em produção ele é ignorado.
