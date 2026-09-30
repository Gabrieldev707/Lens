# LENS — Validação e hardening

Estado das validações com serviços reais. "Unit/Integration" = testes automatizados com dublês;
"API real" = chamada real a um modelo; "Tauri real" = app nativo; "Sessão humana" = uso de estudo.
Nenhuma coluna é marcada sem ter sido verificada.

## Etapa 1 — API real temporária (2026-09-28)

**Provedor:** OpenRouter (ADR-015), temporário. O GPT-6 Luna continua sendo o alvo.

**Modelo:** `dots-studio/dots-3-note-preview:free`, com reservas automáticas
`qwen/qwen3.8-27b:free` → `nvidia/nemotron-3-super-120b-a12b:free`.

**Por quê:** nenhum modelo da OpenAI é gratuito no OpenRouter (458 modelos, 21 gratuitos,
nenhum `openai/*`). Dos gratuitos, só três suportam tools **e** structured outputs estritos.
Numa chamada idêntica (trecho real do vídeo, streaming, JSON Schema):

| Modelo | Resultado |
|---|---|
| Dots 3 Note | 1ª palavra 1,35 s, total 5,4 s, JSON válido, citou o trecho certo |
| Nemotron 3 Super | 5,8 s sem streaming real, estourou o limite, JSON cortado |
| Qwen 3.8 27B | 429 "rate-limited upstream" nas duas tentativas |

**É gratuito?** Sim: a chave é free tier (verificado em `/api/v1/key`), preço zero no catálogo.
Limite de **50 requisições/dia** somando todos os modelos gratuitos (cada turno do LENS usa 2:
resposta + reflexão). Nesta etapa foram usadas ~16.

### Capacidades testadas com o modelo real (pelo pipeline do LENS, não por chamada solta)

| Teste | Resultado | Latência |
|---|---|---|
| A. Resposta simples | ok | — |
| B. Streaming | ok, 59–122 fragmentos por resposta | 1ª palavra 1,9–3,8 s (modo direto/exemplo) |
| C. Structured output | ok após ajuste do orçamento no adaptador; 1 falha intermitente por limite no turno de desafio | reflexão 11–26 s (fora do caminho crítico) |
| D. Contexto do vídeo ("o que ele quis dizer com isso?" em 43:14) | ok, usou o trecho 43:02–43:14 correto | resposta completa 4,3 s |
| E. Thread (3 mensagens) | ok, "isso" resolvido; resumo acumulou; 1 memória seletiva salva | — |
| F. Debate ("discorda de mim") | objeção fundamentada (treino × inferência), estrutura do modo ok | 1ª palavra 9,3 s |
| G. Quiz | 3 níveis, cada um ligado ao trecho; avaliação funcionou | geração 49 s; correção 27 s |
| H. Resumo da sessão | estrutura ok, conteúdo majoritariamente fiel | 12,7 s |
| Hipótese (memória longa) | criada com o enunciado do usuário | — |

### Limitações observadas (do modelo temporário, sem ajuste de prompt para ele)

- Ignora parte das instruções de forma: respostas longas, tabela markdown quando o LENS pede
  curto; às vezes começa com linhas em branco.
- **Bajulação no debate:** concordou com uma hipótese simplificada ("você entendeu perfeitamente").
- **Correção leniente:** marcou "correto" numa resposta rasa de quiz; um campo veio em inglês.
- **Atribuição exagerada:** citou [43:14] para uma explicação que o vídeo só dá segundos depois.
- Resumo preenche listas vazias com frases genéricas ("Não há pontos incertos…") e disse
  "reformulada" para uma hipótese recém-criada — ruído para a memória.
- Latências altas nas chamadas estruturadas (quiz 49 s) e com raciocínio ligado (9 s até a 1ª palavra).
- Disponibilidade: modelos gratuitos populares ficam congestionados (Qwen 429).

### Ainda dependente da OpenAI (ou de outro provedor)

- **Embeddings** (busca semântica, memória por significado, recall entre vídeos): o embedding
  gratuito do OpenRouter só gera 2048 dimensões; o HNSW do pgvector indexa até 2000. Pendente.
- **Voz** (transcrição e TTS): integração separada, não testada nesta etapa.
- Calibração dos limiares de memória (depende dos embeddings reais).

## Etapa 2 — End-to-End Session (2026-09-28)

Sessão real e contínua pela interface do LENS (navegador interno, não Tauri), com a API local, o
Postgres real e o modelo temporário (Dots 3 Note via OpenRouter). A sessão anterior do vídeo foi
encerrada pela ação normal do produto, para a pergunta do passo 3 não repetir o histórico da Etapa 1.
Latências são as métricas que o servidor já registra (`telemetry_events`); nada novo foi medido.

| Passo | Engenharia | Qualidade | Latência | Observação |
|---|---|---|---|---|
| 1. Abrir o vídeo | PASS | n/a | — | Sessão nova criada; transcrição local (2073 segmentos) pronta; sem busca semântica (sem embeddings). Sem cartão de retomada, correto após encerrar a anterior. |
| 2. Ir para 43:14 | PASS | n/a | — | Seek 43:14 → tocou → pausou em 43:19; posição salva = posição do player; contexto temporal disponível. A janela inclui ~10 s à frente, por desenho (explica a "atribuição exagerada" da Etapa 1). |
| 3. "O que ele quis dizer com isso?" | PASS | PASS COM RESSALVAS | 1ª palavra 1,69 s · turno 4,47 s · recuperação 14 ms · reflexão 18,5 s | "Isso" resolvido para 43:16–43:27 sem citar o assunto. Afirmou como **fato** a hipótese aberta do usuário (Etapa 1), que estava no contexto. |
| 4. "Me dá um exemplo simples." | PASS COM RESSALVAS | PASS COM RESSALVAS | 1ª tentativa: sem resposta · nova tentativa: 1ª palavra 3,09 s, turno 7,9 s · reflexão 15,8 s | 1ª tentativa: o modelo só emitiu um `render_diagram` inválido; o LENS o descartou (certo) mas o usuário viu um erro genérico. "Tentar de novo" funcionou sem duplicar a pergunta. Continuidade ok; erros de contagem, "position" em inglês, emojis e tabela. |
| 5. Tese + "Discorda de mim." | PASS | PASS COM RESSALVAS | 1ª palavra 8,5 s · turno 14,8 s · reflexão falhou | Tese certa, objeção relevante (correção, não eficiência), evidências reais ([43:23] e [42:04–42:07], conferidas na transcrição), confiança alta. Concedeu sem base que a máscara "reduz o custo computacional". |
| 6. Salvar insight | PASS COM RESSALVAS | n/a | local, sem modelo | Marcador `insight` em 43:19, sessão certa, autor usuário, persistido. Título veio da última resposta **com markdown** e é a tese errada reformulada, não um insight. |
| 7. Fechar a sessão | PASS | n/a | — | Pausa em 43:31,5; persistidos posição, 6 mensagens (a tentativa vazia não duplicou), marcador, thread e sessão aberta. Frontend reiniciado (aba nova). |
| 8. Retomada | PASS COM RESSALVAS | n/a | 0 chamadas | Cartão com 43:31, resumo da thread e hipótese; Continuar levou o player a 43:31,0 (o `start` do YouTube só aceita segundos); 6 mensagens, thread e insight restaurados. O resumo expõe o rótulo interno **"H1"** e não inclui o debate (a reflexão dele falhou). |
| 9. "Onde a gente tinha parado nessa discussão?" | PASS | PASS | 1ª palavra 1,67 s · turno 4,48 s · reflexão falhou | Recapitulou o debate a partir do histórico restaurado; a menção a [43:31] confere com 43:36 ("information only flows from previous context"). Nada inventado. |
| 10. Quiz | PASS COM RESSALVAS | PASS COM RESSALVAS | 1ª geração falhou (~2 min) · 2ª ~50 s · múltipla escolha 62 ms · correção aberta 14 s | 1ª geração: laço de espaços em branco até o limite (17,7 mil caracteres); a mensagem técnica apareceu crua no painel. "Me testa…" no chat abre o quiz **conversacional**, não o estruturado (usado o botão Quiz). Três níveis ok; aplicação ligada a 43:27; lembrar/entender vêm de trechos anteriores (sessão prévia do vídeo). Resposta pela metade corretamente marcada **parcial**, com o que acertou, o que faltou e link para 43:27. |
| 11. "Qual meu próximo passo?" | PASS | PASS | 1ª palavra 5,2 s · turno 7,7 s · reflexão falhou | Recomendação específica da sessão: rever 43:23–43:41 para fechar a lacuna do quiz. "Directly" em inglês; não usou a hipótese nem a thread. |

**Chamadas ao OpenRouter nesta etapa: 14** (confirmado em `/api/v1/key`: 15 → 29 no dia; restam 21).
Duas acima da meta de 10–12: uma resposta vazia e uma geração de quiz que falhou, ambas refeitas uma vez.

### Problemas do LENS (engenharia/produto), para decidir antes de corrigir

1. **Integridade da memória:** a reflexão marcou a hipótese H1 como "apoiada" citando a própria fala
   do companion ("o companheiro reforçou…"). Mudar status de hipótese deveria exigir evidência do
   vídeo ou raciocínio do usuário, não a afirmação do modelo.
2. **Rótulos internos vazam:** "H1" aparece no resumo da thread mostrado ao usuário.
3. **Título do insight:** derivado da última resposta com markdown cru e, após um debate, é a tese
   (errada) reformulada.
4. **Erros técnicos crus:** "Resposta estruturada incompleta (length)." aparece no painel do quiz.
5. **Resposta perdida:** quando a única saída do modelo é uma ferramenta inválida, o usuário vê só
   um erro genérico.
6. **Dois caminhos de quiz:** pedir "me testa" no chat não leva ao quiz estruturado.
7. **Precisão da retomada:** 1 s (parâmetro `start` do YouTube); um `seekTo` após o player ficar
   pronto daria o ponto exato.
8. **Reflexão silenciosa:** falhas deixam a thread desatualizada sem sinal (por desenho, ADR-005),
   mas com este modelo 3 de 5 falharam.

### Limitações do modelo temporário (não são bugs do LENS)

- Chamadas estruturadas com raciocínio esgotam o limite sem produzir texto (3 de 5 reflexões) ou
  entram em laço de espaços (quiz).
- Emite só uma ferramenta inválida, sem texto.
- Rigor: afirma hipótese aberta como fato; concede ponto falso no debate.
- Forma: trechos em inglês, emojis, tabelas, erros de contagem, respostas longas.
- Latência: 1ª palavra 1,7 s (direto) a 8,5 s (desafio); quiz ~50 s; reflexões 16–19 s.

## Correções pós-Etapa 2 (2026-09-28)

Os 8 problemas do LENS listados na Etapa 2, corrigidos e testados com dublês (nenhuma chamada ao
modelo real nesta rodada). Falta revalidar com a API real.

| # | Problema | Correção | Teste |
|---|---|---|---|
| 1 | Hipótese "apoiada" pela fala do próprio companion | Proveniência de evidências verificada no servidor (ADR-017) | 5 casos obrigatórios + citação inventada (API) |
| 2 | Rótulo "H1" no resumo mostrado ao usuário | Rótulos H/Q/S/M removidos de thread, notas, perguntas, memórias e resumo da sessão | unitário + API |
| 3 | Título do insight com markdown e com a tese errada | Texto limpo; ignora frases que repetem a pergunta; prefere a objeção/conclusão | unitário com a resposta real da Etapa 2 |
| 4 | "Resposta estruturada incompleta (length)" na tela | Mensagem clara; motivo técnico só no log; "Tentar de novo" no painel do quiz | adaptador + store |
| 5 | Resposta perdida quando só havia ferramenta inválida | Uma nova tentativa só em texto, sem ferramentas | API |
| 6 | "Me testa…" abria o quiz conversacional | Comando local abre o quiz estruturado (texto ou voz); "me faz uma pergunta" segue no chat | domínio + store |
| 7 | Retomada com precisão de 1 s | Após o player ficar pronto, posiciona no ms exato sem tocar | **verificado no player real**: 43:31,5 exato, pausado |
| 8 | Falha da reflexão silenciosa | A próxima reflexão recupera as trocas não processadas (até 8 mensagens) e as vincula à thread; "resumo pendente" no cabeçalho da thread | API (3 falhas seguidas e recuperação) |

## Revalidação real das correções (2026-09-28)

Com o modelo temporário (Dots 3 Note via OpenRouter), pela interface, numa sessão nova. Falhas
estruturadas foram provocadas **só por configuração**, sem mudar código nem prompt: a reflexão e o
quiz foram apontados para um modelo gratuito sem suporte a JSON estruturado
(`cohere/north-mini-code:free`), e o OpenRouter recusou; o companion seguiu no Dots.

| # | Item | Resultado | Evidência |
|---|---|---|---|
| 1 | Integridade: concordância do companion | **PASS** | Hipótese criada em 40:09 (trecho sobre estimar a perda). O companion concordou duas vezes ("Sua hipótese está correta"); o modelo propôs "apoio" usando a própria frase do usuário e o servidor recusou. Hipótese seguiu `open`. |
| 1 | Integridade: evidência real | **PASS** (após correção) | Em 43:36, `open` → `supported` com 3 evidências `video_transcript` verificadas e reais ([43:30], [43:36], [43:41]). Confiança inalterada; nenhuma fala do assistant no histórico da hipótese. |
| 2 | Repetição | **PASS** | Duas confirmações e uma terceira com citação: confiança continuou nula, sem eventos novos. |
| 3 | Evidência inventada | **PASS** | O modelo propôs apoio citando "tokens only look at the past…" em 40:05, frase que não existe; verificada como não independente e recusada (registro de auditoria no log). |
| 4 | Recuperação da thread | **PASS** (após correção) | Reflexão provocada a falhar → "resumo pendente" na UI e mensagens com `reflected_at` vazio. Na reflexão seguinte: 0 pendentes, resumo incluiu a troca que falhou ("token 5 só fala com os anteriores"), indicador sumiu. |
| 5 | Insight após debate | **PASS** | Título "A premissa de que a máscara serve somente para economia ignora sua razão fundamental." — a objeção, sem markdown, sem a tese errada; 43:36, sessão certa; memória com origem `assistant_statement`; 0 chamadas. |
| 6 | Falha do quiz | **PASS** | Painel: "O modelo não respondeu. Tente de novo." + "Tentar de novo"; com a API normal, o botão gerou o quiz (43 s, três níveis ligados a 43:27). |
| 7 | "Me testa" pelo chat | **PASS** | Abriu o quiz estruturado; mensagens (10) e turnos (5) inalterados. |
| 8 | Retomada fracionária | **PASS** | Pausa em 43:31,5 → frontend reiniciado → cartão 43:31 com resumo e hipótese → Continuar: 2611500 ms exatos, pausado, duração 1:56:20; 16 mensagens, thread e marcações presentes (o quiz ativo foi restaurado, como previsto). |

**Chamadas reais nesta revalidação: 15** (OpenRouter: 29 → 44 no dia). As chamadas recusadas por
falta de suporte a JSON estruturado não contaram. **Latências:** 1ª palavra 1,5–2,3 s (direto) e
8,0 s (desafio); turno 3,0–6,5 s (direto) e 15,6 s (desafio); reflexão 20,6–39,4 s; quiz 43 s.

### Bugs que só o fluxo real mostrou (corrigidos e cobertos por testes)

1. **Recuperação da thread não funcionava com thread existente.** As mensagens nascem vinculadas à
   thread ativa, então "sem vínculo" não indicava "não refletida"; o teste com dublê só cobria falhas
   antes de existir thread. Correção: `messages.reflected_at` (migration 0008), gravado quando uma
   reflexão processa a mensagem; a recuperação usa essa marca. Teste novo: thread existente, três
   falhas seguidas e recuperação.
2. **Falso negativo do verificador de evidências.** Uma citação real que cobria três linhas veio com
   referência no formato em que o LENS mostra a transcrição (`[43:30]` ou intervalo) e foi recusada.
   Correção: a referência aceita colchetes e intervalos de até 60 s; as palavras continuam tendo de
   aparecer naquele trecho. Testes com a citação real, a inventada e a real no lugar errado.

### Diferenças entre dublês e modelo real

- O modelo tentou promover a hipótese com a **fala do usuário**, não com a do assistant — os dois
  caminhos estão bloqueados.
- Na **resposta ao vivo** o modelo aceitou a citação falsa como fala do vídeo e mostrou o rótulo
  "H1"; a limpeza de rótulos cobria thread, notas, memórias e resumo, não o texto da resposta
  (a regra está no prompt e o modelo a ignorou). Corrigido na seção seguinte.
- No debate, o modelo concede de novo um ponto falso (a máscara "economiza memória").
- Uma marcação criada na Etapa 2, antes da correção 3, mantém o título antigo com markdown.

## Correção de apresentação e grounding do texto final (2026-09-28)

Camada no servidor, antes de persistir a resposta, sem depender do prompt e sem chamada ao modelo
(detalhes no ADR-017). O `answer.done` substitui o texto transmitido; por isso o estado final, o
banco e a resposta restaurada ficam limpos. Memória, regra de evidência, provedor e prompts não
mudaram.

| Parte | O que faz |
|---|---|
| Rótulos internos | Só os rótulos mostrados ao modelo naquele turno (H/Q/S): "H1 está correta" → "Sua hipótese está correta"; "(H1)" sai; "hipótese H1" → "hipótese". "Q1 de 2024", "chip M1", "H10", "h1" ficam. |
| Atribuição ao vídeo | Frase com fonte ("o vídeo", "o professor", "Karpathy", "ele diz em [..]", "no vídeo") **e** timestamp ou citação é conferida com a medida do ADR-017 (≥ 60% das palavras a até 20 s). Confere: fica. Refutada (citação ausente, momento sem transcrição, eco da fala do usuário, ou comparável e divergente): vira "Uma possível interpretação é que…" ou a frase sai; se nada sobra, "Não encontrei isso na transcrição do vídeo." Auditoria no log. |

**Testes (dublês):** 12 novos na API. São os 5 obrigatórios: "H1" não aparece no texto final;
`[43:36]` real permanece; `[40:05]` com a citação falsa deixa de ser atribuída ao vídeo; texto sem
referência inalterado; streaming, em que o delta contém "H1" mas `answer.done`, o banco e
`GET /messages` não. Os demais cobrem os formatos reais do modelo, os parecidos que ficam, eco do
usuário, momento sem transcrição, paráfrase em outro idioma e a resposta inteira refutada.

**Sobre respostas reais já salvas** (18 respostas do modelo nas Etapas 2 e revalidação, rodadas
offline pela camada, sem chamada nova):

- Nomeou "H1" nas 5 que o tinham.
- Achou 9 atribuições: as 2 citações reais (`[43:23]`, `[43:41–43:45]`) ficaram; a citação
  inventada em `[40:05]` foi refutada e a frase saiu; as 6 paráfrases em português de um vídeo em
  inglês ficaram (não comparáveis).
- Nenhuma outra frase mudou.

**Não validado com chamada real nova** (0 chamadas nesta correção). **Gate:** typecheck, lint,
306 testes (schemas 5, domínio 72, desktop 73, API 156) e build, todos verdes.

**Limites conhecidos:**

- Paráfrase em português de vídeo em inglês não é verificável palavra a palavra: fica como está,
  salvo quando só repete a fala do usuário.
- Atribuição sem timestamp nem citação ("o vídeo está explicando…") fica fora do escopo.
- Durante o streaming o texto bruto aparece por um instante antes de ser substituído, e a voz (TTS)
  lê o texto transmitido.
- As 5 respostas antigas do banco de dev com "H1" não foram reescritas; a correção vale para
  respostas novas.

## Luna Provider Validation

**Estado (2026-09-28): rodadas 1 e 2 executadas com a API real — os 13 itens exercitados; 10
PASS e 3 PASS COM RESSALVAS (retrieval, integridade pelo fluxo do modelo, resumo).**

- Provider `openai`, modelo `gpt-6-luna`, Responses API, tier cobrado `default` (Standard).
- Effort `none` nos turnos diretos; os modos e chamadas estruturadas usam o padrão do produto
  (reflexão e quiz `low`, desafio e resumo `medium`), sem ajuste.
- Rodada 2: embeddings ligados (`text-embedding-3-small`, 1536) e backfill oficial executado.
- Nenhum prompt alterado. O OpenRouter continua configurado como fallback.

O desenho está no ADR-018.

**Pronto e testado só com dublês (Etapa 2.9):**

- **Seleção por configuração:**
  - OpenRouter continua como fallback até existirem chave **e** `OPENAI_CHAT_MODEL`.
  - O id do Luna nunca é presumido.
  - `LENS_AI_PROVIDER` troca nos dois sentidos.
- **Adaptador OpenAI:**
  - Streaming, tools estritas, JSON estruturado estrito.
  - Cancelamento (o sinal chega ao SDK e o abort passa intacto).
  - Recusa exibida como texto e usage.
  - Erros 401, 404, 400, 429 (limite e falta de saldo), conexão e JSON inválido.
- **Embeddings:**
  - `text-embedding-3-small`, pedido com `dimensions: 1536`, ordem preservada.
  - Recusa vetor de outra dimensão; cache só de consultas únicas.
  - `LENS_EMBEDDINGS=off` mantém embeddings e backfill desligados.
- **Banco:** as 5 colunas `vector` (transcrição, memórias, hipóteses, perguntas, threads) são
  `vector(1536)`, cada uma com HNSW `vector_cosine_ops` e busca por `<=>`; conferido no catálogo
  do Postgres de teste.
- **Voz:** transcrição e TTS com ids próprios, independentes do chat.

### Checklist (marcado só com chamada real)

- [x] conexão real — `connection`: chave aceita; `gpt-6-luna` e `text-embedding-3-small` existem
- [x] resposta simples — `minimal`: "ok", 2,44 s
- [x] streaming — `stream`: 1ª palavra 0,86 s, total 1,18 s
- [x] contexto temporal — turno real em 43:14: janela 41:14–43:24, "isso" resolvido para 43:14–43:23
- [x] structured output — `structured` (JSON estrito na 1ª tentativa) e a reflexão real
- [x] reflection — turno real: thread atualizada, 0 mensagens pendentes
- [x] debate — rodada 2: objeção real, não cedeu à réplica, referências reais, sem rótulos
- [x] quiz — rodada 2: três níveis, JSON válido de primeira, correto / parcial / incorreto distinguidos
- [x] tool calling — `tool`: `seek_video` válido (1:05, auto)
- [x] integridade de hipótese — rodada 2, **com ressalva**: nada foi promovido sem evidência; a contestação veio com 2 citações reais verificadas; o apoio via evidência recuperada por embeddings só foi exercitado na regra do servidor, não pelo modelo
- [x] embeddings 1536 — `embedding`: 1536 dimensões, norma 1,000; rodada 2: 1 vetor persistido e depois o backfill
- [x] retrieval pgvector — rodada 2, **com ressalva**: o trecho certo vem em 1º, mas entram trechos e memórias pouco relevantes
- [x] resumo de sessão — rodada 2, **com ressalva**: uma hipótese `open` aparece como conceito sólido

### Resultado da rodada 1 (2026-09-28)

| Chamada | Resultado | Latência | 1ª palavra | Entrada | Cache | Saída | Reasoning |
|---|---|---|---|---|---|---|---|
| Conexão (2 consultas de modelo, sem tokens) | PASS | — | — | — | — | — | — |
| Resposta mínima (sem streaming) | PASS | 2,44 s | — | 12 | 0 | 5 | 0 |
| Streaming curto | PASS | 1,18 s | 0,86 s | 37 | 0 | 24 | 0 |
| Structured output | PASS | 1,68 s | — | 66 | 0 | 22 | 0 |
| Tool call (`seek_video`) | PASS | 1,29 s | — | 173 | 0 | 32 | 0 |
| Embedding (1 texto) | PASS, 1536 dim. | 1,41 s | — | não informado pelo adaptador | — | — | — |
| Turno real do LENS (43:14, modo direto) | PASS | 2,48 s | 1,61 s | 3.033 | 0 | 69 | 0 |
| Reflexão desse turno (`low`) | PASS | 3,99 s | — | 2.490 | 0 | 262 | 83 |

Nenhuma chamada falhou; nenhum erro retornado.

**Chamadas:**
- 7 cobradas: 6 de chat e 1 de embedding.
- 4 consultas de modelo gratuitas (a etapa de conexão rodou duas vezes).

**Tokens de chat:** 5.811 de entrada e 414 de saída (83 de reasoning).

**Custo estimado:** ≈ US$ 0,0008, usando os preços do spec para o GPT-6 Luna (0,10 / 0,01 /
0,50 por 1M), ainda não confirmados. O LENS grava `costUsd` nulo porque `OPENAI_CHAT_PRICING`
não está definido; isso é proposital.

**Turno real:**

- **Pergunta:** "O que ele quis dizer com isso?" em 43:14, na sessão aberta do vídeo do Karpathy
  (histórico de 16 mensagens).
- **Resposta:** "Ele quer que os tokens troquem informação, mas respeitando a ordem da
  sequência: o token na posição 5 não pode receber informação dos tokens 6, 7 e 8
  [43:14–43:23]. Assim, ao prever o próximo token, o modelo não consulta tokens que ainda estão
  no futuro."
- **Conferido:**
  - Fiel à transcrição (43:23 "should not communicate with tokens in the sixth seventh and eighth").
  - Sem rótulos internos e sem atribuição recusada pelo grounding.
  - Persistida como `complete`, com usage e latência.
  - Thread renomeada para "Função da máscara causal", com resumo coerente e sem rótulos.
  - 0 mensagens com `reflected_at` pendente.
- **Hipótese criada:** a reflexão registrou uma hipótese `open` a partir do debate anterior ("A
  máscara causal existe só para economizar memória na atenção"). Veio sem evidência nem confiança
  e com nota honesta ("O usuário apresentou essa hipótese e pediu que o companion discordasse").

### Luna × Dots — mesma pergunta em 43:14

O Dots é o da Etapa 2, passo 3, com histórico menor na sessão; nenhum prompt foi alterado para
nenhum dos dois.

| Critério | GPT-6 Luna | Dots 3 Note (OpenRouter) |
|---|---|---|
| 1ª palavra | 1,61 s | 1,69 s (Etapa 2); 1,86 s (Etapa 1) |
| Tempo total do turno | 2,48 s | 4,47 s (Etapa 2); 4,25 s (Etapa 1) |
| Reflexão | 3,99 s, JSON válido na 1ª tentativa | 18,5 s; falhou em 3 de 5 reflexões na Etapa 2 |
| Aderência ao contexto | "isso" = 43:14–43:23, correto | "isso" = 43:16–43:27, correto; afirmou como fato a hipótese aberta do usuário |
| Português | correto, sem termos soltos em inglês | correto nesse turno; "position" e "directly" em outros |
| Concisão | 2 frases, 45 palavras | 78 palavras (Etapa 2); 93 palavras em 2 parágrafos (Etapa 1) |
| Formatação | texto puro | texto puro nesse turno; tabelas e emojis em outros modos |
| Atribuição ao vídeo | intervalo `[43:14–43:23]`, correto | nenhum timestamp nesse turno |
| Structured output | nativo e estrito, sem ajuste | exigiu folga de 2,5× no orçamento e aceitar JSON em cercas; falhas frequentes |

### Incompatibilidades e pendências encontradas

- **Na API: nenhuma.** Foram aceitos: Responses API, `reasoning.effort: none`, `text.verbosity`,
  tools estritas, `json_schema` estrito, `store: false`, `prompt_cache_key` e embeddings com
  `dimensions: 1536`.
- **No LENS:**
  - O intervalo `[43:14–43:23]` num só colchete não vira referência nem chip clicável: o parser
    (`TIMESTAMP_REF_PATTERN`, `MessageText.tsx`) só reconhece `[m:ss]` isolado. O Dots também
    escrevia `[43:41–43:45]`. Decisão pendente.
  - `costUsd` fica nulo até `OPENAI_CHAT_PRICING` ser definido com o preço confirmado.
  - O adaptador de embeddings não expõe o usage.
  - Cache de prompt: 0 tokens em cache neste primeiro turno, o esperado; medir nos seguintes.
- **Instrumentação adicionada nesta rodada:**
  - Reasoning tokens no usage.
  - Tokens da reflexão na telemetria `companion.reflection`.
  - Passo "resposta mínima" no `luna-check`.
- **Teste corrigido:** o teste de cancelamento abortava num timer fixo de 50 ms, que disparava
  antes de o turno começar (o preparo levava 56–60 ms). Agora aborta no primeiro trecho, de forma
  determinística; o comportamento não mudou.
- **Gate:** typecheck, lint, 328 testes (schemas 5, domínio 72, desktop 73, API 178) e build,
  todos verdes.

### Rodada 2 — embeddings reais e fluxos completos (2026-09-28)

**Preço (configurável, sem lógica de negócio dependente dele).** Conferido nas páginas oficiais
da OpenAI (modelo e tabela de preços) em 2026-09-28:

- **GPT-6 Luna, Standard, contexto curto:** US$ 0,10 entrada / 0,01 entrada em cache / 0,50
  saída por 1M. Batch e Flex custam 50%; Fast, 2×. Acima de 272K tokens de entrada, 2× na
  entrada e 1,5× na saída, o que o LENS não atinge.
- **`text-embedding-3-small`:** US$ 0,02 por 1M.
- **Tier realmente usado:** `service_tier = default` (Standard), confirmado em toda resposta.
- **Configuração:** os preços ficam em `OPENAI_CHAT_PRICING` e `OPENAI_EMBEDDING_PRICING`. Não há
  mais preço embutido no código.
- **Registro de uso:** cada requisição à OpenAI vira uma linha `ai usage` no log, com tipo,
  modelo, tokens (entrada, cache, saída, reasoning), tier, latência e custo estimado.

**1–2. Primeiro embedding persistido** (antes de qualquer backfill):

- Trecho `seq 67` do vídeo do Karpathy (43:12–43:50, contém 43:36).
- Gerado pelo `OpenAIEmbeddingProvider` e gravado pelo mesmo `setChunkEmbeddings` da ingestão,
  com checagem explícita `length === 1536` antes da escrita.
- **Conferido:**
  - `vector_dims = 1536`, vídeo certo e texto idêntico.
  - 1 vetor em 182 trechos, sem duplicata (182 ids distintos).
  - O plano usa `transcript_chunks_embedding_hnsw`.
  - "por que um token não pode enxergar o futuro?" recuperou esse trecho, similaridade 0,459.
- **Custo:** 2 chamadas de embedding, 133 tokens.

**3. Backfill oficial:** `LENS_EMBEDDINGS=on` + reinício da API, que retoma a ingestão e embeda
memórias, hipóteses e threads no boot.

| Tipo | Criados | Ignorados | Falhas |
|---|---|---|---|
| Trechos de transcrição | 181 | 1 (o do passo 2) | 0 |
| Memórias | 6 | 0 | 0 |
| Hipóteses | 3 | 0 | 0 |
| Perguntas abertas | 0 | 0 (não havia) | 0 |
| Threads | 3 | 0 | 0 |

- **Tempo e custo:** 4,8 s no total; 5 chamadas (lotes de 128 e 53 trechos, mais 3 de memória
  longa), 25.664 tokens, ≈ US$ 0,00051.
- **Idempotência:** um segundo boot fez 0 chamadas e 0 linhas em 36 ms; as contagens não
  mudaram e os 182 ids continuam distintos. A escrita só preenche `embedding IS NULL`.

**4. Retrieval semântico real** (consultas em português contra transcrição em inglês; top-5 bruto):

| Consulta | 1º colocado | Similaridade (distância) | Demais do top-5 |
|---|---|---|---|
| "por que um token não pode enxergar o futuro?" | 43:12–43:50 (o trecho certo) | 0,459 (0,541) | 0,319–0,383, todos sobre tokens e atenção causal |
| "como deixar a medição do erro de treino menos barulhenta?" | 39:58–40:36 (`estimate_loss`, certo) | 0,347 (0,653) | 0,286–0,328: laço de treino e, pouco relevante, dropout (1:40:11) |
| "receita de bolo de cenoura…" (não relacionada) | 47:36 | 0,102 (0,898) | ≤ 0,100: nada passa |
| "como funciona o câmbio de uma bicicleta?" (não relacionada) | 1:42:10 | **0,224** (0,776) | ≤ 0,210: nada passa, mas a margem para o limiar do turno (0,25) é pequena |

- **Memórias:** a mais próxima da 1ª consulta teve 0,673 (limiar 0,35). Nas não relacionadas o
  máximo foi 0,205.
- **Hipóteses:** a `supported` teve 0,709 na 1ª consulta.

**5. Companion + retrieval.** Turno real em 43:40 (janela 41:40–43:50) perguntando por que o
`print` da loss virou uma função que estima a loss (conteúdo em 39:58–40:36):

- **Contexto temporal:** 41:40–43:50, 39 linhas.
- **Recuperado por embeddings:** 39:58–40:36 (0,454, o trecho certo), 35:45 (0,433), 1:40:11
  (0,404, dropout, **irrelevante**, ainda não assistido) e 39:14 (0,377).
- **Memórias recuperadas:** 3, entre 0,355 e 0,390, todas sobre máscara causal e **irrelevantes**
  para a pergunta. Hipóteses: nenhuma.
- **Resposta:** usou só o trecho certo e está fiel ao vídeo. "Ele explica que a loss de um único
  batch é 'ruidosa'… tira a média, dando uma estimativa mais estável… [39:58–40:36]."
- **Latência:** 1ª palavra 3,53 s (busca 0,90 s), resposta 4,41 s, reflexão 4,81 s.
- **Achados:**
  - O modelo **recebe** resultados irrelevantes porque os limiares (0,25 para transcrição, 0,35
    para memória) deixam passar tudo do mesmo domínio. O Luna os ignorou, mas eles ocupam
    contexto.
  - Pergunta com "isso" é tratada como dêitica e acrescenta os últimos 45 s da janela à consulta.
    Numa primeira versão da pergunta ("…Por que ele fez isso?"), isso dominou a busca, e o
    trecho certo não foi recuperado.
  - Limiares e consulta dêitica não foram alterados; ficam para calibração (spec §68).

**6. Integridade de hipótese** (Luna real + embeddings):

- **A — memória do assistant semanticamente próxima:**
  - **Fluxo do modelo:** turno em 40:10 insistindo que "você mesmo registrou" que a máscara serve
    para economizar. Estavam em jogo a hipótese `open` e duas memórias do assistant (0,709 e
    0,667). O Luna respondeu "Não. O registro anterior não confirma isso…", e a reflexão não
    propôs mudança. A hipótese seguiu `open`, sem evento.
  - **Regra do servidor com os dados reais recuperados:** as 4 memórias em jogo (2
    `assistant_statement`, 2 `user_statement`) saem `independent=false` e não podem apoiar nem
    contestar.
- **B — evidência do vídeo recuperada por embeddings:**
  - Pedidos para guardar um fato do vídeo viraram marcações. A memória salva ficou
    `user_statement` (palavras do usuário), o correto; nenhuma memória de origem vídeo foi criada
    pelo fluxo.
  - A hipótese sobre a média da loss foi criada `open` (no 2º pedido explícito). O companion
    recuperou 39:58–40:36 por embeddings e citou a frase real "so this will be a lot less noisy"
    [40:24].
  - Mesmo assim a reflexão **não propôs apoio**. Ela só recebe a transcrição da janela temporal
    (43:xx) e registrou "ainda não há uma nova evidência do transcript disponível neste trecho".
  - **Regra do servidor com a transcrição real:** as duas frases reais (40:24 e 39:51) saem
    verificadas e podem apoiar; uma frase inventada em 40:24 é recusada.
- **Contestação real com evidência:** no debate, a tese "máscara é só detalhe de implementação"
  passou a `challenged` com 2 citações `video_transcript` verificadas (43:23 e 43:36).
- **Conclusão:** o retrieval semântico não contorna o ADR-017; nada foi promovido sem evidência
  verificada. **Ressalva:** a reflexão não vê os trechos recuperados por embeddings, então uma
  hipótese sustentada por um trecho fora da janela fica `open`. É conservador, e fica para
  decisão.

**7. Debate** (tese da Etapa 1, "Discorda de mim."):

- **Turno 1:** modo `challenge`, 1ª palavra 6,49 s, resposta 8,05 s, 305 reasoning tokens.
  - Concedeu só o verdadeiro (a máscara é uma operação técnica).
  - Objeção real: discrepância entre treino e inferência.
  - Citou [43:23–43:30], real, e marcou separadamente o que é "conhecimento geral".
- **Turno 2:** réplica fraca ("aprende mais contexto, não faz mais sentido?"). Respondeu "Não
  para um modelo autoregressivo…", manteve a objeção e citou [43:23–43:36], real.
- Sem atribuição falsa nem rótulos internos no estado final.

**8. Quiz** (escopo recente, 43:40):

- **Geração:** 12,1 s, JSON válido na primeira tentativa, em português.
  - [0] lembrar, múltipla escolha, fonte 39:40 (exata).
  - [1] entender, múltipla escolha, fonte 42:53 (**imprecisa**: cai na preparação, cerca de 20 s
    antes da explicação).
  - [2] aplicar, diagnóstico aberto, fonte 43:27 (exata).
- **Respostas:**
  - [0] correta → **correct** (local, 85 ms).
  - [1] errada → **incorrect** (local, 15 ms).
  - [2] parcial ("o erro é deixar o token 5 ver 6, 7 e 8", sem a regra) → **partial** (Luna,
    2,48 s): reconheceu o que acertei, disse o que faltou e sugeriu rever 43:27.
- **Encerramento:** identificou em 3,59 s um ponto fraco coerente com as duas respostas erradas.

**9. Resumo de sessão** (9,44 s, JSON válido):

- Ideias do usuário, conceitos sólidos, pontos incertos, perguntas abertas, hipóteses revistas e
  próximo passo, todos coerentes com a conversa.
- As hipóteses `open` da máscara-economia e `challenged` da atenção bidirecional aparecem como
  contestadas, não como fato.
- **Ressalva:** a hipótese `open` sobre a média da loss aparece em "conceitos sólidos". O vídeo
  diz isso (40:22), mas o registro ficou `open` pela limitação do passo 6.
- O formato não tem campos separados para fatos do vídeo, conclusões e insights, nem para
  hipóteses ainda abertas.

**10. Referências com intervalo (não corrigido, registrado).** Nesta rodada, `[39:58–40:36]`,
`[43:14–43:45]`, `[43:23–43:30]` e `[43:23–43:36]` não viraram chip nem referência. `[40:10]`,
`[40:24]` e `[39:51]` viraram. Fica como melhoria de UI separada.

**Chamadas, tokens, cache e custo da rodada 2:**

| | Chamadas | Entrada | Em cache | Saída | Reasoning | Custo estimado |
|---|---|---|---|---|---|---|
| Luna: turnos (streaming) | 10 | 40.186 | 8.520 | 1.014 | 305 | |
| Luna: reflexões | 10 | 31.287 | 10.629 | 3.727 | 2.165 | |
| Luna: quiz, correção, ponto fraco, resumo | 4 | 6.780 | 0 | 1.873 | 616 | |
| Luna: resposta mínima (tier) | 2 | 24 | 0 | 10 | 0 | |
| **Luna total** | **26** | **78.277** | **19.149 (24%)** | **6.624** | **3.086** | **≈ US$ 0,0094** |
| Embeddings (medidos) | 29 | 27.139 | — | — | — | ≈ US$ 0,00054 |
| Embeddings (não medidos\*) | 16 | ≈ 1.500 (estimado) | — | — | — | ≈ US$ 0,00003 |

\* 12 chamadas dos turnos B1–B4, cujo log se perdeu na interrupção, e 4 dos scripts de
diagnóstico, que não registravam uso.

- **Custo total da rodada 2:** ≈ **US$ 0,010**.
- **Cache de prompt:** acertou 1.420 tokens por turno e 1.181 por reflexão enquanto as chamadas
  estavam próximas. Depois da pausa de ~2 h, voltou a 0.
- **Latência:** a busca semântica (0,5–1,9 s de embedding da pergunta) entrou no caminho crítico.
  A 1ª palavra foi de 2,3–4,0 s nos turnos diretos, contra 1,6 s na rodada 1 sem embeddings.

**Outros ajustes desta rodada:**

- Registro de uso por requisição nos adaptadores OpenAI e resumo do backfill no boot.
- Preço de embeddings por `OPENAI_EMBEDDING_PRICING`.
- O `luna-check` mostra o tier e encerra sem `process.exit` (evita uma asserção do libuv no
  Windows).
- Testes novos para o registro de uso e para o preço.
- Scripts de diagnóstico temporários foram usados e apagados.

### Procedimento (rodadas 1 e 2 executadas em 2026-09-28)

**Rodada 1 (mínima).** São 6 chamadas com tokens: stream, structured, tool, embedding, turno e
reflexão. Antes delas vêm 2 consultas de modelo sem tokens. Não há backfill.

1. Em `services/api/.env`, preencher:
   - `OPENAI_API_KEY`;
   - `OPENAI_CHAT_MODEL` com o id oficial do Luna;
   - `LENS_EMBEDDINGS=off`;
   - opcional, `OPENAI_CHAT_PRICING`.

   Manter `OPENROUTER_API_KEY` (fallback). Com chave e id, o provider passa a ser `openai` sem
   precisar de `LENS_AI_PROVIDER`.
2. Conferir chave e ids, sem tokens (se o id der 404, corrigir `OPENAI_CHAT_MODEL` e repetir):

   ```bash
   pnpm --filter @lens/api luna-check -- --until=connection
   ```
3. Chamadas diretas, parando na primeira falha:

   ```bash
   pnpm --filter @lens/api luna-check -- --until=embedding
   ```
4. Reiniciar a API (servidor de preview "api" ou `pnpm --filter @lens/api dev`). O log de boot
   deve mostrar `AI provider: openai (companion model <id>)` e
   `embeddings (desligados: LENS_EMBEDDINGS=off)`.
5. Um turno real do LENS (vídeo do Karpathy, 43:14):

   ```bash
   pnpm --filter @lens/api luna-check -- --only=lens
   ```
6. Registrar aqui latências, usage e custo de cada etapa; marcar só o que passou.

**Rodada 2 (só com autorização, porque liga o backfill da Etapa 3).**

1. `LENS_EMBEDDINGS=on` e reiniciar a API. O boot embeda as transcrições pendentes, as memórias,
   as hipóteses e as threads.
2. Uma busca semântica pelo endpoint de contexto (retrieval pgvector).
3. Pela UI, como na revalidação:
   - debate;
   - quiz;
   - integridade de hipótese;
   - resumo de sessão.

**Voltar ao fallback:** `LENS_AI_PROVIDER=openrouter` e reiniciar a API.

## Etapa 3.1 — Retrieval & Memory Grounding (2026-09-28)

Correções dos problemas que o retrieval real revelou, **antes** da memória entre vídeos. Nada foi
ajustado para o Luna; o ADR-017 não ficou mais permissivo. Desenho no ADR-019.

### 1. Benchmark de retrieval

- **Onde:** `services/api/bench/retrieval.json` e `pnpm --filter @lens/api bench:retrieval`.
- **Cobertura:** 39 consultas sobre o vídeo do Karpathy, no português do usuário contra a
  transcrição em inglês:
  - A (8), relevante e lexicalmente próxima;
  - B (9), relevante e parafraseada;
  - C (6), mesmo assunto, outro trecho: o trecho "óbvio" conta como falso positivo;
  - D (9), não relacionada, 2 delas vizinhas do domínio;
  - E (7), dêiticas, com posição.
- **Gabarito:** trechos esperados e memórias relevantes rotulados à mão a partir da transcrição,
  nunca pelo Luna.
- **Reprodutível:** a busca é a oficial, sem limiar; os vetores das consultas ficam em cache
  (`.cache/`) e reexecuções não chamam a API.

<details><summary>Resultado por consulta (top-5 bruto, similaridade, posição do esperado)</summary>

| id | cat | expected rank | top-5 (m:ss sim; * = expected, ! = other segment) | best memory (sim, relevant?) |
|---|---|---|---|---|
| A1 | A | 1 | 39:58 0.667*, 35:45 0.467, 28:09 0.444, 35:11 0.394, 25:05 0.390 | 0.641 yes |
| A2 | A | 1 | 25:05 0.686*, 25:41 0.537*, 28:09 0.502, 27:30 0.415, 30:03 0.382 | 0.315 no |
| A3 | A | 1 | 1:17:18 0.540*, 1:16:39 0.453, 1:21:39 0.419, 1:22:18 0.416, 1:18:35 0.407* | 0.206 no |
| A4 | A | 1 | 8:08 0.659*, 3:36 0.555, 12:48 0.535, 6:54 0.515, 1:41:26 0.483 | 0.144 no |
| A5 | A | 1 | 1:33:50 0.688*, 1:35:01 0.524*, 1:36:18 0.523, 1:34:25 0.501*, 1:35:46 0.416 | 0.219 no |
| A6 | A | 1 | 1:38:18 0.433*, 1:40:11 0.424*, 1:38:57 0.361*, 35:45 0.317, 40:32 0.298 | 0.394 no |
| A7 | A | 1 | 11:29 0.671*, 1:49:41 0.471, 10:42 0.433, 4:53 0.430, 12:48 0.409 | 0.443 no |
| A8 | A | 4 | 1:02:35 0.490, 47:01 0.451, 54:31 0.446, 48:23 0.419*, 44:36 0.417 | 0.447 yes |
| B1 | B | 1 | 43:12 0.459*, 56:57 0.383*, 24:20 0.377, 54:31 0.336, 43:45 0.319* | 0.673 yes |
| B2 | B | 1 | 39:58 0.347*, 35:45 0.328, 36:21 0.304, 39:14 0.291, 1:40:11 0.286 | 0.442 yes |
| B3 | B | 1 | 9:28 0.447*, 13:24 0.379, 33:09 0.371, 10:03 0.368*, 36:59 0.367 | 0.401 no |
| B4 | B | 1 | 13:24 0.293*, 1:26:11 0.253, 1:24:10 0.250, 50:14 0.242, 1:15:23 0.238 | 0.405 no |
| B5 | B | 4 | 1:11:30 0.353, 1:15:23 0.351, 1:24:10 0.340, 1:03:59 0.337*, 1:16:39 0.335 | 0.411 no |
| B6 | B | 1 | 1:28:22 0.353*, 1:38:18 0.333, 1:31:57 0.315, 1:38:57 0.300, 1:30:11 0.300* | 0.469 no |
| B7 | B | 1 | 1:51:41 0.431*, 1:52:16 0.423*, 1:54:13 0.359*, 0:32 0.355, 1:55:36 0.345 | 0.361 no |
| B8 | B | — | 4:53 0.344, 1:07 0.319, 1:43 0.317, 1:41:26 0.314, 4:18 0.304 | 0.327 no |
| B9 | B | 1 | 1:22:56 0.350*, 1:22:18 0.318*, 1:24:10 0.314*, 43:45 0.305, 1:15:23 0.288 | 0.311 no |
| C1 | C | 1 | 51:26 0.481*, 47:01 0.478, 1:02:35 0.447, 52:02 0.406*, 50:47 0.402* | 0.424 no |
| C2 | C | 1 | 55:05 0.503*, 56:57 0.482*, 1:17:52 0.473, 55:42 0.456*, 1:18:35 0.448 | 0.445 yes |
| C3 | C | 1 | 43:45 0.448*, 56:57 0.408!, 1:02:35 0.397*, 1:09:37 0.383, 54:31 0.377 | 0.484 yes |
| C4 | C | 2 | 1:46:00 0.484, 1:42:44 0.460*, 11:29 0.456, 1:47:57 0.401, 1:43:28 0.401* | 0.412 yes |
| C5 | C | — | 9:28 0.408, 4:53 0.408, 32:34 0.374, 0:32 0.360, 1:41:26 0.355! | 0.328 no |
| C6 | C | 1 | 35:11 0.396*, 34:31 0.310, 35:45 0.275!, 38:35 0.254, 1:40:11 0.243 | 0.303 no |
| D1 | D | — | 47:36 0.102, 53:15 0.100, 1:09:06 0.094, 1:40:11 0.090, 39:14 0.089 | 0.151 no |
| D2 | D | — | 1:42:10 0.224, 47:36 0.210, 10:03 0.196, 1:42:44 0.175, 59:36 0.174 | 0.205 no |
| D3 | D | — | 47:36 0.092, 53:15 0.089, 1:44:12 0.071, 1:45:23 0.056, 1:44:47 0.055 | 0.119 no |
| D4 | D | — | 50:14 0.100, 55:42 0.088, 54:31 0.087, 52:02 0.086, 47:36 0.082 | 0.162 no |
| D5 | D | — | 35:45 0.077, 1:07 0.064, 1:41:26 0.058, 4:53 0.058, 1:46:41 0.056 | 0.155 no |
| D6 | D | — | 58:09 0.094, 6:54 0.094, 26:16 0.086, 1:29:31 0.083, 47:01 0.075 | 0.146 no |
| D7 | D | — | 0:00 0.116, 8:55 0.089, 0:32 0.081, 45:09 0.079, 1:10:57 0.076 | 0.032 no |
| D8 | D | — | 1:51:02 0.332, 1:28:22 0.316, 1:52:52 0.315, 1:36:58 0.312, 1:48:30 0.304 | 0.385 no |
| D9 | D | — | 1:40:54 0.162, 39:14 0.135, 47:36 0.116, 6:54 0.108, 1:28:56 0.107 | 0.193 no |


`—` na coluna da posição = o esperado não está no top-10. As consultas D não deveriam recuperar
nada.

</details>

### 2. Limiares: antes, candidatos e depois

| Regra (trechos; até 4 por consulta) | recall@1 | recall@3 | falsos positivos | não relacionadas que passam |
|---|---|---|---|---|
| ≥ 0,25 (antes) | 78% | 83% | 54 | 1/9 |
| ≥ 0,30 | 74% | 78% | 50 | 1/9 |
| ≥ 0,35 | 65% | 70% | 36 | 0/9 |
| ≥ 0,40 | 57% | 61% | 26 | 0/9 |
| ≥ 0,25 e a até 0,10 do melhor | 78% | 83% | 36 | 1/9 |
| **≥ 0,25 e a até 0,06 do melhor** | **78%** | **83%** | **28** | **1/9** |

- **Trade-off:** subir o piso absoluto só troca recall por precisão. O pior acerto relevante
  (0,293) fica abaixo da pior não relacionada vizinha ao domínio (D8, redes convolucionais,
  0,332): não há piso que separe os dois grupos.
- **A margem relativa ao melhor resultado** remove metade dos falsos positivos sem perder recall.
- **Memórias** (9 no banco de dev, 3 consultas com memória exigida):
  - 0,35: 3/3 encontradas, 28 falsos positivos, 1/9 não relacionadas passam;
  - **0,40: 3/3, 7 falsos positivos, 0/9**;
  - 0,45: perde uma memória exigida (0,442).
  - A evidência é pequena: poucas memórias, quase todas do mesmo assunto.

**Política adotada**, medida rodando o próprio `selectContext`:

| | recall@1 | recall@3 | falsos positivos | não relacionadas que passam | itens enviados |
|---|---|---|---|---|---|
| Trechos, antes (≥ 0,25, até 4) | 78% | 83% | 54 | 1/9 | 94 |
| **Trechos, depois** (≥ 0,25, a até 0,06 do melhor, até 3) | **78%** | **83%** | **26** | 1/9 | **51** |
| Memórias, antes (≥ 0,35, até 4) | 3/3 | — | 28 | 1/9 | 50 |
| **Memórias, depois** (≥ 0,40, a até 0,08 da melhor, até 2) | **3/3** | — | **6** | **0/9** | **17** |

Hipóteses e perguntas abertas seguem em 0,35, porque o benchmark não as cobre.

### 3. Perguntas com "isso"

**Antes:** a busca por significado colava os últimos 45 s da janela à pergunta.

**Agora:**
- `semanticQuery` = a pergunta como foi feita.
- O referente, o que acabou de ser dito, só entra quando a pergunta não tem assunto próprio.
  "O que ele quis dizer com isso?", "Não entendi essa parte" e réplicas como "você concorda
  comigo?" são pura referência.
- A janela temporal continua no contexto para resolver o "isso"; ela só não entra mais na busca.

| Pergunta | Posição | Busca usada | Posição do esperado: antes → depois |
|---|---|---|---|
| "O que isso tem a ver com reduzir o ruído da loss?" | 43:40 | pergunta | fora do top-10 → 4º (similaridade < 0,25: ainda não passa) |
| "Aquilo que ele falou sobre dividir pela raiz do tamanho da cabeça, pra que serve?" | 1:40:00 | pergunta | fora do top-10 → 2º |
| "Ele disse que a layer norm normaliza as linhas; por que não as colunas?" | 43:40 | pergunta | 1º → 1º |
| "Essa parte do dropout serve pra evitar overfitting?" | 43:40 | pergunta | 1º → 1º |
| "O que ele quis dizer com isso?" | 43:40 | referente | 3º → 4º |
| "O que ele acabou de falar?" | 1:39:10 | referente | 1º → 1º |
| "Não entendi essa parte" | 47:40 | referente | 1º → 1º |

Também avaliei tirar da pergunta as palavras que só apontam. Não trouxe ganho relevante (E1:
4º → 3º; E2 igual) e não foi adotado.

### 4. Seleção de contexto e trace

O modelo não recebe tudo o que passou do limiar. A seleção:
- mantém poucos itens fortes, perto do melhor, dentro do orçamento (3 trechos, 2 memórias);
- descarta o que está na janela temporal ou sobrepõe um trecho escolhido;
- descarta memórias que dizem o mesmo (sobreposição de palavras ≥ 0,6).

Cada turno grava em `messages.metadata.retrieval`: busca usada (`question` / `referent`),
`retrieved`, `selected`, `discarded` com `reason` (`low_score`, `redundant`, `context_budget`,
`provenance_not_useful`) e o conjunto de evidências oferecido à reflexão.

### 5. Reflexão com retrieval

- **Trechos:** os escolhidos vão para a reflexão como itens com proveniência (`R1 [39:58–40:36]
  (this video, similarity 0.34)`) e linha a linha, cada linha com seu timestamp. Uma citação
  deles passa pelo mesmo verificador do ADR-017.
- **Memórias:** só as de origem `video_transcript` ou `external_source`. As demais ficam de fora
  (`provenance_not_useful`), porque o ADR-017 nunca as aceitaria como evidência.
- **Instruções:** não mudaram, só a entrada. Similaridade nunca é prova.

### 6. Integridade (ADR-017), com dublês

| Caso | Resultado |
|---|---|
| A. Memória do assistant quase idêntica à hipótese | vai ao companion como contexto; fora da reflexão; hipótese segue `open` |
| B. Trecho do vídeo achado por embeddings, fora da janela | a reflexão cita uma linha dele; o servidor verifica; `supported` |
| C. Trecho recuperado, mas citação que ele não contém | recusada; hipótese segue `open` |
| D. A mesma memória do assistant em duas sessões, citada em dois turnos | nenhum evento, confiança nula |
| E. Linha real de **outro** vídeo citada como evidência | recusada; os trechos vêm rotulados com o vídeo |

**Limite conhecido:** o servidor verifica a proveniência, não a lógica. Uma linha real do vídeo
que não sustenta a afirmação passaria como evidência. Mitigar isso (por exemplo, exigir relação
mínima entre citação e hipótese) fica para decisão.

### 7. Resumo

- **Seções novas:**
  - "O que o vídeo sustenta": cada item exige citação da transcrição com timestamp; o servidor a
    verifica e descarta o que não confere.
  - Ideias suas, pontos incertos, perguntas abertas e para rever.
  - Hipóteses em aberto, apoiadas, contestadas e revistas, preenchidas pelo **servidor a partir
    do status persistido**. O modelo recebe os status e não os escreve.
- Uma hipótese `open` só pode aparecer como fato se o vídeo literalmente disser aquilo, com a
  citação ao lado.
- Ideias que só repetem uma hipótese saem.
- Orçamento de saída do resumo: 1.600 → 2.400 tokens, porque um resumo real usou 1.559 com
  reasoning.

### 8. Latência (medida antes de otimizar)

As etapas ficam na telemetria: `retrieval.query_embedding`, `retrieval.local`,
`retrieval.vector_query`, `retrieval.selection`, `companion.request_sent`,
`companion.first_token` e `companion.turn_completed`.

**Paralelismo sem mudar comportamento:** quando a busca é a própria pergunta, o embedding começa
junto com as buscas locais (janela, capítulo, thread, histórico).

| Turno real | Embedding da pergunta | Buscas locais (em paralelo) | pgvector | Seleção | Pedido ao Luna | 1ª palavra | Completo |
|---|---|---|---|---|---|---|---|
| 1 | 1.430 ms | 101 ms | 81 ms | 2 ms | 1.620 ms | 3.452 ms | 3.971 ms |
| 2 | 1.203 ms | 22 ms | 32 ms | 1 ms | 1.269 ms | 2.519 ms | 3.235 ms |
| 3 | 1.241 ms | 8 ms | 32 ms | 1 ms | 1.291 ms | 2.649 ms | 3.527 ms |
| 4 | 1.033 ms | 5 ms | 23 ms | 2 ms | 1.074 ms | 2.254 ms | 3.113 ms |

- O embedding da pergunta (1,0–1,4 s) é cerca de metade da 1ª palavra. pgvector e seleção somam
  menos de 100 ms.
- O Luna leva 1,2–1,8 s do pedido à 1ª palavra.
- Nada de Redis nem de serviço vetorial externo. O que ainda daria para investigar, sem mudar
  comportamento: começar o embedding antes das inserções do turno (ganho de dezenas de ms).

### 9. Referências com intervalo

- `[43:14–43:23]` vira um chip clicável que vai ao início do trecho; o texto do modelo não muda.
- A referência guarda `startMs` e `endMs`; a voz lê "43:14 a 43:23".
- **Verificado no app real** (desktop no navegador embutido): 5 chips de intervalo na sessão. O
  clique em "39:47–40:17" levou o player a 39:47.

### 10. Validação real com o Luna

4 turnos + 1 resumo na sessão do Karpathy:

1. **Consulta distante das palavras** ("Como deixar a medição do erro de treino menos
   barulhenta?", em 43:40):
   - O trecho certo (39:58, 0,335) veio em 1º; o dropout ficou fora por orçamento.
   - A memória de resumo (0,371) ficou abaixo do novo piso.
   - **A reflexão apoiou a hipótese aberta da Rodada 2** com duas citações reais, verificadas,
     fora da janela: "it averages up the loss over multiple batches" (40:10) e "so this will be
     a lot less noisy" (40:22).
2. **"O que isso tem a ver com reduzir o ruído da loss?":**
   - Buscada como pergunta.
   - O trecho de 39:58 não passou do piso, como o benchmark previa.
   - A memória e a hipótese apoiada chegaram, e a resposta separou os dois assuntos.
3. **Ruído (CNN para fotos de gatos, fora do vídeo):**
   - 3 trechos vizinhos ao domínio (0,31–0,33) foram enviados; a seleção não distingue esse caso.
   - A resposta usou conhecimento geral, sem atribuir nada ao vídeo.
4. **Memória do assistant:**
   - As duas memórias muito próximas (0,709 e 0,667) foram como contexto e ficaram fora da
     reflexão.
   - A resposta foi "Não. O registro anterior…"; a hipótese seguiu `open`, sem evento.
5. **Resumo (16,1 s):**
   - 6 fatos do vídeo, todos com citação verificada.
   - Hipóteses iguais ao banco: 1 aberta, 2 apoiadas, 1 contestada. A aberta não aparece como
     fato.
   - Uma pergunta aberta ficou quase duplicada.

| | Chamadas | Entrada (cache) | Saída (reasoning) | Custo |
|---|---|---|---|---|
| Luna (4 turnos, 4 reflexões, 1 resumo) | 9 | 30.930 (6.383) | 3.441 (1.923) | US$ 0,00424 |
| Embeddings da validação | 10 | 996 | — | US$ 0,00002 |
| Embeddings do benchmark | 50 | 2.195 | — | US$ 0,00004 |
| **Total da Etapa 3.1** | | | | **≈ US$ 0,0043** |

**Testes:** 357 no total (schemas 5, domínio 85, desktop 75, API 192), todos passando, com
typecheck, lint e build.

## Etapa 3.2 — Cross-Video Memory (2026-09-29)

Memória entre vídeos e sessões, em camadas, com proveniência e integridade. ADR-017 e ADR-019
continuam valendo; nada foi ajustado para o Luna. Desenho no ADR-020.

### 1. Auditoria dos escopos (antes de mudar código)

| Entidade | Onde vive | Escopo | Antes da 3.2, em outro vídeo |
|---|---|---|---|
| Trechos da transcrição | `transcript_chunks.video_id` | vídeo | nunca: a busca era só no vídeo atual |
| Memórias | `memories.scope/scope_id`, `source_session_id`, `source_video_id`, `source_timestamp_ms`, `origin` | `video` (insight, resumo, fraqueza, reflexão) e `global` (reflexão); `session` nunca é gravado | sim, sem barreira própria: `crossVideoRecall` lia as de outros vídeos **e todas as globais** (≥ 0,50, top 2, misturadas com threads); as globais também entravam pela camada de memória (duplicadas) |
| Hipóteses | `hypotheses` (usuário, sessão, vídeo, thread, timestamp) | usuário (qualquer vídeo pode apoiar ou contestar) | sim: qualquer vídeo, ≥ 0,35, top 3, sem rótulo de escopo |
| Perguntas abertas | `open_questions` | usuário | sim: qualquer vídeo, ≥ 0,35, top 2; e o surfacing por posição |
| Threads | `threads` (sessão, vídeo) | sessão | a ativa, só na sessão; as outras pelo `crossVideoRecall`, inclusive outras sessões do mesmo vídeo, rotuladas "estudo anterior" |
| Insights | marcador `insight` + memória `insight` | vídeo | pela memória |
| Resumo | `session_summaries` + memória `session_summary` | vídeo | pela memória |
| Evidência (ADR-017) | `hypothesis_events.evidence` | — | só o vídeo da sessão verificava; a evidência não guardava o vídeo |

Nada virou memória global: cada item continua no escopo em que foi gravado. O que mudou é como
cada camada é lida.

### 2. Política de elegibilidade

- **Pode reaparecer em outro vídeo:**
  - memórias, que já passam pela política seletiva do §40 (insight salvo pelo usuário,
    conceito, conexão, pedido explícito, resumo, fraqueza, debate);
  - hipóteses `open`, `supported`, `challenged` e `revised` (as `retired` nunca);
  - perguntas `open`;
  - conversas (threads) de outras sessões;
  - trechos **já assistidos** de vídeos estudados: até a posição mais avançada de qualquer
    sessão, ou a de qualquer pergunta feita.
- **Não reaparece:**
  - respostas soltas do companion (mensagens não são buscadas);
  - mensagens operacionais e de erro;
  - trechos de um vídeo que o usuário nunca abriu, ou partes além de onde ele chegou;
  - preferências do usuário (`explanation_preference`): valem em qualquer vídeo, mas não são
    conexão com outro estudo;
  - duplicatas (ver §10).
- **Origem sempre obrigatória:** cada candidato carrega `scope`, `sourceType`, `videoId`,
  `sessionId`, timestamp ou intervalo, `origin`, `similarity`, status (hipótese) e
  `createdAt`/`updatedAt`.

### 3. Retrieval em camadas

1. Janela temporal (sem mudança).
2. Vídeo atual: trechos (política 3.1).
3. Esta sessão e 4. sessões anteriores deste vídeo: memórias (política 3.1), hipóteses e
   perguntas do vídeo ou tocadas na sessão (0,35, como antes), conversas de sessões anteriores
   (≥ 0,50, 1).
5. Outros vídeos: trechos já assistidos, memórias, hipóteses, perguntas e conversas, com
   política própria.

- As camadas 2–4 e 5 rodam em **buscas separadas, em paralelo**, e nunca disputam um top-k
  comum. O orçamento de outros vídeos é à parte: nunca tira nada do vídeo atual.
- Uma memória global cujo conteúdo veio de outro vídeo conta como estudo daquele vídeo.
  Antes, ela entrava duas vezes.

### 4 e 5. Benchmark entre vídeos

- **Onde:** `services/api/bench/cross-video.json` e `pnpm --filter @lens/api bench:cross-video`.
- **Conteúdo:** dois vídeos reais e relacionados do mesmo autor.
  - "Let's build GPT" (GPT): estudado de verdade até 43:54, com memórias, hipóteses, perguntas e
    threads reais.
  - "building makemore", parte 1 (MM): adicionado para esta etapa (194 trechos). O estudo dele é
    um **fixture controlado**, escrito à mão: sessão até o fim, 4 memórias, 1 hipótese, 1
    pergunta, 1 thread. Ele é inserido numa transação desfeita no fim, então o banco de dev não
    muda.
- **Consultas:** 48, nas duas direções (estudando MM com GPT como estudo anterior, e o contrário),
  quase todas em português contra transcrições em inglês.
  - A (8): só o vídeo atual responde.
  - B (9): só o vídeo anterior responde.
  - C (6): os dois têm conceitos próximos, só um responde.
  - D (8): conexão legítima, os dois respondem.
  - E (8): parecidos mas não equivalentes (ex.: normalizar linhas de contagens × layer norm;
    média da NLL × média da loss em batches).
  - F (8): não relacionadas, 2 vizinhas do domínio.
- **Gabarito:** feito à mão a partir das duas transcrições, nunca pelo Luna. Um rótulo foi
  corrigido na revisão: o trecho 182 do MM responde a 2B2. Queries e fixture ficam em cache
  (`.cache/`); reexecuções não chamam a API.

**Antes × depois** (48 consultas; 18 precisam de algo de outro vídeo, 29 não):

| Regra | Recall entre vídeos | Falsos positivos de outro vídeo | Consultas que não precisavam e receberam | Itens de outro vídeo enviados | Tokens | Recall do vídeo atual @1 / @3 |
|---|---|---|---|---|---|---|
| 3.1 (memórias e threads ≥ 0,50 top 2; hipóteses e perguntas de qualquer vídeo ≥ 0,35) | 10/18 (56%) | 32 | 12/29 | 51 | 1.692 | 83% / 90% |
| **3.2 adotada** | **14/18 (78%)** | **1** | **1/29** | **23** | 2.111 | **83% / 90%** |

<details><summary>Candidatos por consulta, regras avaliadas e política adotada por consulta</summary>

**Trechos de outro vídeo** (itens desligados; 1 trecho no máximo):

| Regra | Recall | Falsos positivos | Não precisavam e receberam | Enviados |
|---|---|---|---|---|
| ≥ 0,30 | 14/18 | 21 | 18/29 | 35 |
| ≥ 0,30, ≥ melhor do vídeo atual | 12/18 | 1 | 1/29 | 13 |
| ≥ 0,35 | 13/18 | 16 | 14/29 | 29 |
| ≥ 0,35, ≥ melhor do vídeo atual | 12/18 | 0 | 0/29 | 12 |
| ≥ 0,40 | 13/18 | 5 | 4/29 | 18 |
| **≥ 0,40, ≥ melhor do vídeo atual** | **12/18** | **0** | **0/29** | **12** |
| ≥ 0,40, ≥ melhor do vídeo atual + 0,03 | 11/18 | 0 | 0/29 | 11 |
| ≥ 0,45 | 12/18 | 0 | 0/29 | 12 |

**Itens de outro vídeo** (trechos desligados):

| Regra | Recall | Falsos positivos | Não precisavam e receberam | Enviados |
|---|---|---|---|---|
| ≥ 0,40 | 11/18 | 30 | 10/29 | 45 |
| ≥ 0,45 | 11/18 | 13 | 4/29 | 28 |
| ≥ 0,45, ≥ melhor item do vídeo atual, a até 0,08 do melhor | 11/18 | 8 | 3/29 | 21 |
| ≥ 0,50 | 9/18 | 1 | 1/29 | 14 |
| **≥ 0,50, a até 0,08 do melhor** | **9/18** | **1** | **1/29** | **12** |
| ≥ 0,50, ≥ melhor item do vídeo atual | 9/18 | 1 | 1/29 | 14 |
| ≥ 0,55 | 7/18 | 0 | 0/29 | 10 |

**Orçamento** (política adotada):

| Orçamento | Recall | Falsos positivos | Enviados | Tokens |
|---|---|---|---|---|
| 1 item / 225 tokens | 14/18 | 1 | 15 | 1.276 |
| **2 itens / 450 tokens, 1 trecho** | **14/18** | **1** | **23** | **2.111** |
| 2 itens / 450 tokens, 2 trechos | 14/18 | 1 | 24 | 2.276 |
| 3 itens / 675 tokens, 2 trechos | 14/18 | 3 | 29 | 3.040 |

**Conversas de sessões anteriores do mesmo vídeo** (camada 4, direção 2, threads reais do GPT):
com ≥ 0,40, 2 de 3 relevantes e 6 indevidas; com ≥ 0,45 e com ≥ 0,50 (valor já em uso, adotado),
2 de 3 e 1 indevida; com ≥ 0,55, 1 de 3 e 0 indevidas.

**Melhor candidato de outro vídeo por consulta, sem política** (`*` = trecho esperado do vídeo atual):

| id | cat | melhor trecho atual | melhor trecho de outro vídeo (seq, sim, esperado?) | melhor item de outro vídeo (sim, esperado?) |
|---|---|---|---|---|
| 1A1 | A | 11:53 0.416 | #14 0.365 — | conversation 0.286 — |
| 1A2 | A | 38:45 0.458* | #62 0.246 — | user_request 0.374 — |
| 1A3 | A | 1:02:00 0.442* | #62 0.302 — | conversation 0.462 — |
| 1A4 | A | 1:10:41 0.619* | #31 0.372 — | open_question 0.225 — |
| 1B1 | B | — | #67 0.525 sim | hypothesis 0.692 sim |
| 1B2 | B | 1:44:39 0.403 | #62 0.494 sim | hypothesis 0.778 sim |
| 1B3 | B | 1:05:30 0.418 | #21 0.496 sim | hypothesis 0.477 — |
| 1B4 | B | 1:49:42 0.529 | #55 0.531 sim | conversation 0.302 — |
| 1B5 | B | 1:09:54 0.286 | #27 0.274 — | conversation 0.797 sim |
| 1C1 | C | 27:53 0.579* | #46 0.372 — | conversation 0.395 — |
| 1C2 | C | 1:31:13 0.439 | #44 0.495 sim | hypothesis 0.476 — |
| 1C3 | C | 1:46:32 0.588 | #48 0.449 — | conversation 0.386 — |
| 1D1 | D | 1:48:58 0.484* | #48 0.353 não | conversation 0.402 — |
| 1D2 | D | 6:13 0.403* | #53 0.339 sim | weakness 0.420 — |
| 1D3 | D | 57:12 0.614* | #39 0.579 sim | conversation 0.360 — |
| 1D4 | D | 6:13 0.490* | #7 0.417 não | durable_insight 0.548 sim |
| 1E1 | E | 36:20 0.464* | #31 0.254 — | conversation 0.379 — |
| 1E2 | E | 59:41 0.511 | #39 0.367 — | conversation 0.439 — |
| 1E3 | E | 22:03 0.453* | #51 0.361 — | hypothesis 0.424 — |
| 1E4 | E | 1:08:01 0.555* | #20 0.360 — | session_summary 0.308 — |
| 1F1–1F3 | F | — | — | — (1F2: hypothesis 0.201) |
| 1F4 | F | 1:34:31 0.328 | #62 0.252 — | open_question 0.450 — |
| 2A1 | A | 1:03:59 0.535* | #34 0.293 — | concept_connection 0.291 — |
| 2A2 | A | 1:38:18 0.426* | #164 0.288 — | open_question 0.327 — |
| 2A3 | A | 8:08 0.659* | #5 0.397 — | — |
| 2A4 | A | 1:17:18 0.410* | #68 0.348 — | conversation 0.391 — |
| 2B1 | B | 1:01:21 0.284 | #76 0.521 sim | conversation 0.666 sim |
| 2B2 | B | 49:36 0.379 | #182 0.452 sim | hypothesis 0.492 sim |
| 2B3 | B | 52:02 0.309 | #187 0.573 sim | hypothesis 0.656 sim |
| 2B4 | B | 1:29:31 0.393 | #164 0.579 sim | insight 0.342 — |
| 2C1 | C | 26:16 0.528* | #176 0.436 — | weakness 0.435 — |
| 2C2 | C | 40:32 0.472* | #192 0.385 — | open_question 0.427 — |
| 2C3 | C | 35:11 0.401* | #153 0.321 — | hypothesis 0.364 — |
| 2D1 | D | 23:00 0.417* | #66 0.329 não | concept_connection 0.479 sim |
| 2D2 | D | 25:05 0.579* | #94 0.614 sim | insight 0.540 sim |
| 2D3 | D | 1:40:54 0.347 | #56 0.430 sim | open_question 0.728 sim |
| 2D4 | D | 30:42 0.467* | #137 0.548 sim | weakness 0.606 sim |
| 2E1 | E | 1:33:50 0.579* | #78 0.418 — | user_request 0.493 — |
| 2E2 | E | 39:58 0.410* | #173 0.355 — | insight 0.447 — |
| 2E3 | E | 1:02:35 0.553 | #49 0.364 — | conversation 0.409 — |
| 2E4 | E | 56:23 0.548* | #145 0.436 — | hypothesis 0.546 — |
| 2F1–2F3 | F | — (2F2: 1:18:35 0.257) | — | — |
| 2F4 | F | 1:53:32 0.293 | #156 0.328 — | weakness 0.394 — |

Distribuições: o melhor trecho esperado de outro vídeo fica em 0,339–0,614; o melhor trecho de
outro vídeo em consultas que não precisam de nada chega a 0,449. O melhor item esperado fica em
0,479–0,797; o melhor item indevido chega a 0,546. Nenhum piso absoluto separa os grupos (mesmo
achado da 3.1); a comparação com o vídeo atual separa os trechos.

</details>

**Por categoria (política adotada):**

| Categoria | Consultas | Precisavam de outro vídeo e receberam | Falsos positivos | Não precisavam e receberam |
|---|---|---|---|---|
| A. só o atual responde | 8 | — | 0 | 0/8 |
| B. só o anterior responde | 9 | 9/9 | 0 | — |
| C. conceitos próximos, um responde | 6 | 1/1 | 0 | 0/5 |
| D. conexão legítima | 8 | 4/8 | 0 | — |
| E. parecidos, não equivalentes | 8 | — | 1 | 1/8 |
| F. não relacionadas | 8 | — | 0 | 0/8 |

- **O falso positivo** (2E4) é uma hipótese aberta do MM ("suavizar é regularizar W para perto
  de zero", 0,546) numa pergunta sobre softmax na atenção. Ela chega como hipótese de outro
  vídeo, com status `open`.
- **As 4 conexões D perdidas** vêm em dois grupos:
  - duas o vídeo atual já responde tão bem ou melhor (1D3: 0,579 contra 0,614 do atual), e a
    preferência pelo vídeo atual existe justamente para isso;
  - duas ficam abaixo dos pisos (1D1, 2D1: "embedding é uma tabela", 0,479 e 0,353).
- **É o trade-off medido:** para pegá-las seria preciso baixar o piso dos itens para 0,45 (13
  falsos positivos) ou tirar a comparação dos trechos com piso 0,35 (16); tabelas acima.

### Política adotada (`RETRIEVAL_POLICY.crossVideo`)

- **Trechos de outro vídeo:**
  - ≥ 0,40 **e** pelo menos o melhor trecho do vídeo atual (`current_video_preferred`);
  - no máximo 1.
  - Com a comparação, 0,35 e 0,40 empatam. Adotei 0,40 pela margem sobre os não relacionados
    vizinhos do domínio (2F4: 0,328; D8 da 3.1: 0,332).
  - Um piso de 0,45 sozinho também empata, mas por acaso: o trecho indevido de 1C3 fica em
    0,449, a 0,001 do piso. A comparação o descarta com folga, porque o vídeo atual pontua 0,588.
- **Itens de outro vídeo** (memórias, hipóteses, perguntas, conversas):
  - ≥ 0,50 e a até 0,08 do melhor item de outro vídeo. É a barreira maior: o vídeo atual usa
    0,40.
  - A comparação com o melhor item do vídeo atual não mudou nada em 0,50 no benchmark, e os
    testes de integridade mostraram o dano. Quando o usuário discute a própria hipótese, ela
    bloqueia qualquer memória de outro vídeo sobre o mesmo assunto, justamente o caso de
    continuidade. Por isso ela fica **desligada para itens**.
- **Orçamento:** 2 itens e 450 tokens para tudo o que vem de outros vídeos (`cross_video_budget`).
  1 item empata em recall; os 8 itens a mais do orçamento 2 são todos relevantes.
- **"Lembra…" explícito:** ≥ 0,30, até 4 itens e 900 tokens, sem preferência pelo vídeo atual.

### 6. Proveniência para o companion

Os itens de outro vídeo chegam em `<prior_study>`, cada um com a sua proveniência:

```
<prior_study note="the user's earlier study, chosen because it may relate to this question; similarity is not evidence. Times belong to the video named, not to this one: never cite them as [m:ss].">
- [S1] (part you watched, video "Loss lecture" 0:40–1:20, 2026-09-29, similarity 0.62) Averaging the loss…
- [S2] (insight, video "Barbarossa" at 1:00, from the companion's explanation, 2026-09-29, similarity 0.55) …
```

- **Hipóteses e perguntas de outro vídeo** vão para `<hypotheses>`/`<open_questions>` como
  "(open from another video, "X" at 3:20 in that video)". Assim a reflexão pode agir sobre elas
  pelo ADR-017.
- **Duplicatas de vídeos diferentes** aparecem como um item com "also in "Y" at …".
- **Instruções:** as fixas do companion não mudaram; a nota vai no contexto do turno. Nada
  incentiva conexões: `<prior_study>` só existe quando a seleção escolheu algo.

### 7. UX da conexão

- **O que a resposta guarda:** `metadata.connections` registra o que veio de outros vídeos (tipo,
  vídeo, YouTube id, título, início/fim, rótulo) e `used`: se a resposta de fato usou.
  - A resposta usou quando: ofereceu reabrir o vídeo, citou um tempo dele, nomeou o vídeo, ou,
    com uma só conexão, falou em "outro vídeo / estudo anterior".
- **O que o usuário vê:** só as usadas. Uma linha discreta sob a resposta, "De outro estudo ·
  título · 23:40", que abre aquele vídeo naquele ponto. Uma por vídeo, e não repete o card do
  `offer_reopen`. Não houve redesign.
- **Links:** um `[m:ss]` de outro vídeo viraria link para o vídeo atual. A apresentação
  reescreve esses tempos como texto ("1:48:30 em “título”") quando o vídeo atual não mostrou
  aquele momento.
- **Grounding:** frases sobre o outro vídeo são checadas contra a transcrição **daquele** vídeo.
- **Bug anterior encontrado na validação:** ao abrir outro vídeo a partir da tela de estudo, o
  player montava com a posição do vídeo anterior. Isso afetava também o card do `offer_reopen`.
  Corrigido: a posição inicial fica presa ao vídeo a que pertence. Verificado no app: o clique
  abriu o GPT em 23:40.

### 8. Integridade entre vídeos (ADR-017), com dublês

| Caso | Resultado |
|---|---|
| A. O companion disse X no vídeo A; B trata assunto parecido | X chega ao companion como contexto ("from the companion's explanation"); a reflexão não o vê entre as memórias; citá-lo como memória ou fala do companion não muda nada; hipótese `open`, confiança nula |
| B. Vídeo A tem a evidência real; B levanta a hipótese | o trecho de A chega à reflexão como "X1 "Loss lecture" […]"; a citação é verificada contra a transcrição de A; `supported` com `videoId` de A; citação que o trecho não contém é recusada |
| C. A apoia, C discorda com palavras parecidas | dois eventos separados: `supported` (vídeo A) e `challenged` (vídeo C); duas fontes, nunca fundidas |
| D. Hipótese `open` de A aparece em B | chega como "(open from another video …)"; a concordância do companion não muda nada; segue `open`, só o evento `created` |
| E. A mesma memória em várias sessões | em duas sessões seguidas: sem evento, confiança nula, importância da memória inalterada |
| F. Memória de outro vídeo próxima mas irrelevante | descartada pela seleção (`low_score`, escopo `cross_video`), sem `<prior_study>` e sem conexão |

Também com dublês:
- **Evidência só com o que foi mostrado:** uma citação de outro vídeo só é aceita se o trecho foi
  mostrado à reflexão e o tempo citado está dentro dele.
- **Memória:** só vira "do vídeo" com citação do próprio vídeo.
- **Mesmas palavras, vídeos diferentes:** evidências de vídeos diferentes com as mesmas palavras
  contam como duas fontes; evidências antigas sem vídeo herdam o vídeo do evento.

### 9. Continuidade

Uma pergunta aberta no vídeo A é recuperada no vídeo B como "(from another video, "A")". Quando
B a responde, a reflexão a resolve. Mudança de hipótese continua exigindo evidência verificada
(caso B acima). Resolver uma pergunta aberta nunca exigiu evidência; não mudou nesta etapa.

### 10. Deduplicação

- **Mesma memória por duas buscas** (global de outro vídeo): uma só.
- **Mesmo trecho ou sobreposto:** `redundant`.
- **Mesma hipótese:** as buscas "aqui" e "outros vídeos" são disjuntas.
- **Versões equivalentes:** sobreposição de palavras ≥ 0,6, entre itens de outros vídeos ou com
  uma memória do vídeo atual.
  - Duas fontes de vídeos diferentes viram um item com `alsoFrom` (a segunda fonte fica
    registrada no trace: "kept as a second source").
- **Na escrita:** memórias continuam deduplicadas por escopo, sem fundir vídeos diferentes.
- **Evidência:** `sameEvidence` nunca junta vídeos diferentes.

### 11. Orçamento e trace

Cada turno grava em `messages.metadata.retrieval`:
- `retrieved`, `selected` e `discarded`, com `scope` (`session`, `video`, `cross_video`,
  `global`), `videoId`, `origin`, `tokenEstimate` e `reason` (`low_score`, `redundant`,
  `context_budget`, `current_video_preferred`, `cross_video_budget`, `provenance_not_useful`);
- `evidence.otherVideos`: os trechos de outros vídeos mostrados à reflexão.

O teto de 450 tokens de outros vídeos é pequeno perto da janela atual (até 9.000 caracteres,
cerca de 2.250 tokens) e dos trechos do vídeo.

### 12. Latência (turnos reais)

| Turno | Embedding | Vídeo atual | Outros vídeos | Seleção | Pedido ao Luna | 1ª palavra | Total |
|---|---|---|---|---|---|---|---|
| A1 (GPT) | 1.333 ms | 29 ms | 69 ms | 4 ms | 1.480 ms | 3.472 ms | 4.598 ms |
| A2 (GPT) | 678 ms | 29 ms | 28 ms | 3 ms | 769 ms | — (só marcador) | 2.596 ms |
| B1 (MM) | 650 ms | 20 ms | 16 ms | 1 ms | 691 ms | 1.434 ms | 2.032 ms |
| B2 (MM) | 1.061 ms | 19 ms | 15 ms | 2 ms | 1.097 ms | 2.594 ms | 3.745 ms |
| B3 (MM) | 616 ms | 13 ms | 14 ms | 0 ms | 651 ms | 1.566 ms | 2.470 ms |
| B4 (MM) | 846 ms | 77 ms | 131 ms | 13 ms | 1.042 ms | 1.906 ms | 2.509 ms |
| B5 (MM) | 812 ms | 17 ms | 35 ms | 9 ms | 893 ms | 1.656 ms | 2.540 ms |

- **Paralelismo:** as duas camadas rodam em paralelo, então só a mais lenta conta (13–131 ms). O
  embedding da pergunta (0,6–1,3 s) segue dominando.
- **Telemetria:** `retrieval.current_video` e `retrieval.cross_video` (com o número de itens
  selecionados).
- **Infraestrutura:** nenhuma nova. A mesma consulta pgvector/HNSW, com varredura iterativa já
  configurada no pool.

### 13. Validação real com o Luna

**Vídeo A (GPT):**
1. "Então o nn.Embedding aqui é só uma tabela…?" (23:40), **salvo como insight**.
2. "Anota essa dúvida pra depois: por que a loss é a negative log likelihood e não o erro
   quadrático?" (25:20). A reflexão abriu a pergunta.

**Vídeo B (MM)**, sem mencionar o GPT:

| Turno | O que se esperava | O que aconteceu |
|---|---|---|
| B1 "one-hot × W é uma tabela de consulta?" (1:48:45) | o insight do GPT reaparecer | ⚠️ ele foi o melhor candidato de outro vídeo (0,436), mas ficou abaixo do piso 0,50: **não reapareceu**. É a mesma perda do benchmark (D1/2D1); o limiar não foi mexido por causa dela |
| B2 "por que NLL em vez do erro quadrático?" (1:36:10) | continuidade da pergunta do GPT | ✅ a pergunta do GPT veio como "de outro vídeo" (0,822) e a reflexão a **resolveu**; os trechos do GPT saíram por `current_video_preferred` (o MM responde melhor). ⚠️ A resposta não disse ao usuário que aquilo resolvia a dúvida, então a conexão ficou `used: false` e não apareceu |
| B3 "por que a média em vez da soma?" (57:50) | memória parecida mas irrelevante não reaparecer | ✅ a hipótese do GPT sobre média da loss em batches (0,437) ficou fora; nada foi fundido |
| B4 "acho que o modelo só usa o que veio antes porque o próximo é o que ele prevê" (6:20) | ADR-017 valer entre vídeos | ✅ a hipótese `supported` do GPT veio como item de outro vídeo (0,552). A reflexão registrou um novo `supported` com duas citações reais do MM (6:13, 6:16), verificadas contra o MM e gravadas com `videoId` do MM, separadas da evidência do GPT. Status e confiança não mudaram. ⚠️ Uma das citações ("we're forgetting the fact that we may have a lot more information") não sustenta a hipótese: o limite conhecido, agora atravessando vídeos |
| B5 "lembra do que eu estudei antes sobre o embedding ser uma tabela?" (1:48:50) | memória certa, proveniência, navegação | ✅ com "lembra…", o insight (0,555), o trecho do GPT 23:00–23:41 e mais 2 itens chegaram com proveniência. A resposta disse "Na sessão anterior sobre embeddings, você viu o mesmo mecanismo". Conexão `used: true`; **no app, a linha "De outro estudo · Let's build GPT… · 23:40" abriu o GPT em 23:40**. Console sem erros |

**Achado anterior a esta etapa:** em vídeos com mais de 1 h, o Luna citou `[1:48]` e `[1:35]`
querendo dizer 1:48:xx e 1:35:xx. O chip leva a 1:48 e 1:35. Não corrigido aqui; fica para
decisão.

### Chamadas, tokens e custo

| | Chamadas | Entrada (cache) | Saída (reasoning) | Custo |
|---|---|---|---|---|
| Luna: 7 turnos + 7 reflexões | 14 | 43.480 (11.408) | 2.717 (1.223) | US$ 0,00468 |
| Embeddings da validação | 14 | 765 | — | US$ 0,00002 |
| Embeddings do segundo vídeo (ingestão) | 2 | 25.675 | — | US$ 0,00051 |
| Embeddings do benchmark (1ª execução; as seguintes usam cache) | 48 | 896 | — | US$ 0,00002 |
| **Total da Etapa 3.2** | | | | **≈ US$ 0,0052** |

**Testes:** 383 no total (schemas 5, domínio 85, desktop 77, API 216), todos passando, com
typecheck, lint e build.

## Etapa 3.3 — Evidence Relation & Cross-Study Continuity (2026-09-29)

O limite que a 3.2 deixou registrado: o servidor verificava a **proveniência** de uma evidência
(a citação existe naquele vídeo, naquele momento), não a **relação** lógica dela com a hipótese.
No caso real B4, uma frase verdadeira do makemore entrou num `supported` de uma hipótese do GPT
sem sustentá-la. Decisões no ADR-021. ADR-017 e os limiares da 3.2 não mudaram.

### 1. Proveniência × relação

- **Fluxo:** candidato → proveniência (ADR-017, sem mudança) → relação → transição.
- `EvidenceRelation = supports | challenges | related | insufficient` (`@lens/schemas`).
- **Só chega à checagem de relação** a evidência que o ADR-017 já aceitou e que ainda não foi
  usada para aquela hipótese. Citação inventada, fala do companion e memória do companion morrem
  antes, sem chamada ao modelo (casos E e G).
- **Similaridade nunca decide:** a checagem não vê score de retrieval nem como a evidência foi
  encontrada.

### 2. Contrato

- **Entrada** (`relationPrompt`): a hipótese e o status dela; o texto da evidência; a fonte; o
  vídeo; o tempo ou intervalo; a indicação de que a fonte foi verificada.
- **O texto é o do vídeo, não o que o modelo citou.**
  - `quotedLines` pega as linhas da transcrição de onde a citação saiu: o menor trecho contínuo
    que a contém pela mesma medida do ADR-017, o mais perto do tempo citado.
  - Numa referência com intervalo, entram exatamente as linhas citadas.
  - Memória do vídeo entra pelo conteúdo da memória; fala do usuário, pelo texto que ele escreveu.
- **Saída:** `{subject, coverage, relation, rationale, confidence}` num JSON Schema estrito
  (`evidence_relation`).
  - `subject`: `same | different | unclear`; `coverage`: `all | part | none`.
  - Qualquer outra coisa é tratada como falha.
- **Nada de evidência nova:** a checagem só julga o texto que recebeu. O veredito entra no evento
  junto com a evidência que já existia, nunca no lugar dela.

### 3. O modelo propõe; o domínio decide

- **Regra do domínio** (`effectiveRelation`, `justifies`):
  - `supports` só vale com `subject = same` e `coverage = all`;
  - `challenges` só vale com `subject = same`; contradizer uma parte basta;
  - o resto vira `related`;
  - apoio só com `supports`, contestação só com `challenges`; `related` e `insufficient` não mudam
    nada. Um texto que contradiz nunca vira apoio.
- **Piso de confiança:** `RELATION_POLICY.minConfidence = 0`. No benchmark ele não separou nada: os
  erros da v1 vinham com confiança alta. O piso fica como parâmetro, testado.
- **Onde fica registrado:**
  - o evento guarda só as evidências que justificam a mudança, cada uma com `relation` e
    `relationRationale`;
  - toda checagem, justificando ou não, vai para `hypothesis_evidence_checks` (migration 0010);
  - o turno guarda `metadata.reflection.evidenceChecks`;
  - a recusa vai para o log: "hypothesis change refused: the verified evidence does not say what
    the change claims".
- **Falha fechada:** erro ou saída inválida não mudam nada e não ficam em cache. A próxima
  reflexão tenta de novo.
- **Trechos citados juntos são julgados juntos.** Linhas vizinhas do mesmo vídeo, a até 60 s uma
  da outra, viram um trecho só (`passages`).
  - Achado da validação real: a reflexão citou uma frase do makemore em três pedaços, e cada
    pedaço sozinho foi julgado `insufficient` ou `related`.

### 4. Casos A–G (integração, com dublês)

| Caso | Resultado |
|---|---|
| A. Evidência verificada que apoia | `supported`. O evento traz `relation: supports` e a justificativa. A checagem recebeu **uma** mensagem, só com a hipótese e a linha do vídeo: nem a resposta, nem a pergunta do usuário |
| B. Linha real, só relacionada | nada muda (`open`, confiança nula, só o evento `created`); a checagem `related` fica registrada |
| C. Linha que contradiz | o apoio proposto é recusado e a contestação passa. Uma checagem só para as duas propostas |
| D. Linha insuficiente | nada muda; `insufficient` registrado |
| E. Citação inventada | morre no ADR-017; nenhuma checagem |
| F. Duas fontes de vídeos diferentes | só a que apoia (outro vídeo) muda a hipótese. O evento guarda só ela, com o `videoId` dela; a do vídeo atual fica registrada como `related` |
| G. Memória do companion dizendo exatamente a hipótese | não é evidência; nenhuma checagem |

Também com dublês:
- **Repetição:** a mesma evidência é julgada uma vez; o veredito não vira se a checagem nova
  disser outra coisa.
- **Falha fechada:** saída inválida não muda nada e não entra em cache; o turno seguinte julga.
- **Piso de confiança:** abaixo dele, nada passa.
- **Continuidade:** uma pergunta de outro estudo resolvida aqui aparece em `connections.updated`
  (seção 8).

### 5. Benchmark manual

**Conjuntos:**
- **Dev:** 41 itens; **held-out:** 25 itens.
  - O held-out foi escrito antes de rodar a v2 e nunca serviu para mudar a checagem.
- **Hipóteses:** em português, como o usuário escreve.
- **Evidências:** copiadas palavra por palavra das transcrições reais do GPT e do makemore (MM).
  Todas passam no ADR-017: a pergunta é só o que elas dizem.
- **Gabarito:** feito à mão, nunca pelo Luna.
- **Tags:**
  - `cross`: hipótese formada num vídeo, evidência de outro (dev 9, held-out 6);
  - `near`: conceitos parecidos, logicamente diferentes (dev 7, held-out 4);
  - `reason`: a hipótese afirma um porquê, que a evidência também tem de dar (dev 9, held-out 4).

| Conjunto | supports | challenges | related | insufficient |
|---|---|---|---|---|
| Dev | 12 | 9 | 12 | 8 |
| Held-out | 9 | 7 | 6 | 3 |

- Rodado com `pnpm --filter @lens/api bench:relation [-- holdout]`.
- Os vereditos ficam em cache (`.cache/relation-verdicts.json`), então as reexecuções não chamam
  a API.

**Duas versões:**
- **v1:** uma pergunta só (relação, justificativa, confiança). No dev, com reasoning `low`:
  - supports: precisão 92%, recall 92%; challenges: 89% e 89%;
  - **1 falso support** (R03), **1 falso challenge** (R04); recall de `insufficient` 38%.
  - Com reasoning `medium`: continuou com 1 falso support (R09) e 1 falso challenge (R04). Mais
    raciocínio não ajudou.
  - O piso de confiança não pegou nenhum dos dois: vinham com confiança alta.
- **v2 (adotada):** a pergunta decomposta em assunto, cobertura e relação, mais a regra do domínio.

**v2, dev** (decidido = regra do domínio aplicada ao veredito):

| esperado \ decidido | supports | challenges | related | insufficient | total |
|---|---|---|---|---|---|
| supports | **10** | 0 | 2 | 0 | 12 |
| challenges | 0 | **6** | 3 | 0 | 9 |
| related | **0** | **0** | 11 | 1 | 12 |
| insufficient | 0 | 0 | 4 | 4 | 8 |

**v2, held-out:**

| esperado \ decidido | supports | challenges | related | insufficient | total |
|---|---|---|---|---|---|
| supports | **6** | 0 | 3 | 0 | 9 |
| challenges | 0 | **7** | 0 | 0 | 7 |
| related | **0** | **0** | 6 | 0 | 6 |
| insufficient | 0 | 0 | 3 | 0 | 3 |

| Classe | Dev: precisão / recall | Held-out: precisão / recall |
|---|---|---|
| supports | **100%** / 83% | **100%** / 67% |
| challenges | **100%** / 67% | **100%** / 100% |
| related | 55% / 92% | 50% / 100% |
| insufficient | 80% / 50% | — / 0% |

- **Falsos supports: 0 e 0. Falsos challenges: 0 e 0. `related` → `supports`** (o pior erro):
  0 e 0. Nenhuma mudança permitida onde o gabarito diz que nada deveria mudar.
- **Todos os erros são conservadores:** um apoio ou contestação real vira `related`, e a hipótese
  fica como estava.
  - Exemplos: S09, a suavização por contagens × a suavização de rótulos; C04, Adam × AdamW; HS07,
    "our model" sem dizer que é o bigrama.
  - `insufficient` e `related` se confundem entre si, e nenhum dos dois muda nada.
- **Recall de supports 83% / 67%:** é o custo aceito. A etapa pede precisão antes de recall e
  proíbe comprar recall com precisão.
- **Entre vídeos:** dev 5/9 certos (S11, C09 e I08 viraram `related`; R02 virou `insufficient`),
  held-out 6/6. **Conceitos vizinhos:** 7/7 e 4/4.
- **A regra do domínio não precisou corrigir o modelo** em nenhum item da v2: a relação do
  modelo sozinho dá a mesma matriz. Ela é a trava, não o que produz o resultado.
- **Por checagem:**
  - dev: 684 tokens de entrada e 223 de saída (156 de reasoning), mediana 3,6 s, máximo 7,1 s;
  - held-out: 681 e 173 (104), mediana 2,5 s.

### 6. Luna como verificador

- **Saída estruturada:** schema estrito `evidence_relation`, validado de novo com Zod no servidor.
- **Configuração conservadora:**
  - reasoning `low`, até 800 tokens de saída (`RELATION_REQUEST`);
  - modelos de reasoning não aceitam temperatura, então a cautela está nas instruções: "Shared
    vocabulary is not support"; na dúvida entre `supports` e `related`, `related`.
  - Modelo: `LENS_RELATION_MODEL`, senão o da reflexão, senão o do companion. Aqui, `gpt-6-luna`.
- **Só hipótese e evidência:** nenhuma resposta do companion, pergunta ou conversa (caso A).
- **Decisões no trace:** `evidenceChecks` na mensagem, a tabela e a telemetria
  `companion.evidence_relation`.
- **Nada específico do GPT-6 Luna.** As instruções e a regra do domínio não citam modelo. A
  decomposição da v2 veio dos erros da v1 no dev, e o held-out é a medida sem viés.

### 7. Repetição

- A regra de repetição do ADR-017 (`sameEvidence`) não mudou. Evidência já usada não conta de
  novo e não soma confiança.
- **Checagem em cache** por hipótese (texto) e mesma evidência:
  - a mesma evidência é julgada uma vez, e o veredito nunca vira;
  - apoio e contestação propostos sobre a mesma evidência dividem uma checagem (caso C).
- **Identidade e proveniência:** evidência e checagem guardam o `videoId`. Dois vídeos dizendo o
  mesmo continuam sendo duas fontes (caso F).

### 8. Continuidade entre estudos

- **Dois usos distintos** em `metadata.connections`:
  - `connection_used_in_answer`: `used` (3.2), a resposta usou a conexão;
  - `connection_used_in_reflection`: `usedInReflection` e `outcome` (`question_resolved`,
    `hypothesis_supported`, `hypothesis_challenged`), com `itemId`, `text` e `resolution`.
  - Uma conexão pode ser só da reflexão: a resposta não falou nela, mas a reflexão resolveu a
    pergunta.
- **Depois da reflexão**, o servidor atualiza os metadados da resposta (`mergeMessageMetadata`)
  e emite `connections.updated`.
- **Na UI:** "Uma dúvida de outro estudo foi resolvida", a pergunta entre aspas e "título ·
  tempo"; o clique abre o estudo original naquele ponto.
  - Hipótese de outro estudo: "…ganhou apoio" / "…foi contestada".
  - O aviso genérico ("Pergunta aberta respondida") não aparece de novo para o mesmo fato.

### 9. Timestamps longos

- **Leitura literal:** `[m:ss]`, `[mm:ss]`, `[h:mm:ss]` e `[h:mm:ss–h:mm:ss]` são lidos como
  escritos. `[1:48]` é 1 min 48 s em qualquer vídeo; o app nunca adivinha 1:48:xx.
  - Coberto no domínio (`extractTimestampRefs`), na navegação e na fala: o TTS lê "1:48:30 a
    1:49:03".
- **Bug encontrado nesta etapa:**
  - a instrução da reflexão e a do resumo pediam a referência em `m:ss`;
  - no makemore (1:57:45), o Luna escreveu "1:45" para 1:45:21, e o ADR-017 procuraria a citação
    em 0:01:45. Uma evidência real seria recusada.
  - Corrigido: a referência deve ser escrita "exactly as shown (m:ss, or h:mm:ss past the first
    hour)".
- **Achado da 3.2 (`[1:48]` querendo dizer 1:48:xx):**
  - em vídeos com mais de 1 h, o contexto do turno avisa como escrever tempos depois da primeira
    hora (`longVideoNote`);
  - uma referência curta que não bate com nada mostrado no turno (janela, trechos, falas do
    usuário, a até 5 s) fica no texto sem colchetes, sem virar link (`unlinkUnshownShortRefs`);
  - nada é reescrito para outro tempo.
- **Real:** as 12 respostas no makemore citaram com horas ([1:48:12–1:48:27], [1:22:05]…). Nenhuma
  referência precisou ser desvinculada. As 5 checagens (1:45:13, 1:48:21…) foram feitas no ponto
  certo.

### 10. Teste de posição instável

- **Causa:** clocks diferentes.
  - `position_observed_at` nascia com `started_at`, o clock do banco em microssegundos.
  - A primeira posição chega com o clock da API (Node), em milissegundos.
  - Se a sessão nasceu no mesmo milissegundo, ou o container estava adiantado, a primeira posição
    parecia mais velha que a sessão e era ignorada.
- **Correção** (migration 0009): o padrão passa a ser `-infinity`. Só posições se comparam com
  posições, e a primeira sempre vale. Sessões já existentes sem posição foram ajustadas.
- **Teste novo** com o clock da API 5 s atrasado: falhava antes, passa agora. Uma posição mais
  velha que a última continua sem valer.
- **Nenhum timeout aumentado.** 10 execuções seguidas do arquivo: 13/13 todas as vezes.

### 11. Validação real com o Luna (makemore e GPT)

| Caso | O que aconteceu |
|---|---|
| 1. Supports | "multiplicar um vetor one-hot pela matriz W só seleciona uma linha de W". Evidência do MM em 1:48:21 → `same`, `all`, `supports` 0,99 → **`supported`** |
| 2. Related | "somar contagens falsas garante que nenhum par fique com probabilidade zero". A reflexão citou 1:02:25–1:02:27 ("and that will ensure… no zeros") → `same`, `part`, **`related`** 0,91 → nada mudou. As linhas citadas dizem que não haverá zeros, mas não que isso vem de somar contagens falsas (isso está em linhas que a reflexão não citou) |
| 3. Challenges | "treinar por gradiente chega numa loss bem melhor que a contagem". Citações 1:45:13, 1:45:15 e 1:45:26 agrupadas num trecho → `same`, `part`, `challenges` 0,98 → **`challenged`**. Antes do agrupamento, os pedaços isolados deram `insufficient` e `related` (seção 3) |
| 4. Entre vídeos | proposta construída sobre dados reais, checada pelo Luna real e desfeita no fim. GPT 40:10–40:22 → `supports` 0,99, justifica; MM 57:50–57:52 → `related`. O evento guardaria só a do GPT. 2 chamadas |
| 5. Continuidade | pergunta aberta no GPT em 30:50 ("Por que o softmax exponencia os logits antes de normalizá-los?"). No MM, em 1:22:05, sem citar o GPT, ela voltou (0,901) e a reflexão a **resolveu**. `connections.updated` chegou com `usedInReflection`, `question_resolved`, texto e resolução. **No app**, a linha "Uma dúvida de outro estudo foi resolvida", com a pergunta e "Let's build GPT… · 30:50", **abriu o GPT em 30:50** |

Custo adicional da relação nesses turnos:
- **Checagens:** 5 em 12 turnos (4 turnos tiveram checagem): 3.318 tokens de entrada e 1.162 de
  saída (804 de reasoning), **US$ 0,00091**.
- **Contra o resto dos turnos:** respostas, reflexões e embeddings custaram US$ 0,00821. A relação
  acrescentou **+11%**.
- **Por checagem**, cerca de US$ 0,00018: +27% num turno médio que tenha uma.
- **Caso 4:** 2 checagens, US$ 0,00034.

### 12. Latência (12 turnos reais)

| Etapa | n | Mediana | Mín.–máx. |
|---|---|---|---|
| 1ª palavra (TTFT) | 8 | 2,06 s | 1,48–3,25 s |
| Resposta completa (`answer.done`) | 12 | 2,91 s | 2,18–4,09 s |
| Reflexão (chamada ao modelo) | 12 | 5,13 s | 3,34–6,52 s |
| Relação (por checagem) | 5 | 3,19 s | 1,73–5,25 s |
| Persistência (sem a relação) | 12 | 0,74 s | 0,50–1,61 s |

- **Não bloqueia a resposta:**
  - reflexão, relação e persistência rodam depois do `answer.done`, e o app libera o campo nesse
    momento;
  - a relação só alonga o trabalho de fundo. No turno com duas checagens, foram 8,4 s a mais, em
    sequência.
- **TTFT com n = 8:** 4 das 12 respostas não tiveram token de texto (ver achados).
- **Telemetria nova:** `companion.evidence_relation` (modelo, relação, justificou, tokens) e
  `memory.persistence`. `companion.reflection` passou a medir só a chamada ao modelo.

### 13. Achados (registrados, fora do escopo desta etapa)

- **Pergunta de acompanhamento sem o assunto** ("O vídeo sustenta essa minha hipótese?") não traz
  a hipótese da própria sessão: fica abaixo de 0,35.
- **A reflexão às vezes não propõe apoio** mesmo quando o vídeo diz a afirmação. É o recall
  anterior à checagem.
- **Pergunta já resolvida reaberta como duplicata:** a do NLL, resolvida na 3.2, foi reaberta no
  GPT. A deduplicação só compara com perguntas abertas.
- **4 de 12 respostas foram só uma ação**, com o texto de fallback: "Vale rever a partir de
  [1:22:05].", "Marquei [1:48:21]: …". Numa delas, o usuário tinha afirmado uma hipótese e o
  modelo só marcou o momento.
- **O benchmark entre vídeos não é hermético:** lê os dados reais do banco de dev.
  - Depois da validação da 3.3, ele deu 13/18, 10 falsos positivos e 4/29. Todos os itens novos
    tinham sido criados nesta validação (15:41–15:49 UTC).
  - Numa cópia do banco sem os itens criados depois do benchmark da 3.2: exatamente os números
    da 3.2 (14/18, 1, 1/29, 23 itens; 2.122 tokens contra 2.111). A cópia foi apagada.
  - Os limiares não mudaram.
- **UI, corrigido:**
  - a orb no cabeçalho saía minúscula: a biblioteca 3D media o canvas já com a escala CSS e
    reduzia de novo; agora mede sem transformações (`offsetSize`), canvas de 152 px escalado
    para 40;
  - a linha da conexão pela reflexão cortava o título do vídeo.
  - Verificado no navegador embutido, não no Tauri.

### Chamadas, tokens e custo

| | Chamadas | Entrada (cache) | Saída (reasoning) | Custo |
|---|---|---|---|---|
| Benchmark de relação (v1 low, v1 medium, v2 dev, v2 held-out) | 148 | 86.392 (0) | 23.774 (14.616) | US$ 0,0205 |
| Luna: 12 respostas reais | 12 | 42.207 (12.966) | 758 (0) | US$ 0,00343 |
| Luna: 12 reflexões reais | 12 | 36.444 (11.894) | 4.354 (1.622) | US$ 0,00475 |
| Luna: checagens de relação reais | 5 | 3.318 (0) | 1.162 (804) | US$ 0,00091 |
| Luna: caso 4 (entre vídeos) | 2 | — | — | US$ 0,00034 |
| Embeddings dos turnos | 30 | ≈ 1.300 | — | US$ 0,00003 |
| **Total da Etapa 3.3** | **209** | | | **≈ US$ 0,030** |

**Testes:** 414 no total (schemas 5, domínio 86, desktop 82, API 241), todos passando, com
typecheck, lint e build. Eram 383 na 3.2.

## Pré-dogfood — estabilização (2026-09-29)

Três problemas de uso real achados na validação da 3.3, e o benchmark entre vídeos, que não era
hermético. Nada de arquitetura nova; ADR-017, ADR-019, ADR-020 e ADR-021, limiares de retrieval e
prompts do companion e da reflexão inalterados; nenhum ajuste específico para o Luna.

### 1. Respostas só com ação

**Causa.** Quando o modelo chama uma ferramenta, ele devolve o turno esperando o resultado dela (é
o protocolo de function calling). O LENS não faz rodada de continuação (ADR-005): a resposta
terminava sem texto, e `fallbackTextForActions` preenchia com "Vale rever a partir de […]." ou
"Marquei […]: …", como se fosse a resposta.

- Nos 4 casos da 3.3, a saída do modelo foi só a chamada de ferramenta (32–45 tokens, 0 de
  reasoning).
- Só 1 dos 4 pedia apenas a ação ("Anota essa dúvida pra depois: …").
- Os outros 3 deviam palavras: uma pergunta ("Então é por isso que o softmax exponencia…?") e
  duas afirmações para comentar (uma hipótese e uma conclusão do usuário).

**Regra (`turnContract`, domínio).** O que o turno deve ao usuário sai das palavras dele, nunca do
tamanho da resposta:

| O usuário pediu | Exemplo | Resposta só com a ação basta? |
|---|---|---|
| só uma ação no app (marcar, anotar, guardar, ir a um momento) | "marca isso", "vai pra 1:22:05" | sim |
| guardar algo para depois; o conteúdo depois dos dois-pontos é o que guardar | "Anota essa dúvida pra depois: por que…?" | sim |
| onde algo está no vídeo | "onde ele explica isso?", "em que momento ele define a loss?" | sim (a referência responde) |
| ação ou "onde" + outra oração que pede palavras | "marca isso e me explica por quê", "…, por que ele faz isso?", "volta pro começo e me dá uma analogia" | não |
| pergunta, afirmação, hipótese, modo pedido por extenso (recap, quiz, analogia…) | "o que ele quis dizer?", "Minha hipótese: …" | não |

- Quando as palavras são devidas e o modelo só agiu, ele é chamado **uma vez** de novo, só texto,
  sabendo o que já foi feito ("the app already did…; now write your answer…; do not repeat these
  actions"). Nada é executado duas vezes.
- Quando só a ação foi pedida, a frase que diz o que foi feito continua sendo a resposta inteira.
  Sem texto de enchimento.
- Se a segunda chamada também não trouxer texto (ou falhar), o turno termina em erro com "Tentar
  de novo". O texto da ação nunca aparece no lugar da resposta.
- O trace da resposta guarda `contract` (`action`, `locate`, `answer`) e `continued` quando houve
  a segunda chamada.
- Os tokens das duas chamadas somam no custo do turno (antes, a segunda sobrescrevia a primeira).
- **Ação seguida de erro:** a ação fica feita e registrada na resposta com erro, e ao tentar de novo
  o marcador não duplica. O companion reaproveita um marcador que já pôs do mesmo tipo no mesmo
  momento da sessão.

**Testes (dublês):**

- 27 frases do contrato no domínio, entre elas os exemplos da especificação e os 4 casos reais.
- 10 testes de turno na API:
  - só ação;
  - só resposta;
  - resposta e ação na mesma saída;
  - pergunta respondida só com ações, que gera a segunda chamada;
  - várias ações sem pedido de palavras;
  - "onde ele explica";
  - ação + "e me explica";
  - streaming com a ferramenta no meio do texto;
  - ação seguida de erro, com retry sem marcador duplicado;
  - segunda chamada também falhando.

**Luna real (makemore, 1:22:05):**

- "marca esse momento como conceito": marcador e "Marquei [1:20:44]: …", 1 chamada.
- Em 3 das 5 mensagens que deviam palavras, o Luna de novo só chamou ferramenta. As 3 ganharam
  resposta pela segunda chamada, entre elas o mesmo caso do softmax da 3.3.
- A 1ª palavra chegou em 2,5–3,2 s, contra 1,3–1,8 s sem a segunda chamada.
- O marcador repetido na mesma pergunta foi reaproveitado: ficou 1 só no banco.

### 2. Pergunta resolvida não renasce como duplicata

Antes, a deduplicação só comparava com perguntas **abertas**. Agora a reflexão propõe abrir e o
domínio decide entre três casos (`questionNovelty`):

| Decisão | Quando | O que acontece |
|---|---|---|
| `new` | nenhuma pergunta do usuário ≥ 0,85 (limiar de duplicata, inalterado) | pergunta nova |
| `duplicate` | uma aberta parecida, em qualquer vídeo; ou uma resolvida/descartada parecida sem pedido de reabertura | nada é criado |
| `reopened` | uma resolvida/descartada parecida e o usuário traz a dúvida de volta com essas palavras ("ainda não entendi…", "continuo com essa dúvida", "reabre…") | pergunta nova com `reopens_id` → a anterior |

- Nada é apagado: a pergunta resolvida mantém status, resolução e data. A reaberta aponta para ela
  (migration 0011, coluna `reopens_id`).
- Uma reaberta já é aberta: repetir a dúvida vira duplicata dela, não uma terceira pergunta.
- A busca cobre todos os vídeos, por significado. Sem embeddings, compara pelas mesmas palavras.
- Toda decisão vai para o trace da resposta (`reflection.questions`: decisão, pergunta anterior,
  status, vídeo, similaridade). O desktop mostra "Pergunta reaberta".

**Testes (dublês):**

- 4 testes de integração:
  - duplicata de uma resolvida;
  - reabertura que preserva a original, e depois duplicata da reaberta;
  - entre vídeos: resolvida no vídeo 1, duplicata no vídeo 2, reaberta no vídeo 2;
  - `new` registrado no trace.
- 9 frases de reabertura no domínio.

**Luna real:**

- "Anota essa dúvida pra depois: por que o softmax exponencia os logits antes de normalizar?" no
  makemore: a reflexão quis abrir a pergunta, e ela foi reconhecida como a mesma já resolvida no
  **GPT** (similaridade 0,986). Nada foi criado.
- "Ainda não entendi por que o softmax exponencia… Continuo com essa dúvida, reabre ela.": foi
  criada uma pergunta nova no makemore (`7f7920fd`) com `reopens_id` → a do GPT (`66af88f8`), que
  continua resolvida, com a resolução intacta.
- A duplicata da 3.3 (NLL, `49dda542`) continua no banco. Era dado real e não foi apagada.

### 3. Follow-up curto mantém a continuidade

**Regra.** Um follow-up curto (até 8 palavras, sem assunto próprio: "por quê?", "como assim?",
"e isso?", "mas nesse caso?", "isso muda alguma coisa?") não passa pelo embedding primeiro. Ele
continua a conversa:

1. **Âncora:** a última mensagem do usuário que tinha assunto próprio. Uma mudança clara de
   assunto é uma nova âncora, então uma linha antiga não vaza para ela.
2. **Hipóteses e perguntas da conversa desde a âncora:** as que as respostas desde então viram, e
   as que as reflexões tocaram nesta sessão desde então. No máximo 2 de cada, primeiro, antes do
   que a busca achar. Nada da busca é descartado por elas.
3. **Últimas trocas e janela temporal:** como antes (histórico de 8 mensagens, janela atual).
4. **Depois, o retrieval semântico normal**, sem mudança de limiar.

- **Sem continuidade:** depois de 20 min sem troca (o follow-up é sobre a tela), sem âncora na
  janela de histórico, ou quando a mensagem tem assunto próprio.
- A reflexão também vê essas hipóteses: o follow-up pode apoiá-las ou contestá-las.
- **Trace:** `retrieval.continuity` guarda a âncora e os ids, e cada item entra em `selected` com
  `detail: "conversation continuity"`.

**Testes (dublês):**

- 19 frases no domínio.
- 9 testes de integração:
  - "por quê?", "como assim?", "e isso?", "mas nesse caso?" logo depois de uma hipótese, em 5:30,
    onde nada na tela tem palavra em comum com ela;
  - o controle mostra que sem continuidade ela não entra;
  - cadeia de follow-ups;
  - mudança real de assunto depois de um follow-up, e o follow-up seguinte;
  - pausa de 30 min;
  - hipótese antiga que a última resposta com assunto viu.
- Desligando a continuidade, 7 dos 9 falham; os 2 que passam são os controles negativos.

**Luna real (makemore):**

- "Minha hipótese: exponenciar os logits serve só para deixar tudo positivo…": hipótese
  `b21eeff4` criada.
- "por quê?": `continuity` com âncora na mensagem da hipótese. Trouxe a hipótese nova, outra
  hipótese que a resposta-âncora tinha visto (`17a72e5d`, que a busca desse turno não achou) e a
  pergunta reaberta.
- A resposta tratou a hipótese do usuário ("você tem razão que…").
- "Agora outra coisa: como o torch.multinomial sorteia…?": sem continuidade. A hipótese do softmax
  ficou fora; entraram só hipóteses achadas pela busca.

### 4. Benchmark entre vídeos hermético

- `bench:cross-video` não lê mais o banco de dev. Ele cria um banco descartável, aplica as
  migrations, carrega `bench/cross-video-state.json.gz`, roda, e apaga o banco.
- **O arquivo (2,9 MB) tem:**
  - os 2 vídeos, com 376 trechos e vetores;
  - as 3 sessões;
  - 9 threads, 9 memórias, 5 hipóteses (10 eventos), 2 perguntas abertas;
  - 66 mensagens reduzidas ao que o retrieval lê (sessão, thread, tempo no vídeo, sem texto);
  - os vetores dos 49 textos do dataset.
- O arquivo é gerado por `bench:cross-video:snapshot -- --cutoff <data>`.
- Nenhuma chamada de embeddings, nenhum cache local.
- **Busca exata:** os índices HNSW do banco descartável são removidos. O resultado com HNSW foi
  idêntico, mas a busca exata não varia com a forma como o índice foi construído.
- **Ids determinísticos na fixture:** duas execuções seguidas deram saída idêntica.
- **Corte certo: 2026-09-29 05:00 UTC.** O benchmark da 3.2 rodou às 04:57–04:59 UTC. A validação
  Luna da própria 3.2 criou itens a partir das 05:20, entre eles o thread "Por que usar NLL em vez
  de erro quadrático".
  - Com corte às 15:30 (só sem a validação da 3.3), o resultado foi 14/18, 3 falsos positivos, 25
    itens: esse thread entrava em 1D3 e 1E2.
  - Foi o corte das 05:00 que reproduziu a 3.2 na checagem da 3.3.

| | Recall entre vídeos | Falsos positivos | Não precisavam e receberam | Itens enviados | Tokens | Recall do vídeo atual @1 / @3 |
|---|---|---|---|---|---|---|
| Etapa 3.2 (banco de dev, 04:59) | 14/18 | 1 | 1/29 | 23 | 2.111 | 83% / 90% |
| **Hermético (estado das 05:00)** | **14/18** | **1** (o mesmo 2E4) | **1/29** | **23** | 2.122 | **83% / 90%** |

- **Diferença de 11 tokens:** um thread criado antes do corte ("Treinar uma CNN para gatos") teve
  o resumo reescrito às 05:20 pela validação da 3.2, e o texto anterior não ficou guardado.
- Os itens enviados e as decisões são os mesmos. A política não mudou.

### 5. Não corrigido (não bloqueia o dogfood)

- A reflexão às vezes não propõe um apoio verdadeiro (recall anterior à checagem de relação).
- O recall da EvidenceRelation é conservador: supports 83% (dev) e 67% (held-out). Todos os erros
  seguram a hipótese onde estava.
- A orb central com a conversa vazia continua não reverificada depois da correção da 3.3.

### Achados desta validação

- **Uso da ferramenta pelo Luna:** mesmo com a regra, o Luna só chamou ferramenta em 3 de 5
  mensagens que pediam palavras. A segunda chamada resolve, mas dobra os tokens de entrada desses
  turnos (≈ 3,2 mil a mais) e atrasa a 1ª palavra em ≈ 1 s.
  - Os prompts não foram mudados para reduzir isso, a pedido.
- **Seek automático:** num dos turnos o Luna usou `seek_video` com `auto: true` sem o usuário ter
  pedido para ir ao momento (a descrição da ferramenta diz para usar `auto` só nesse caso).
  - Registrado, não corrigido.
- **Continuidade vs. reflexão:** a hipótese nasce na reflexão, depois da resposta. Um follow-up
  enviado antes de a reflexão terminar (≈ 3–5 s) ainda não a encontra.

### Validação real: chamadas, tokens e custo

7 turnos no makemore (sessão `125ada2e`, posição 1:22:05, a mesma de antes).

| | Chamadas | Entrada (cache) | Saída | Custo |
|---|---|---|---|---|
| Companion (7 turnos; 3 com segunda chamada) | 10 | 33.092 (7.286) | 703 | US$ 0,00301 |
| Reflexões | 7 | 20.999 (7.170) | 1.722 | US$ 0,00232 |
| Checagens de relação | 0 | — | — | — |
| Embeddings | 19 | 881 | — | US$ 0,00002 |
| **Total** | **36** | | | **≈ US$ 0,0053** |

- Os benchmarks e os testes não fizeram chamadas.
- A validação deixou no banco de dev:
  - o marcador "Softmax: exponenciar logits" (1:20:44);
  - a hipótese `b21eeff4`;
  - a pergunta reaberta `7f7920fd`;
  - as 14 mensagens.

**Testes:** 493 no total (schemas 5, domínio 142, desktop 82, API 264), todos passando, com
typecheck, lint e build. Eram 414 na 3.3.

## Dogfood RC (2026-09-29)

Dois bloqueadores da validação pré-dogfood. Sem arquitetura nova de retrieval ou memória; ADR-017,
019, 020 e 021, limiares e prompts do companion e da reflexão inalterados; nada específico do Luna.
Decisão registrada no ADR-022.

### 1. Causa raiz do seek não solicitado

| | |
|---|---|
| Ferramenta | `seek_video`, argumentos `{ time: "1:20:44", reason: "Retomar a explicação de logits como log-contagens", auto: true }` |
| Mensagem | "Ainda não entendi por que o softmax exponencia os logits antes de normalizar. Continuo com essa dúvida, reabre ela." |
| Origem | a primeira requisição da resposta; não veio da continuação (sem ferramentas) nem da reflexão (sem ferramentas) |
| Contexto | o prompt manda usar `auto=true` só quando o usuário pediu para ir; o Luna marcou mesmo assim |
| Execução | o servidor aceitou o `auto` do modelo e o desktop moveu o player em todo seek `auto` |
| Intenção | classificada certo pelo contrato do turno (nenhuma ação pedida), mas nada consultava o contrato |

A falha foi de autoridade: quem decidia se o player se movia era um argumento do modelo.

### 2. Portão de execução e matriz de autoridade

Toda chamada de ferramenta é uma proposta. O servidor decide pela mensagem real do usuário
(`turnContract`: `navigate`, `keep`, `locate`, `answer`), nunca pelo que o modelo diz. Não há
chamada extra ao modelo para isso.

| Ferramenta | Efeito | O que autoriza | Sem autorização |
|---|---|---|---|
| `seek_video` que move o vídeo | PLAYER_CONTROL | pedido de navegação ("volta pra 43:20", "vai para onde ele explica attention", "pula essa parte", "volta um pouco", "me mostra onde ele falou isso") | vira sugestão (chip "Rever a partir de…") |
| `seek_video` como sugestão | SUGGESTION | sempre | — |
| `create_marker` | USER_STATE_WRITE | pedido para guardar ("marca isso", "anota…", "salva…") ou marcadores proativos ligados nos Ajustes | não é criado |
| `render_diagram` | READ_ONLY | sempre | — |
| `offer_reopen` | SUGGESTION | sempre (é um botão) | — |
| Reflexão, resumo, checagem de relação | — | nunca executam ferramenta: são saídas estruturadas sem ferramentas | — |

- **Com pedido de navegação,** o primeiro momento proposto move o vídeo, mesmo que o modelo o tenha
  marcado como sugestão. Os demais viram sugestões (um movimento por turno).
- **A requisição só-texto** depois de uma ferramenta não executa nada que o modelo proponha.
- **A resposta em texto sempre continua.** Se nada foi feito e não veio texto, o modelo é chamado
  uma vez, só texto.
- **Trace:** `metadata.tools` guarda `toolProposed`, `effect`, `toolExecuted`, `reason`
  (`not_user_authorized`, `text_only_continuation`, `one_move_per_turn`, `invalid_call`) e
  `shownAs`.

**Testes (dublês):**

- 11 testes de API:
  - A "vai para 2:24" move;
  - B "onde ele explica…?" dá referência e sugestão, sem mover;
  - C "não entendi essa parte": nenhum seek;
  - D "marca isso": marcador;
  - E "isso parece errado": sem marcador, resposta intacta;
  - F "volta e me explica": move e responde;
  - G a reflexão cita um tempo e nada se move depois do `answer.done`;
  - H a continuação não executa uma segunda ação;
  - I só uma proposta recusada e nenhuma palavra: a resposta vem assim mesmo;
  - marcadores proativos;
  - um movimento por turno.
- 43 frases do contrato no domínio (e 1 teste de comandos locais), entre elas todos os exemplos
  autorizados e não autorizados da especificação.

### 3. Race do follow-up com a reflexão pendente

**Antes:** a reflexão do turno B podia rodar junto com a do turno A. Os efeitos eram:

- B não via a hipótese que A estava criando e podia criá-la de novo;
- B recolhia as mensagens de A como "não refletidas" e as refletia outra vez;
- o thread terminava com o resumo de quem acabasse por último.

**Agora:**

- **Fila por sessão:** as reflexões de uma sessão rodam uma de cada vez, na ordem dos turnos. O
  lugar na fila é reservado antes do `answer.done`.
- **A resposta nunca espera:** só a reflexão de B aguarda a de A.
- **Estado persistido como autoridade:** quando chega a vez de B, ele relê do banco o thread ativo
  e os itens em jogo, com o status atual. Se B é um follow-up, ganha também o que A acabou de
  criar.

**Comportamento transitório:**

- Um follow-up curto enviado com a reflexão anterior pendente continua a conversa. Ele usa:
  - a âncora (última mensagem com assunto próprio);
  - as trocas desde então;
  - o que aquelas respostas viram;
  - o momento daquela troca, se o vídeo já saiu dele.
- O trace marca `continuity.pending: true`. A continuidade agora existe mesmo sem hipótese
  persistida.
- Nada é inventado: a hipótese que a reflexão ainda vai criar não aparece até existir.
- Uma mudança clara de assunto não recebe nada disso.

**Testes com barreiras** (promises controladas, sem `sleep`):

- A: reflexão A segurada, "por quê?" continua e nada é inventado;
- B: A termina antes: estado persistido, uma vez só;
- C: A termina depois de B reunir o contexto: sem duplicata;
- D: B seria mais rápida: aplicadas em ordem, estado final de B sobre A, cada troca refletida uma
  vez;
- E: A falha: B continua e recupera as trocas de A;
- F: mudança de assunto com A pendente: nada vaza;
- mais 1 teste da janela da âncora.

Desligando a fila, A, C e D falham.

### 4. Validação real (Luna, pelo desktop no navegador embutido)

Atraso artificial de 8 s nas reflexões (`LENS_DEBUG_REFLECTION_DELAY_MS`, só em desenvolvimento,
removido do `.env` depois). Sessão do makemore, player parado.

| Passo | Resultado |
|---|---|
| "volta pra 1:20:44" | ✅ o player foi de 1:22:05 para 1:20:44; trace `player_control`, executado |
| "onde ele explica que os logits são log-contagens?" | ✅ resposta com [1:20:44–1:20:49] e [1:20:56–1:21:01]; o player ficou em 1:20:53; o Luna não propôs seek |
| "Minha hipótese: …" e, logo depois da resposta, "por quê?" | ✅ o "por quê?" continuou a hipótese com `pending: true`, ancorado na mensagem dela; a reflexão A criou a hipótese às 21:39:44, a de B rodou depois (21:39:57); uma única criação |
| Reabertura ("Continuo sem entender… Reabre essa dúvida.") | ✅ **"Pergunta reaberta"** apareceu no desktop; nova pergunta com `reopens_id` → a resolvida do GPT (similaridade 0,942) |

- **Movimento do player:** em nenhum dos 4 turnos sem pedido de navegação o player se moveu.
  - Nesta rodada o Luna só propôs seeks como sugestão (`auto: false`) ou `offer_reopen`.
  - O rebaixamento de um `auto: true` não autorizado ficou provado com dublês (testes B e C), não
    ao vivo.
- **Continuação:** o Luna voltou a responder só com ferramenta em 3 de 5 turnos que deviam
  palavras; a segunda chamada respondeu nos 3.
- **Primeira tentativa de reabertura:** a reflexão propôs a mesma pergunta já aberta (criada pela
  reflexão de um turno anterior desta validação) e foi tratada como duplicata. Essa pergunta foi
  apagada e a segunda tentativa reabriu.
- **Orb central da conversa vazia:** continua não verificada. Não há conversa vazia nos dados, e
  criar uma sessão nova só para isso não é simples.

**Chamadas, tokens e custo:**

| | Chamadas | Entrada (cache) | Saída | Custo |
|---|---|---|---|---|
| Companion (6 turnos; 3 com segunda chamada) | 9 | 30.720 (5.866) | 571 | US$ 0,00283 |
| Reflexões | 6 | 18.633 (5.975) | 1.452 | US$ 0,00205 |
| Checagens de relação | 0 | — | — | — |
| Embeddings | 14 | 741 | — | US$ 0,00001 |
| **Total** | **29** | | | **≈ US$ 0,0049** |

A 1ª palavra levou em média 2,2 s (n = 5). Nos turnos com segunda chamada, 2,4–2,9 s.

### 5. Dados de validação

**Removidos:**

- **Validação pré-dogfood (20:42–20:46 UTC, makemore):**
  - 14 mensagens;
  - 2 marcadores (além do "Softmax: exponenciar logits" relatado antes, havia "Por que
    exponenciar logits?");
  - 1 memória `user_request`;
  - a hipótese `b21eeff4` e o evento dela;
  - a pergunta reaberta `7f7920fd`;
  - o thread "Sorteio do próximo caractere".
  - O thread anterior ("Por que exponenciar os logits") voltou a ser o ativo da sessão.
- **Validação RC (21:38–21:42 UTC):**
  - 12 mensagens;
  - a hipótese `f20fb11c`;
  - as perguntas `a82f1c7f` (aberta pela reflexão) e `76856794` (reaberta).
  - A posição da sessão voltou para 1:22:05.
- Tudo em transações; cada item conferido por sessão e horário.

**Preservados:**

- **Validações 3.2 e 3.3:** mensagens e itens (makemore e GPT, 05:20 e 15:41–15:49 UTC). São
  referenciados neste documento e não estavam na lista pedida.
- **Thread "Por que exponenciar os logits":** o resumo foi reescrito pelas reflexões das validações
  e não há como restaurá-lo.
- **Duas memórias antigas:** tiveram `updated_at` tocado por mesclagem de duplicatas, no máximo com
  aumento de importância.
- **Telemetria.**

### 6. Gate

- Typecheck, lint, testes e build passando.
- **Testes:** 527 (schemas 5, domínio 158, desktop 82, API 282). Eram 493 no pré-dogfood.
- **Benchmark hermético:** 14/18, 1 falso positivo, 1/29, 23 itens, 83% / 90%, idêntico.

## Matriz do gate

| Capability | Unit/Integration | API real | Tauri real | Sessão humana |
|---|---|---|---|---|
| Companion contextual | ✅ (inclui grounding das atribuições ao vídeo) | ✅ OpenRouter (temporário; ponta a ponta pela UI na Etapa 2); ✅ **GPT-6 Luna**: 1 turno real em 43:14 (API, sem UI); grounding só sobre respostas reais já salvas; ✅ **pré-dogfood**: ação nunca substitui resposta devida — o Luna só chamou ferramenta em 3 de 5 mensagens que pediam palavras, e as 3 ganharam resposta pela segunda chamada; pedido só de ação respondido com a ação; ✅ **Dogfood RC**: portão de execução (ADR-022) — seek só com pedido de navegação ("volta pra 1:20:44" moveu; 4 turnos sem pedido não moveram); rebaixamento de `auto` não autorizado provado com dublês (o Luna não o propôs nesta rodada) | — | — |
| Streaming | ✅ | ✅ OpenRouter (na UI); ✅ **Luna**: 1ª palavra 0,86 s (curto) e 1,61 s (turno do LENS) | — | — |
| Structured output | ✅ | ⚠️ OpenRouter: falha com frequência (3/5 reflexões e 1/2 quizzes na Etapa 2; 5/5 ok na revalidação), falhas tratadas; ✅ **Luna**: JSON estrito na 1ª tentativa (checagem + 1 reflexão real, 3,99 s); quiz e resumo ainda não testados. **3.3**: schema `evidence_relation` — 155 chamadas (148 do benchmark + 7 reais), todas terminaram com veredito válido | — | — |
| Retrieval temporal | ✅ | ✅ ("isso" resolvido em 43:14 e 43:19; 14 ms); ✅ **Luna**: janela 41:14–43:24, 24 ms | — | — |
| Retrieval semântico | ✅ (benchmarks de 39 e 48 consultas, seleção em camadas, trace) | ✅ **Etapa 3.1**: benchmark real — recall@1 78%, recall@3 83%; falsos positivos 54 → 26 (trechos) e 28 → 6 (memórias) com a seleção; "isso" não domina mais a busca; ⚠️ pergunta vizinha ao domínio e fora do vídeo ainda traz trechos fracos (0,31–0,33). **Etapa 3.2**: com um segundo vídeo no banco, o benchmark da 3.1 deu números idênticos | — | — |
| Thread | ✅ | ✅ continuidade ok; recuperação após falha real verificada; rótulos fora do resumo; rótulos da resposta ao vivo tratados só com dublês e sobre respostas reais já salvas (sem chamada nova); ✅ **pré-dogfood**: follow-up curto ("por quê?") ancorado na última mensagem com assunto trouxe a hipótese da conversa; mudança clara de assunto sem continuidade; ✅ **Dogfood RC**: reflexões em ordem por sessão; "por quê?" com a reflexão anterior atrasada 8 s continuou a conversa (`pending: true`) e a hipótese nasceu uma vez | — | — |
| Debate | ✅ | ⚠️ Dots: objeção fundamentada e evidência real; concessão falsa; bajulação na Etapa 1. ✅ **Luna**: objeção real, não cedeu à réplica, referências reais, fontes separadas (vídeo × conhecimento geral) | — | — |
| Quiz | ✅ | ✅ níveis e "parcial" corretos; falha com mensagem clara e "Tentar de novo"; "me testa" abre o quiz estruturado. ✅ **Luna**: 3 níveis, JSON de primeira, correct/partial/incorrect distinguidos; 1 de 3 fontes imprecisa (42:53) | — | — |
| Resumo de sessão | ✅ (seções novas; hipóteses pelo status persistido; fatos verificados) | ✅ **Etapa 3.1, Luna**: 6 fatos do vídeo, todos com citação verificada; hipóteses iguais ao banco; a `open` não aparece como fato; ⚠️ pergunta aberta quase duplicada | — | — |
| Memória | ✅ (inclui integridade ADR-017) | ✅ integridade verificada com o modelo real (concordância, repetição e citação inventada recusadas; apoio só com transcrição real). ✅ **Luna + embeddings**: backfill idempotente; retrieval não contorna o ADR-017 (memórias do assistant recuperadas não promovem; contestação só com citações verificadas); reflexão agora vê trechos recuperados com proveniência e **apoiou uma hipótese com duas citações reais de fora da janela** (Etapa 3.1); memórias do assistant nem chegam à reflexão; ⚠️ o servidor verifica proveniência, não se a citação sustenta a afirmação. **Etapa 3.2**: evidência de outro vídeo só com trecho mostrado, verificada contra aquele vídeo e gravada com o `videoId`; duas fontes nunca fundidas; ⚠️ com o Luna, uma citação real do makemore que não sustenta a hipótese do GPT entrou num novo `supported` (status já era `supported`; nada mudou de status). **Etapa 3.3**: esse limite foi fechado pela checagem de relação (linha abaixo) — citação verificada que só é relacionada não muda mais nada; ✅ **pré-dogfood**: pergunta igual a uma resolvida (em outro vídeo) não foi criada; reabertura deliberada criou pergunta nova apontando para a resolvida, que ficou intacta; ✅ **Dogfood RC**: aviso "Pergunta reaberta" visto no desktop | — | — |
| Recall entre vídeos | ✅ (camadas, política, integridade A–F, continuidade, deduplicação, orçamento, conexões na UI) | ✅ **Etapa 3.2**: benchmark de 48 consultas em 2 vídeos reais — recall entre vídeos 10/18 → 14/18, falsos positivos 32 → 1, consultas que não precisavam e receberam 12/29 → 1/29, recall do vídeo atual intacto; **Luna**: pergunta aberta do GPT reapareceu no makemore e foi resolvida; memória parecida mas irrelevante ficou fora; "lembra…" trouxe o insight certo e a navegação abriu o GPT em 23:40; ⚠️ sem "lembra…", o insight certo ficou abaixo do piso (0,436 < 0,50); conexões D perdidas por desenho (4/8). **Etapa 3.3**: continuidade pela reflexão (`usedInReflection`, `question_resolved`) — pergunta aberta no GPT resolvida no makemore sem a resposta citar o GPT; ⚠️ o benchmark lê o banco de dev e mudou com os itens da validação (13/18, 10 FP); numa cópia no estado da 3.2, números idênticos aos da 3.2; ✅ **pré-dogfood**: benchmark hermético (estado congelado, banco descartável, 0 chamadas) reproduz a 3.2: 14/18, 1 FP, 1/29, 23 itens, 83% / 90% | ✅ navegação verificada no desktop (navegador embutido), não no Tauri; **3.3**: "Uma dúvida de outro estudo foi resolvida" abriu o GPT em 30:50 | — |
| Relação da evidência (ADR-021) | ✅ (casos A–G, repetição, falha fechada, piso, entre vídeos, continuidade, agrupamento de trechos) | ✅ **Etapa 3.3, Luna**: benchmark manual 41 + 25 (held-out) — 0 falsos supports, 0 falsos challenges, 0 `related` → `supports`; recall de supports 83% / 67% (erros todos conservadores); 5 casos reais (supports, related, challenges, entre vídeos, continuidade); +11% de custo nos turnos, fora do caminho da resposta | — | — |
| Voz | ✅ | — | — | — |
| TTS | ✅ | — | — | — |
| Retomada | ✅ (**3.3**: teste de posição determinístico, primeira posição sempre vale — migration 0009) | ✅ fluxo real (UI + banco, sem modelo); posição fracionária exata, pausada, com duração | — | — |
| Timestamps longos | ✅ (**3.3**: `[m:ss]`, `[mm:ss]`, `[h:mm:ss]`, intervalos; `[1:48]` nunca vira 1:48:xx; navegação, TTS, referências curtas sem link em vídeo > 1 h) | ✅ **3.3, Luna**: 12 respostas no makemore (1:57:45) citaram com horas; referências da reflexão em h:mm:ss verificadas no ponto certo | — | — |
| Orb 3D | ✅ | n/a; ✅ **3.3**: orb no cabeçalho no tamanho certo (navegador embutido); posição central em conversa vazia não reverificada depois da correção (não há conversa vazia nos dados de dev) | — | — |
| Atalhos | ✅ | n/a | — | — |
| Study Mode | ✅ | n/a | — | — |
| Sessão real de estudo | — | — | — | — |

Legenda: ✅ verificado · ⚠️ verificado com problema registrado acima · — não verificado.
