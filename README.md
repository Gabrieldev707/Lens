# LENS

Transforme vídeos em estudo contínuo: converse sobre o trecho atual e retome seu raciocínio de onde parou.

## O que é

LENS é um ambiente desktop para assistir a vídeos e conversar com uma IA que entende
o momento atual. A conversa, os marcadores e a memória do estudo persistem entre
sessões, e o Companion pode conectar ideias de vídeos que você já estudou.

## Por que existe

Assistir a conteúdo e discutir esse conteúdo com uma IA costuma exigir trocar de
janela, copiar trechos e reconstruir contexto. LENS reúne vídeo, conversa e memória
numa sessão de estudo, com referências para conferir o que foi dito.

## Principais capacidades

- Companion contextual: usa timestamp, transcrição e histórico para responder e navegar pelo vídeo.
- Conversa persistente e retomada: posição e threads acompanham a sessão.
- Memória do estudo e conexões entre vídeos, com evidências e proveniência.
- Marcadores e insights salvos para voltar aos trechos relevantes.
- Quiz com revisão de trechos, debate, explain-back e diagramas na conversa.
- LENS ensina: sugere o próximo passo a partir de erros de quiz, dificuldades registradas,
  perguntas abertas e hipóteses contestadas, com explicação, exemplo, diagrama e revisão do trecho.
- Perguntas por voz, transcrição e respostas faladas opcionais por TTS.

As respostas dependem da disponibilidade de transcrição e dos provedores de IA
configurados. Referências ajudam a conferir afirmações; não substituem essa conferência.

Em **Estudo → LENS ensina**, acertos e hipóteses com apoio aparecem separados dos
pontos para revisar. Esses sinais não certificam domínio. As ações usam o Companion
e o material estudado; não há busca externa de cursos nem recomendação fictícia.

A voz funciona por toque para gravar, transcrição editável e envio explícito.
Ative **Ajustes → Voz → Responder em voz** para ouvir respostas. Cancelar aborta a
transcrição; uma falha permite tentar novamente ou descartar o áudio, sem salvá-lo em disco.

## Como funciona

```mermaid
flowchart LR
  Video[Vídeo e timestamp] --> Contexto[Transcrição e contexto do estudo]
  Pergunta[Texto ou voz] --> Companion[Companion]
  Contexto --> Companion
  Memoria[Memória e estudos anteriores] --> Companion
  Companion --> Resposta[Resposta, evidências e ações]
  Resposta --> Sessao[Sessão persistente]
  Sessao --> Memoria
```

## Screenshots / Demo

Capturas reais do navegador, com vídeo público e conversa de demonstração:

| Companion e conversa | Quiz em progresso |
| --- | --- |
| ![Companion contextual](docs/screenshots/companion.jpg) | ![Quiz e retorno à conversa](docs/screenshots/quiz.jpg) |

O [roteiro de capturas](docs/screenshots/README.md) registra os fluxos e as imagens
ainda pendentes de biblioteca, memória, retomada e voz. Estas capturas não validam
o shell nativo Tauri.

![LENS ensina: revisão baseada no quiz, sem histórico pessoal na captura](docs/screenshots/lens-ensina.jpg)

## Arquitetura

A interface React roda no navegador ou no shell Tauri v2. A API Fastify coordena
contexto, IA e persistência em PostgreSQL 17 com pgvector. Contratos e lógica de
domínio são compartilhados entre os dois lados.

- Especificação (fonte de verdade): [`docs/LENS_SPEC_v1.0.md`](docs/LENS_SPEC_v1.0.md)
- Decisões de arquitetura: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)
- Plano por fases: [`docs/IMPLEMENTATION_PLAN.md`](docs/IMPLEMENTATION_PLAN.md)

### Estrutura

```text
apps/desktop      Tauri v2 + React + TypeScript + Tailwind (UI)
services/api      Node + Fastify (contexto, IA, memória, persistência)
packages/schemas  contratos zod compartilhados
packages/domain   lógica pura compartilhada (tempo, URLs, intents)
```

## Rodando localmente

### Pré-requisitos

- Node 24+, pnpm 11+
- Docker para o ambiente padrão (PostgreSQL 17 + pgvector), ou um PostgreSQL 17
  local com pgvector e os bancos `lens` e `lens_test` separados
- Para o shell desktop: Rust (`rustup`) e os pré-requisitos do Tauri v2 da sua plataforma
  (macOS: Xcode Command Line Tools; Windows: MSVC Build Tools + WebView2)

### Inicialização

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
Com um banco local equivalente, mantenha `DATABASE_URL` e `TEST_DATABASE_URL`
apontando para bancos distintos. O gate exige o banco de testes acessível.

O build web não valida o app nativo: execute `pnpm build:tauri` e confira o produto
no sistema de destino, incluindo player, áudio, atalhos e retomada.

## Privacidade / dados

Sessões, mensagens, marcadores, memória e configurações ficam no PostgreSQL
configurado. A interface também mantém cache local de conversa para retomada.
Isso é local quando a API e o banco são executados na sua máquina.

O player e a obtenção de legendas acessam o YouTube. O provedor de IA configurado
(OpenAI ou OpenRouter) recebe o contexto selecionado para as respostas. Embeddings,
transcrição de voz e TTS usam OpenAI quando habilitados. A gravação do microfone
fica em memória durante a requisição de transcrição e não é gravada em disco ou
nos logs pelo LENS; o texto resultante pode integrar a conversa persistente.

Mantenha chaves em `services/api/.env`, fora do Git. Antes de compartilhar screenshots,
logs ou fixtures de benchmark, confira se contêm dados do seu estudo.

O benchmark cross-video usa transcripts públicos e estudo sintético, com IDs e
datas sintéticos e embeddings congelados para execução offline reproduzível.
O exportador de desenvolvimento grava um arquivo privado em `services/api/.cache/`;
esse arquivo não deve ser publicado nem substituir a fixture pública sem sanitização.
