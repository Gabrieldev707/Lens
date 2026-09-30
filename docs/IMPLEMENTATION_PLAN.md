# LENS — Plano de implementação

Base: [`LENS_SPEC_v1.0.md`](./LENS_SPEC_v1.0.md) · Decisões: [`ARCHITECTURE.md`](./ARCHITECTURE.md)

## 1. Estado atual vs. spec

Repositório vazio em 2026-09-27: **nada do spec existe ainda.** Não há base a preservar.

| Área do spec | Estado | Observação |
|---|---|---|
| Tauri + React + layout (§5, §37) | ausente | Rust **não instalado** na máquina de dev (ver riscos) |
| Player YouTube + estado (§38) | ausente | erro 153 em produção → ADR-002 |
| Fastify + Postgres + migrations (§35, §37.3) | ausente | Postgres nativo na 5432 **sem pgvector** → usar Docker na 5433 |
| Transcript + chunks + embeddings + HNSW (§8, §10, §36) | ausente | captions só via InnerTube IOS/ANDROID → ADR-003 |
| Companion + contexto temporal/semântico (§13, §17) | ausente | `gpt-6-luna` confirmado nos docs oficiais |
| Sessão, retomada, thread, markers (§12, §14, §30) | ausente | |
| Voz tap-to-record (§6) | ausente | `gpt-transcribe` suporta `keywords` (hints §6.2) |
| Estudo ativo (§20–§27) | ausente | |
| Memória longa (§11, §15, §16, §42) | ausente | |
| Orb, atalhos, settings, telemetria (§31, §49, §50, §55) | ausente | |

## 2. Fases e entregas

Cada fase termina com: testes relevantes + typecheck + lint + build, lista de
arquivos, pendências, e nada marcado como concluído se depender de mock/stub.

### Fase 1 — Fundação
- Monorepo (pnpm), TS estrito, ESLint, Vitest, docker compose (pgvector/pg17).
- `services/api`: Fastify 5, config tipada por zod, pool pg, runner de migrations,
  `/health` (db + extensão vector + dimensão do embedding), erros consistentes, CORS/CSRF.
- Migration `0001`: users, videos, video_chapters, user_settings, telemetry_events.
- `apps/desktop`: Vite + React + Tailwind, layout principal do §5.1 (topo, vídeo
  dominante, painel companion, timeline, action bar), design tokens dark.
- Player: controller do IFrame API (ready/play/pause/seek/currentTime/rate/ended),
  store de player sem re-render de alta frequência.
- `src-tauri`: config v2, capabilities mínimas, plugin localhost em produção,
  permissão de microfone (macOS Info.plist).

### Fase 2 — Transcript e contexto
- `POST /v1/videos` (URL → id → metadados), ingestão assíncrona com status.
- Provider YouTube (IOS→ANDROID, seleção de faixa), importação VTT/SRT.
- Segmentos brutos + chunking semântico (20–60 s, fronteiras de frase, overlap).
- Embeddings em lote, pgvector, índice HNSW (cosine).
- Retrieval temporal (janela em torno do timestamp) e semântico (top-k, marcando
  “já assistido” vs “ainda não assistido”), com latências medidas.
- `MemoryStore` / `PgVectorMemoryStore` (§10.5).

### Fase 3 — Companion
- Input de texto; `POST /v1/sessions/:id/turns` em SSE.
- Parser de intents/dêixis (`packages/domain`): dêixis prioriza contexto temporal (§13.5).
- Retrieval paralelo (§13.3) → context assembler com orçamento (§13.4).
- Responses API `gpt-6-luna`, streaming, ferramentas estreitas (§60), cancelamento.
- Persistência de mensagens (usuário antes da chamada; retry reaproveita a mensagem §65).
- Prompt conforme §17/§41/§61 (curto por padrão, escopo de fonte explícito).
- Telemetria: retrieval ms, TTFT, turno total, tokens, custo.

### Fase 4 — Sessão e memória de sessão
- Sessão por vídeo, sync de posição (debounced + cache local + reconciliação §64).
- Retomada exata (§12.2): card “Você parou em 43:18…” com Continue / Recap first /
  Open thread / Start from earlier; bundle de retomada em uma chamada.
- Reasoning thread (título, resumo, status) atualizada na reflexão pós-turno.
- Markers (tipos §30), clique → seek; “marca isso”, “salva como insight”.
- Resumo de sessão (§24) persistido como memória.

### Fase 5 — Voz
- Tap para gravar / tap para parar (MediaRecorder), atalho ⌥Space.
- Pausa do vídeo ao gravar (política configurável §6.3), timestamp congelado.
- Upload → `gpt-transcribe` com keywords/prompt do vídeo; áudio nunca persistido.
- Preview opcional ou envio automático; comandos de voz como intents (§6.4).
- TTS opcional por sentença (primeiro áudio cedo), interrompido ao gravar.
- Transcrição parcial ao vivo (`gpt-live-transcribe` via WebRTC) se couber, atrás de setting.

### Fase 6 — Estudo ativo
- Modos §17.2: exemplo, analogia, técnico, visual, comparar, desafio, debate, quiz, próximo passo.
- Diagramas: spec tipado (flow, sequence, timeline, matrix, comparison) → SVG controlado.
- “Discorda de mim” (§20.4) e debate com estado; “prove que entendeu” (§23).
- Quiz (recall/understanding/application §22) com feedback e timestamp para revisar.
- “Eu viajei” (§27), encerramento inteligente (§21, §24), next-step engine (§25).

### Fase 7 — Memória longa
- Hipóteses com status e histórico de revisões; perguntas abertas com surfacing
  só por relevância forte (§16).
- Memória de vídeo e global com política anti-poluição (§40).
- Recall entre vídeos (§42): similaridade + recência + importância; “Não encontrei essa
  conversa nas memórias do LENS” quando nada é encontrado (§65).

### Fase 8 — Polimento
- Orb R3F (estados §4.3/§31, DPR limitado, pausa quando oculto, reduced motion).
- Atalhos §50, settings §49, painel de latência p50/p95 (§55), estados de erro,
  acessibilidade §66.

## 3. Dependências entre fases

```text
F1 ──► F2 ──► F3 ──► F4 ──► F5
              │      └────► F6 ──► F7 ──► F8
              └─ MemoryStore (F2) é lido por F3 e escrito por F4/F7
```
Voz (F5) depende apenas do endpoint de turno (F3) e da política de player (F1).

## 4. Riscos

| Risco | Impacto | Mitigação |
|---|---|---|
| Rust ausente na máquina de dev | não dá para compilar o shell Tauri aqui | frontend validado no browser (mesmo código que o webview carrega); instruções de instalação; `src-tauri` escrito conforme docs v2 |
| Endpoint de captions não oficial mudar | ingestão de novos vídeos falha | providers com fallback, import manual, transcript persistido uma vez |
| Erro 153 no player em produção | vídeo não toca | ADR-002 (plugin localhost) |
| Sem `OPENAI_API_KEY` no ambiente | LLM/embeddings/voz não validáveis E2E | interfaces + dublês nos testes; script de smoke E2E pronto; status reportado honestamente |
| MediaRecorder difere entre WebView2 (webm/opus) e WKWebView (mp4/aac) | voz falha no macOS | detecção de `mimeType` suportado; ambos aceitos por `gpt-transcribe` |
| Latência do turno | sensação de companion some | retrieval paralelo, embedding de query em cache, streaming, reflexão fora do caminho crítico, telemetria desde a F3 |
| Poluição de memória | recall ruim | política §40 na reflexão + limiar de similaridade + importância |

## 5. Situação das fases (código escrito ≠ validado)

| Fase | Implementado | Testado com dublês | Validado com API real (OpenAI) | Validado no Tauri real |
|---|---|---|---|---|
| 1–2 Fundação, transcrição | sim | sim | não (sem chave; captions reais do YouTube sim) | não (sem Rust) |
| 3 Companion | sim | sim (modelo roteirizado) | não | não |
| 4 Sessão, retomada, memória | sim | sim | não | não |
| 5 Voz | sim | sim (voz falsa) | não | não |
| 6 Estudo ativo | sim | sim | não | não |
| 7 Memória longa | sim | sim (embeddings bag-of-words) | não — limiares precisam de calibração | não |
| 8 Polimento | sim | sim | n/a para a maior parte; TTS/voz reais não | não — orb/atalhos/aparência verificados no navegador |

Pendências que exigem ambiente real: chave OpenAI (turno, reflexão, quiz, embeddings, voz, TTS —
e calibração dos limiares de memória); Rust + `pnpm dev:tauri` (webview real, microfone, atalhos
de sistema, Battery API no WebView2, YouTube via `tauri-plugin-localhost`); comparação visual com o
mockup aprovado (não está no repositório).
