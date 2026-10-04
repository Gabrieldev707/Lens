# Sprint final LENS v1.0 — evidências e pendências

Atualizado: 2026-10-04. **Release ainda não aprovada.** O fluxo com microfone físico
repetido foi marcado **inconclusivo** a pedido do usuário; a validação nativa está bloqueada pelo
Smart App Control do Windows. Testes simulados não substituem esses gates.

## Implementado

- Quiz minimizável, retorno à conversa em uma ação, indicador de progresso,
  rascunhos preservados e proteção contra resultados de outra sessão.
- Cancelamento de gravação e transcrição com liberação de tracks, handlers,
  timers, nós Web Audio e fechamento do contexto. Stop pendente é rejeitado ao
  cancelar; gravação interrompida permite recuperar sem recarregar.
- AbortController no upload/transcrição, prazo de 60 segundos no cliente;
  servidor propaga desconexão ao provedor. Chamadas de voz têm timeout de
  45 segundos e nenhuma tentativa automática do SDK. Retry explícito e serial.
- TTS com lookahead limitado a uma frase, abort de requests ao interromper,
  desconexão de MediaElementSource, limpeza do elemento e revogação de URLs.
- Orb com respiração e fluxo orgânicos em idle, hover discreto e prioridade da
  pulsação TTS durante streaming. Estados existentes e limites de DPR, frames,
  background, bateria e reduced motion preservados.
- LENS ensina integrado à área Estudo, sem novos contratos, banco ou migrations.
  Usa erros/feedback do quiz atual, dificuldades salvas, perguntas abertas e
  hipóteses contestadas. Explicar, Dar exemplo, Diagrama e Me testar enviam o
  contexto ao Companion; Rever navega ao timestamp da fonte. Acertos e apoio são
  apresentados como evidência limitada, sem certificação de domínio.
- Ações de nota com proteção contra envio duplicado, erro recuperável e texto
  preservado; action bar responsiva; foco contido/restaurado em Ajustes.
- README de produto e screenshots reais de demonstração.

## Voz

O pipeline continua microfone → gravação em memória → transcrição → rascunho
editável → envio explícito → Companion → TTS opcional. Não há escuta contínua.
O usuário ativa respostas faladas em Ajustes → Voz → Responder em voz.

O perfil TTS é original, calmo, confiante e levemente caloroso. Usa instruções no
modelo compatível `gpt-4o-mini-tts`, preserva voice e speed escolhidos e não envia
instructions aos modelos legados. Inglês recebe sotaque britânico sutil; português
prioriza dicção brasileira e termos técnicos claros. Não há cloning, weights,
datasets ou áudio de atores.

Referências realmente usadas:

- [Guia oficial de TTS](https://developers.openai.com/api/docs/guides/text-to-speech).
- [Retries do SDK OpenAI](https://github.com/openai/openai-node#retries).
- [MediaStreamTrack.stop](https://developer.mozilla.org/en-US/docs/Web/API/MediaStreamTrack/stop).
- [AudioContext.close](https://developer.mozilla.org/en-US/docs/Web/API/AudioContext/close).
- [R3F: scaling performance](https://r3f.docs.pmnd.rs/advanced/scaling-performance).
- [OpenVoice, MIT](https://github.com/Project-OpenVoice/OpenVoice) e
  [Jarvis, MIT](https://github.com/rsg28/Jarvis): alternativas examinadas, sem código
  ou assets incorporados e sem servidor de cloning.

As nove frases de avaliação estão no documento de continuidade. A naturalidade e
o sotaque não foram certificados por inspeção de bytes de MP3. No smoke anterior,
TTS levou 2.881 ms e STT de áudio sintético 1.805 ms; esses números não comprovam
a latência do microfone nem a estabilidade da 15ª gravação após estas correções.

Smoke real do servidor após as correções: nove frases PT/EN geraram MP3 em
1.217–2.788 ms. Vinte requests sequenciais com TTS sintético tiveram 17 sucessos e
três cancelamentos em 102–112 ms; nenhuma tentativa automática. Todas as
transcrições concluídas preservaram `cache` e `RBAC`. Durações: primeira 1.432 ms,
15ª 716 ms, 20ª 892 ms; faixa 716–2.677 ms. Essa sequência não demonstrou
degradação progressiva no servidor. Não exercita captura/Web Audio no browser.
As nove amostras e métricas ficam somente em `.cache/voice-evaluation/`, fora do
Git, para avaliação auditiva do usuário. Não são gravações de microfone.

Em 2026-10-04, o smoke foi reexecutado contra a API real antes do push:
ingestão/contexto/retrieval, explicação, exemplo e debate passaram; TTS gerou
81.792 bytes em 3.275 ms e STT levou 2.219 ms, preservando RBAC e ABAC. Resultado
em `.cache/v1-push-smoke.log`, sem áudio pessoal ou credenciais no relatório.

## Testes e validação funcional

Sincronização: branch inicial `main`, remote `origin` em
`https://github.com/Gabrieldev707/Lens.git`, HEAD e `origin/main` iguais a
`48200ab2de7010d20f73568a8a0b5ad5bcfdde33` após fetch. Sem commits locais extras,
stashes ou arquivos não rastreados na auditoria inicial; somente a branch main.
Os 13 arquivos já modificados pelo usuário foram preservados. Não houve reset,
force push ou sobrescrita do trabalho existente.

Baseline desta rodada: **545 testes** (schemas 5, domain 158, desktop 97, API 285),
typecheck, lint e builds web/API verdes com PostgreSQL 17 + pgvector funcionando.
Primeiro gate após as mudanças: **556 testes** (5 + 158 + 107 + 286), verde.
As rodadas verdes anteriores estão em `.cache/v1-final-gate-2.log` e
`.cache/v1-release-gate.log`. A tentativa final em `.cache/v1-push-gate.log`
encontrou timeout de 5 segundos ao importar o Companion dentro de um teste de
quiz. O carregamento foi movido para a preparação do arquivo, mantendo o timeout
e todas as assertions de comportamento; os 18 testes de quiz passaram em seguida.
A reexecução completa em `.cache/v1-push-gate-2.log` terminou com exit code 0:
**556 testes verdes**, typecheck, lint e builds web/API aprovados. O build nativo
continua bloqueado conforme a seção Tauri.

Cobertura nova desta rodada: **11 testes**, incluindo cancelamento do upload,
resultados tardios, retry serial, descarte, 20 gravações com falhas/cancelamentos,
20 ciclos reais do objeto VoiceRecorder com tracks/contextos simulados, 20
respostas do objeto SpeechPlayer com limpeza de recursos e prioridade da Orb,
projeção de evidência de LENS ensina e limites do SDK de voz. Não são gravações
físicas nem avaliação de percepção da voz.

Warnings: bundles web acima de 500 kB; avisos informativos de cache/isolation do
Vitest e timeout ao terminar um worker de `appearance.test.ts` no primeiro gate,
apesar de todos os testes e comando terem terminado com sucesso. Nenhum warning
foi ocultado para tornar o gate verde.

Dogfood no Edge: reproduzir/pausar; pergunta, exemplo e debate com resposta real;
quiz com acerto e erro; Rever; Conversa ↔ Quiz mantendo progresso; reload e retomada
39:30 com thread e tentativas; marcador, insight e nota; Ajustes com Tab/Shift+Tab/
Escape; cancelamento do pedido de microfone. Nesta rodada, LENS ensina → Dar
exemplo voltou à conversa, minimizou o quiz e produziu resposta com proveniência
39:58–40:36, indicando que o trecho ainda não fora assistido.

Validação visual: 1280×800 e 960×700. Novo painel e botões sem clipping nessas
janelas. A captura `screenshots/lens-ensina.jpg` exclui a seção de histórico pessoal.
A sessão contínua de 20–40 minutos, 15–20 gravações físicas e avaliação auditiva
não foram comprovadas integralmente. O teste físico repetido de voz é o único
teste classificado como **inconclusivo**, conforme orientação do usuário em
2026-10-04. Verificações manuais não executadas são identificadas como **não
executadas**, e a validação Tauri como **bloqueada pelo ambiente**.

## Rotas, controles e acessibilidade

Não há roteador com páginas independentes: biblioteca e estudo são estados da UI.
Busca estática não encontrou links `#`, callbacks vazios ou ações “em breve”
visíveis. Isso não certifica teste manual de todos os controles.

Corrigidos: retorno descobrível do quiz; cancelamento em fases de voz; retry sem
requests simultâneas; gravação com stop pendente; limpeza/interrupção TTS; nota
duplicada; foco em Ajustes considerando detalhes fechados. Logo do olho é
decorativo, sem botão falso. Auditoria manual exaustiva dos menus e de todos os
edge cases continua pendente. Não há ações placeholder adicionadas em LENS ensina.

## Tauri e ambiente

PostgreSQL 17.11 com pgvector 0.8.6 em Ubuntu 24.04/WSL2, porta local 5433; bancos
`lens` e `lens_test` separados. Nenhuma alteração de migrations ou arquitetura.

Rust stable 1.99.0 oficial instalado em `.cache/tools`, sem PATH global. Cargo
executa. `rustc` é bloqueado pelo Smart App Control ao carregar
`rustc_driver-9cc664dca72b379e.dll`, conforme evento Code Integrity 3077. A tentativa
`pnpm build:tauri` falhou no CLI Rust, saída 3221226505. O instalador Microsoft
Build Tools foi verificado com assinatura válida e somente workload C++/SDK
recomendado foi solicitado, sem reboot automático. Resultado final da instalação
foi concluída com sucesso (saída 0), MSVC 14.44.35207 e Windows SDK 10.0.26100.

Nenhuma proteção foi desativada ou contornada. Player, microfone, permissões,
persistência e resize no shell nativo **não validados**. Build no navegador não
substitui esse gate.

## Privacidade do benchmark

O snapshot anterior continha histórico pessoal de estudo em summaries,
preferências, hipóteses, perguntas, IDs e datas, apesar de messages.text vazio.
Não foram encontrados tokens ou e-mails; esse fato não tornava o histórico público.

A fixture agora mantém os 376 chunks de transcripts dos dois vídeos públicos,
mas substitui textos de estudo, objetivos, notas de eventos, IDs e datas por dados
sintéticos. Eventos não preservam evidências privadas. Os 25 embeddings de textos
alterados foram recalculados no mesmo modelo/dimensão; vetores dos transcripts e
queries públicos permanecem congelados. Labels de IDs foram remapeados; labels
de chunks, queries e política de retrieval não foram ajustados.

O benchmark rodou offline com **482 linhas**, banco descartável criado/migrado e
removido. Recall cross-video: **13/18 (72%)**, contra **14/18 (78%)** na fixture
anterior; falsos positivos: **1** em ambos; recall do vídeo atual: **83% / 90%** em
ambos. A alteração dos textos e metadados sintéticos muda a referência; não representa alteração do
retrieval de produção. Há um falso positivo preexistente registrado para revisão.
O exportador bruto grava em `services/api/.cache/cross-video-private-state.json.gz`,
ignorado pelo Git, e não sobrescreve o snapshot público.

A sanitização cobre a fixture atual. Versões anteriores do Git não foram
reescritas e podem conter o snapshot antigo; não houve force push.

## Bugs e classificação

- P1: cancelamento só ignorava resultados e mantinha request upstream; stop seguido
  de cancel podia ficar pendente; corrigidos com testes de comportamento.
- P2: conexões/elementos de áudio retidos e prefetch sem limite; corrigidos.
- P2: conversa escondida pelo quiz; corrigida com alternância em uma ação.
- P2: foco escapava para detalhes fechados em Ajustes; corrigido e testado por teclado.
- P3: tamanho de bundle; registrado sem refactor amplo nesta sprint.
- P2: os testes simulados de voz usavam o módulo de telemetria real e podiam
  enviar durações artificiais para a API local. O módulo agora está mockado
  nesses testes. As contagens/latências recentes de eventos do cliente não foram
  usadas como evidência de microfone físico; nenhuma conversa ou áudio foi apagado.
- Não há evidência suficiente para atribuir toda a lentidão física a uma única causa.
  A reprodução após 15–20 gravações é necessária para fechar o P1 reportado.

## Limites de escopo e candidatos v1.1

LENS ensina usa primeiro evidência do estudo atual. Conexões com estudos anteriores
continuam no retrieval do Companion existente. Busca externa e preferências de
recomendação por idioma/região/país/global não foram implementadas sem um provedor
de recomendação real; não há controles clicáveis que prometam essa busca.

Preparação futura: preferências `language`, `region`, `country`, `allowGlobal`,
com justificativa e fonte visíveis em cada sugestão, devem filtrar resultados reais
antes da classificação. Vídeo, web, live e documento local podem compartilhar uma
interface StudySource para texto, posição e proveniência; nenhum provider ou novo
pipeline foi adicionado. Essas capacidades ficam para v1.1.

## Pendências que impedem declarar v1.0 pronta

1. Teste físico repetido de voz, interrupção e retry: **inconclusivo**.
2. Build e dogfood no Tauri Windows em ambiente que permita executar Rust.
3. Completar sessão contínua e auditoria manual restante, incluindo cenários de
   erro de provedor/dispositivo e conexão real com outro vídeo estudado.
4. Rever o relatório após esses gates, com latências/observações e resultado real.

## Commits

Branch `sprint/v1-final-polish`, destinada ao push autorizado pelo usuário em
2026-10-04. Autoria local configurada conforme
informada pelo usuário. `.env` e `services/api/.env` ignorados e não rastreados;
scan de padrões de credenciais no diff sem ocorrências. Cache, logs, instaladores
e artifacts de teste excluídos dos commits.

- `ffa3126` — fix(quiz): preserve progress when returning to companion
- `77ec24e` — feat(orb): refine idle motion and prioritize speech feedback
- `7904f4f` — fix(voice): cancel transcription and release audio resources
- `6cc18b9` — fix(voice): propagate abort and bound provider requests
- `ed3459f` — fix(ui): recover note errors and contain dialog focus
- `77a2a13` — feat(study): guide review from existing learning evidence
- `7844e05` — fix(bench): replace personal study history with synthetic fixtures
- `6d82c0d` — test(voice): isolate simulated recordings from local telemetry
- `48e3e19` — test(quiz): load companion before timing behavior

README, relatório de continuidade e capturas reais compõem o commit final de
documentação, `docs: document v1 sprint validation and product flows`.
