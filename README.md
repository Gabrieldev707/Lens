# LENS

> Um ambiente de estudo persistente com IA em torno de vídeo.

LENS transforma o ato de assistir a uma aula, palestra ou conteúdo técnico em uma sessão de estudo contínua. O vídeo permanece no centro da experiência enquanto um companion de IA acompanha o mesmo contexto, entende o momento atual, recupera trechos relevantes, preserva linhas de raciocínio e permite retomar o estudo exatamente de onde ele parou.

A proposta não é colocar “um chatbot ao lado do YouTube”. O objetivo é criar uma experiência em que **vídeo, conversa, memória e raciocínio façam parte da mesma sessão**.

> **Pare hoje. Volte amanhã. Continue o mesmo raciocínio do ponto exato em que parou.**

---

## O que o LENS resolve

Estudar por vídeo normalmente quebra o fluxo: surge uma dúvida, o usuário troca de aplicativo, perde o contexto, volta depois e precisa reconstruir mentalmente tudo que estava pensando.

O LENS reduz essa fricção ao manter o contexto vivo durante toda a sessão.

O companion consegue trabalhar com:

- timestamp atual do vídeo;
- transcrição próxima ao momento assistido;
- trechos semanticamente relevantes;
- histórico recente da conversa;
- reasoning thread ativo;
- hipóteses em aberto;
- perguntas ainda não resolvidas;
- marcadores e insights;
- memórias do vídeo;
- memórias de outros estudos;
- modo de estudo atual.

Isso permite perguntas naturais como:

- “não entendi isso”;
- “por que isso importa?”;
- “isso contradiz o que ele falou antes?”;
- “me dá um exemplo”;
- “discorda de mim”;
- “faz uma pergunta sobre isso”;
- “me mostra visualmente”;
- “volta onde ele explicou isso”.

Sem precisar reexplicar o contexto para a IA.

---

## Experiência principal

### Vídeo como centro

A interface é video-first. O player continua sendo o elemento dominante enquanto conversa, memória, marcadores e ferramentas de estudo ficam ao redor do conteúdo sem transformar a experiência em um dashboard.

### Companion contextual

As respostas são construídas a partir do ponto real da sessão, combinando contexto temporal, busca semântica, memória e estado do raciocínio.

O texto é transmitido em streaming para reduzir latência percebida.

### Retomada persistente

O LENS salva a posição e o estado intelectual da sessão.

Ao voltar, o usuário pode encontrar algo como:

> Você parou em 43:18.  
> A gente estava discutindo se a falha mostrada era de reasoning ou authorization.

A retomada restaura posição, contexto, thread, mensagens recentes, memórias e marcadores.

### Memória entre estudos

O LENS não trata cada vídeo como uma conversa isolada.

O sistema consegue conectar um estudo atual a:

- trechos de vídeos anteriores;
- hipóteses já levantadas;
- perguntas que ficaram abertas;
- memórias consolidadas;
- conversas anteriores relevantes.

Essas conexões mantêm proveniência para que o usuário possa voltar à origem da informação.

### Estudo ativo

Além de responder perguntas, o companion pode apoiar:

- recall;
- quiz;
- debate;
- explicação por analogia;
- comparação;
- desafio de entendimento;
- “prove que entendeu”;
- revisão de hipóteses;
- diagramas;
- próximos passos.

---

## Voz

A interação por voz segue um modelo parecido com o envio de uma mensagem de áudio:

1. iniciar gravação;
2. o vídeo pode ser pausado automaticamente;
3. o timestamp da pergunta é congelado;
4. o áudio é transcrito;
5. a transcrição vira a mensagem do usuário;
6. o companion responde usando o contexto do vídeo e da sessão;
7. a resposta pode ser reproduzida por TTS.

O pipeline suporta transcrição com contexto e termos especializados, além de comandos como:

- “pausa”;
- “continua”;
- “volta 20 segundos”;
- “marca isso”;
- “salva como insight”;
- “me dá um exemplo”;
- “discorda de mim”.

---

## Context Engine

O motor de contexto é o núcleo técnico do LENS.

```mermaid
flowchart TD
    U[Mensagem do usuário] --> T[Timestamp atual]
    U --> N[Transcrição próxima]
    U --> S[Busca semântica]
    U --> R[Reasoning thread]
    U --> M[Memórias]
    U --> H[Hipóteses e perguntas abertas]

    T --> C[Context Assembler]
    N --> C
    S --> C
    R --> C
    M --> C
    H --> C

    C --> AI[Companion]
    AI --> A[Resposta em streaming]
    AI --> X[Ações estruturadas]
    AI --> F[Reflexão pós-turno]
```

As fontes independentes de contexto são recuperadas em paralelo sempre que possível.

O sistema evita enviar transcrições ou conversas inteiras ao modelo. A regra é utilizar o **menor contexto suficiente** para responder bem.

Consultas dêiticas como “isso”, “essa parte” ou “o que ele quis dizer agora?” priorizam primeiro o contexto temporal próximo ao player.

---

## Memória em camadas

O modelo de memória é dividido em três níveis.

### Sessão

Mantém o estado necessário para continuar o estudo atual:

- posição;
- mensagens recentes;
- reasoning thread;
- hipóteses ativas;
- perguntas abertas;
- modo de estudo;
- marcadores;
- objetivo atual.

### Vídeo

Consolida o que foi aprendido ou discutido ao longo de uma ou mais sessões daquele conteúdo.

### Global

Permite recuperar conhecimento de estudos anteriores e conectar assuntos entre vídeos diferentes.

A busca semântica usa PostgreSQL + pgvector com índice HNSW.

---

## Hipóteses, evidências e proveniência

O LENS diferencia uma hipótese de uma nota comum.

Uma hipótese pode evoluir entre estados como:

```text
open → supported
open → challenged
open → revised
open → retired
```

Quando uma evidência é usada para apoiar ou contestar uma hipótese, o sistema mantém a relação e a proveniência.

A política atual privilegia precisão:

- o modelo propõe a relação;
- regras determinísticas de domínio decidem se ela realmente justifica mudança;
- uma evidência só altera estado quando a relação atende à política;
- falhas são fechadas: sem veredito válido, nada muda;
- cada checagem fica rastreável.

---

## Ações seguras no player

Uma chamada de ferramenta feita pelo modelo é tratada como **proposta**, não como autorização.

Antes de executar efeitos no aplicativo, um gate determinístico verifica o que o usuário realmente pediu.

Exemplos:

| Ação | Regra |
|---|---|
| mover o vídeo | só executa automaticamente quando o usuário pediu navegação |
| sugerir um trecho | pode ser exibido como sugestão sem mover o player |
| criar marcador | exige pedido do usuário ou configuração explícita |
| renderizar diagrama | leitura apenas, sem alterar estado |
| reabrir outro estudo | aparece como sugestão e depende de clique |

Isso evita que uma resposta da IA mova o player ou altere estado do usuário sem autorização.

---

## Arquitetura

```text
apps/
└── desktop        Tauri v2 + React + TypeScript

services/
└── api            Fastify + OpenAI + PostgreSQL

packages/
├── domain         lógica compartilhada, intents e regras puras
└── schemas        contratos Zod compartilhados
```

Fluxo simplificado:

```mermaid
flowchart LR
    D[Tauri / React] --> API[Fastify API]
    API --> DB[(PostgreSQL + pgvector)]
    API --> LLM[AI Provider]
    API --> YT[YouTube ingestion]
    DB --> API
    API --> D
```

---

## Stack

### Desktop

- Tauri v2
- React 19
- TypeScript
- Vite
- Tailwind CSS
- Zustand
- React Three Fiber / Three.js
- Lucide

### API

- Node.js
- Fastify 5
- TypeScript
- OpenAI SDK
- Zod
- PostgreSQL 17
- pgvector
- HNSW
- youtubei.js

### Qualidade

- Vitest
- ESLint
- TypeScript strict
- build e typecheck por workspace

---

## IA e retrieval

O LENS possui abstração para o provedor de IA do companion e suporte de desenvolvimento a OpenAI/OpenRouter.

A arquitetura principal inclui:

- streaming de resposta;
- embeddings;
- retrieval temporal;
- retrieval semântico;
- memória entre vídeos;
- reflexão pós-turno;
- geração de quiz;
- transcrição;
- TTS;
- classificação de relação entre evidência e hipótese.

O modelo de chat é configurável por ambiente. A especificação do projeto adota o GPT-6 Luna como alvo principal para o companion.

---

## Estrutura do repositório

```text
.
├── apps/
│   └── desktop/
├── services/
│   └── api/
├── packages/
│   ├── domain/
│   └── schemas/
├── docs/
│   ├── LENS_SPEC_v1.0.md
│   ├── ARCHITECTURE.md
│   └── IMPLEMENTATION_PLAN.md
├── docker-compose.yml
├── package.json
└── pnpm-workspace.yaml
```

Documentação principal:

- [Product & Technical Specification](docs/LENS_SPEC_v1.0.md)
- [Architecture Decisions](docs/ARCHITECTURE.md)
- [Implementation Plan](docs/IMPLEMENTATION_PLAN.md)

---

## Pré-requisitos

- Node.js 24+
- pnpm 11+
- Docker
- Rust + `rustup` para executar o shell Tauri

Dependências de plataforma do Tauri também são necessárias:

- macOS: Xcode Command Line Tools
- Windows: MSVC Build Tools + WebView2

---

## Rodando localmente

Clone o projeto e instale as dependências:

```bash
pnpm install
```

Suba PostgreSQL + pgvector:

```bash
pnpm db:up
```

Crie o arquivo de ambiente:

```bash
cp services/api/.env.example services/api/.env
```

Configure pelo menos o provedor/modelo desejado e as chaves necessárias no `.env`.

Para usar OpenAI:

```env
OPENAI_API_KEY=
OPENAI_CHAT_MODEL=
```

Depois execute:

```bash
pnpm dev
```

Por padrão:

```text
API       http://127.0.0.1:4010
Desktop   http://localhost:1420
Postgres  127.0.0.1:5433
```

As migrations são executadas quando a API sobe. Também podem ser executadas manualmente:

```bash
pnpm db:migrate
```

Para abrir o aplicativo Tauri:

```bash
pnpm dev:tauri
```

---

## Comandos úteis

```bash
pnpm dev
pnpm dev:api
pnpm dev:desktop

pnpm db:up
pnpm db:down
pnpm db:migrate

pnpm typecheck
pnpm lint
pnpm test
pnpm build
pnpm check

pnpm dev:tauri
pnpm build:tauri
```

A API também possui rotinas específicas para smoke tests e benchmarks de retrieval, memória entre vídeos e relação de evidência.

---

## Status do projeto

O LENS já ultrapassou a fase de protótipo estrutural.

A base atual inclui, entre outros pontos:

- shell desktop;
- biblioteca e player;
- timeline, capítulos e marcadores;
- transcrição sincronizada;
- companion contextual em streaming;
- retomada de sessão;
- reasoning threads;
- memória de sessão, vídeo e entre estudos;
- hipóteses e perguntas abertas;
- quiz;
- voz e resposta falada;
- diagramas tipados;
- conexões entre estudos;
- retrieval com trace;
- políticas de proveniência e relação de evidência;
- gate determinístico de autorização para ferramentas;
- fila ordenada de reflexão por sessão;
- telemetria e benchmarks internos.

O foco atual é estabilização, validação real e dogfooding da experiência completa.

---

## Princípios do produto

Algumas decisões guiam o desenvolvimento do LENS:

- o vídeo é a casa;
- memória não é feature secundária;
- respostas devem ser curtas por padrão;
- estudo deve permanecer ativo;
- contexto deve ser recuperado, não despejado;
- precisão de memória é mais importante que quantidade;
- o modelo pode propor, mas o domínio decide;
- ações com efeito no usuário exigem autorização;
- a interface deve permanecer calma e focada;
- continuidade vale mais que adicionar features isoladas.

---

## Qualidade

Antes de considerar uma mudança pronta:

```bash
pnpm check
```

Esse comando executa:

```text
typecheck → lint → tests → build
```

Testes de integração utilizam o banco `lens_test` criado pelo mesmo ambiente Docker.

---

## Licença

Projeto em desenvolvimento. Nenhuma licença pública foi definida até o momento.
