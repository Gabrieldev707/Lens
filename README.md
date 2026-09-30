# LENS

Ambiente de estudo persistente em torno de vídeo: você assiste, conversa com um companion
que vê o mesmo trecho, e continua exatamente de onde parou.

- Especificação (fonte de verdade): [`docs/LENS_SPEC_v1.0.md`](docs/LENS_SPEC_v1.0.md)
- Decisões de arquitetura: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)
- Plano por fases: [`docs/IMPLEMENTATION_PLAN.md`](docs/IMPLEMENTATION_PLAN.md)

## Estrutura

```text
apps/desktop      Tauri v2 + React + TypeScript + Tailwind (UI)
services/api      Node + Fastify (contexto, IA, memória, persistência)
packages/schemas  contratos zod compartilhados
packages/domain   lógica pura compartilhada (tempo, URLs, intents)
```

## Pré-requisitos

- Node 24+, pnpm 11+
- Docker (PostgreSQL 17 + pgvector)
- Para o shell desktop: Rust (`rustup`) e os pré-requisitos do Tauri v2 da sua plataforma
  (macOS: Xcode Command Line Tools; Windows: MSVC Build Tools + WebView2)

## Rodando

```bash
pnpm install
pnpm db:up                          # Postgres + pgvector em 127.0.0.1:5433
cp services/api/.env.example services/api/.env   # preencha OPENAI_API_KEY
pnpm dev                            # API em :4010 + UI em :1420 (navegador)
pnpm dev:tauri                      # app desktop (requer Rust)
```

As migrations rodam automaticamente quando a API sobe (`pnpm db:migrate` para rodar à mão).

## Qualidade

```bash
pnpm check    # typecheck + lint + testes + build
```

Os testes de integração da API usam o banco `lens_test` do mesmo container.
