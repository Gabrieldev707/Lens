# Continuidade da sprint LENS v1.0

Data: 2026-10-03. Este documento registra uma entrega parcial para transferência
entre máquinas. **A sprint não está concluída e a release não está aprovada.**

Atualização: este documento preserva o histórico das rodadas anteriores. Consulte
[o relatório atual](SPRINT_V1_REPORT.md) para as correções de repetição de voz,
LENS ensina, benchmark sanitizado e o bloqueio nativo do Rust. A API atual foi
reiniciada com essas correções, PID 18456; a branch é `sprint/v1-final-polish`.

## Atualização de ambiente nesta máquina Windows

Após autorização explícita para instalar apenas o necessário ao banco local:

- PostgreSQL 17.11-5 oficial EDB foi baixado; SHA256 conferido com winget:
  `612c7f5400a003aaffa0372cb273eed52278f93c680ab911eb9cb2229e329072`.
  Assinatura do instalador válida, EnterpriseDB Corporation. Extração de servidor
  e command-line tools em `.cache/tools/postgres-lens`; sem pgAdmin ou StackBuilder.
- O `initdb` passou a executar, porém a inicialização falhou quando o App Control
  bloqueou `lib/dict_snowball.dll`. Nenhum cluster funcional foi criado e nenhuma
  proteção do Windows foi desativada. O instalador removeu o diretório de dados
  incompleto criado por essa tentativa.
- O ZIP pgvector já existente foi conferido contra o digest publicado no release
  comunitário `andreiramani/pgvector_pgsql_windows`, tag `0.8.6_17`:
  `420388e9e9f05d92f06d6967ce8772483629b27a66ca9255925fa0fdd445438e`.
  Não chegou a ser carregado: a falha ocorreu numa extensão interna do PostgreSQL.
- Foi instalado WSL oficial Microsoft, versão 3.0.1.0 e kernel 6.18.40.1-1,
  via `wsl --install --no-distribution --web-download` com confirmação
  administrativa do Windows. Processo terminou com código 0.
- O usuário reiniciou o Windows. Ubuntu 24.04.5 LTS iniciou em WSL2 com sucesso.
- PostgreSQL 17.11 e pgvector 0.8.6 foram instalados pelo APT oficial PostgreSQL.
  Cluster `17/lens` em `/var/lib/postgresql/17/lens`, porta 5433, listener apenas
  `127.0.0.1`. Role de desenvolvimento e bancos seguem as URLs existentes.
- As 11 migrations existentes passaram em `lens` e `lens_test`. Não houve
  mudanças em `.env`, arquitetura, contratos ou migrations nesta configuração.
- `pnpm check` passou após a instalação: schemas 5, domain 158, desktop 93,
  API 285, total **541 testes passando**, nenhum skipped. Typecheck/lint/builds
  passaram. Permanecem warnings de chunks web maiores que 500 kB e sugestões
  informativas do Vitest sobre isolamento/environment. Log local ignorado:
  `.cache/sprint-check-with-postgres.log`.
- API `/health`: status ok, db true, pgvector true, dimensão 1536 e IA configurada.
  Smoke real passou com vídeo público, embeddings/retrieval, follow-up/exemplo/
  debate, TTS (72.960 bytes, 2.881 ms) e transcrição sintética (1.805 ms).
  Isso não valida captura por microfone físico nem qualidade perceptual do áudio.
- No Edge, reprodução/pausa, Quiz → Conversa → Quiz, resposta por Enter,
  feedback incorreto/revisão em 39:30 e volta à conversa foram executados.
  Reload/Continuar manteve posição 39:30, thread e restaurou pergunta 3 do quiz
  após duas respostas. Dados são de demonstração e de vídeo público.
- P2 encontrado na barra de ações em janela estreita: controles recortados.
  Corrigido com wrap de controles inteiros e limite de largura do popover de nota.
  Essa mudança precisa entrar no próximo gate final. README de produto atualizado;
  roteiro de screenshots criado, sem afirmar que uma galeria foi concluída.
- Dogfood adicional: pergunta por Ctrl+Enter no timestamp atual, marcador,
  insight e nota por Ctrl+Enter passaram. Settings: foco inicial, Tab/Shift+Tab
  e Escape/retorno ao opener conferidos no navegador. Controles em `details`
  fechados tinham retângulos de layout no Chromium e entravam na lista de foco;
  o filtro foi corrigido, incluindo cobertura para summaries aninhados ocultos.
- Espera pela permissão do microfone não oferecia cancelamento. VoiceNotices
  agora mostra status e `Cancelar gravação` em starting/recording/transcribing,
  com Escape. Cancelamento do pedido pendente foi confirmado no navegador e
  há três testes novos para botão/Escape. Captura física/avaliação auditiva ainda
  requerem interação com o microfone e permissão do Edge.
- O baseline `bench:cross-video` passou com 482 linhas, banco descartável e
  vetores congelados, sem chamada de embeddings. Auditoria detalhada confirmou
  que, apesar de mensagens com texto vazio e ausência de chaves/e-mails detectados,
  existem perfis de aprendizado, resumos reais de estudo, UUIDs e datas reais.
  **O snapshot ainda precisa ser sanitizado antes de publicação.** Não basta
  trocar textos e manter embeddings antigos: novos textos precisam de vetores
  coerentes e os prefixos em `itemSets` precisam acompanhar IDs anonimizados.
- Segundo `pnpm check` passou após dogfood: **545 testes** (5 schemas, 158 domain,
  97 desktop, 285 API), builds verdes. Log `.cache/sprint-check-after-dogfood.log`.
  Foram adicionados nesta retomada 1 teste de foco e 3 casos de cancelamento de voz.
  Capturas reais e conferidas de Companion e quiz em 1280 × 800 estão em
  `docs/screenshots/companion.jpg` e `quiz.jpg`, incluídas no README.

O banco deve continuar em `127.0.0.1:5433`, com `lens` e `lens_test` separados.
Não mudar URLs, arquitetura, migrations ou chaves existentes. Não expor listener
na rede. Configuração do banco, migrations, health, baseline e dogfood ainda
estão disponíveis; os demais gates de dogfood/áudio físico/Tauri continuam pendentes.

### Iniciar novamente o banco neste Windows

O WSL pode encerrar quando não há processos Linux ativos, mesmo com serviços
systemd. Durante esta validação, um processo `sleep infinity` mantém a distribuição
ativa (não há serviço/tarefa agendada nova no Windows). Após reiniciar, em PowerShell:

```powershell
Start-Process wsl.exe -ArgumentList '-d','Ubuntu-24.04','-u','root','--','sleep','infinity' -WindowStyle Hidden
wsl.exe -d Ubuntu-24.04 -u root -- pg_lsclusters
# Se 17/lens estiver down:
wsl.exe -d Ubuntu-24.04 -u root -- pg_ctlcluster 17 lens start
```

`pnpm db:up` permanece o comando Docker original para outras máquinas.
Não iniciar dois servidores na mesma porta. Docker Desktop não foi instalado.

Referências de instalação:

- https://www.postgresql.org/download/windows/
- https://www.enterprisedb.com/docs/supported-open-source/postgresql/installing/command_line_parameters/
- https://learn.microsoft.com/en-us/windows/wsl/install
- https://www.postgresql.org/download/linux/ubuntu/
- https://github.com/pgvector/pgvector#apt

## Prompt para o Codex na outra máquina

Você vai continuar a sprint de fechamento do LENS v1.0 no repositório
`Gabrieldev707/Lens`. Execute o trabalho; não entregue apenas plano ou mockup.
Leia este documento, `docs/LENS_SPEC_v1.0.md`, `docs/ARCHITECTURE.md` e as instruções
locais aplicáveis. Os resultados antigos em `docs/VALIDATION.md` são históricos:
não substituem os gates desta sprint.

Resultados da última verificação na origem:

| Gate | Resultado |
|---|---|
| Typecheck de todos os workspaces | Passou |
| ESLint | Passou |
| Schemas | 5 testes passaram |
| Domínio | 158 testes passaram |
| Desktop | 93 testes passaram em 21 arquivos (87 no baseline recebido) |
| API | 123 passaram, 162 skipped por falha de setup do banco; 8 suites com erro |
| Voice unitário da API | 3 passaram (incluídos nos testes da API) |
| `pnpm check` final | Falhou no setup da API: ECONNREFUSED 127.0.0.1:5433 |
| Build web/API separado | Passou fora do sandbox que bloqueava leitura de diretórios pelo esbuild |
| Warning do build | Chunks acima de 500 kB; principal ~502 kB e Orb lazy ~917 kB |
| Build Tauri | Bloqueado: cargo metadata, program not found |
| Dogfood, microfone/TTS real, nativo | Não executados nesta máquina |

Total observado: 541 testes declarados, 379 passaram e 162 ficaram skipped.
Isso não constitui gate verde. Os seis testes acrescentados nesta sessão são
quatro de SpeechPlayer, um de foco modal e um de retomada de geração de quiz;
testes de quiz/voz/API já modificados pelo usuário também foram preservados.

### 1. Receba as mudanças e sincronize com segurança

Confirme branch, remote, HEAD, origin/main, working tree, commits locais,
untracked, stashes e branches. Faça fetch antes de comparar. Preserve trabalho
local; não use reset destrutivo, force push nem reescreva histórico publicado.

A origem desta transferência era `main`, HEAD e origin/main iguais a
`48200ab2de7010d20f73568a8a0b5ad5bcfdde33`, sem stashes, untracked ou commits
extras. Havia 13 arquivos modificados pelo usuário. Esse trabalho foi preservado
e complementado. Não descarte as mudanças por parecerem já implementadas.

As mudanças desta sessão são locais; não presuma que estão no GitHub. Não foi
possível criar commits: este Windows não tem user.name/user.email configurados.
Não foi inventada identidade nem alterada configuração global. Faça commits
coerentes na máquina de destino usando a identidade já configurada lá.

O arquivo `lens-sprint-transfer.zip` contém `lens-sprint-transfer.patch` (diff
binário completo incluindo arquivos novos) e uma cópia deste documento. Na raiz
do repo de destino, primeiro faça `git apply --check <caminho-do-patch>`.
Só aplique com `git apply <caminho-do-patch>` se a checagem passar e não houver
trabalho local conflitante. Se divergir, compare e integre manualmente ou use
uma worktree isolada no commit-base; não sobrescreva arquivos existentes. O
patch contém o trabalho local herdado mais os complementos desta sessão.

Não transfira `.env`, `.cache/tools`, pgdata ou node_modules. Use as credenciais
já existentes na máquina de destino, sem imprimir valores. Os dois `.env` da
máquina de origem estavam configurados e não rastreados pelo Git.

### 2. Ambiente e baseline

Use Node >=24 e pnpm 11 conforme package.json. Inicie PostgreSQL 17 + pgvector
com o compose existente (`pnpm db:up`), confira os bancos `lens` e `lens_test`,
migrations e health da API. Não rode testes destrutivos no banco de estudo:
`TEST_DATABASE_URL` deve apontar para banco separado.

Antes de complementar código, rode `pnpm check` no estado recebido e registre
typecheck, lint, total real de testes, skipped, builds, warnings e falhas.

Na máquina de origem, o banco estava desligado. O PostgreSQL portátil foi
bloqueado pelo Windows Code Integrity/Smart App Control ao carregar `libpq.dll`
(`C0E90002`); não foi desativada nenhuma proteção. Não havia Docker, WSL nem
Cargo disponíveis. A UI da biblioteca foi vista em Chrome com aviso de API
offline. O navegador desconectou antes dos testes de interação. **Não houve
dogfood completo, audição real ou execução nativa validada.**

### 3. Mudanças recebidas: revisar e validar

- Quiz: visibilidade separada da existência do quiz; minimizar preserva
  perguntas, respostas, índice e rascunhos em memória. Controle Conversa/Quiz e
  Voltar à conversa. Perguntar e ativar Orb minimizam; recapitulação e desafio
  também revelam conversa. Retomar geração minimizada não dispara outra geração.
  Respostas tardias são ignoradas após fechar o estudo. Voz vai para conversa
  quando quiz está minimizado. Restore do servidor retorna ao primeiro item
  não respondido. **Rascunhos e escolha de painel não persistem após reload**;
  avaliar se isso precisa de complemento conservador.
- Orb: alterações já locais em respiração com dois ritmos, fluxo/glow orgânicos,
  idle mais vivo e hover menos abrupto. Mantém R3F, shader leve, áudio reativo,
  limites de FPS/DPR, background e reduced motion existentes. Quiz minimizado
  deixa de solicitar estado de espera. Conferir estados na UI real.
- Voz: perfil original calmo, claro, contido e levemente caloroso. Inglês com
  sotaque britânico sutil; português brasileiro natural e termos técnicos
  inteligíveis. `instructions` apenas em gpt-4o-mini-tts; override tts-1 não
  recebe parâmetro incompatível. Preserva voz e velocidade selecionadas.
- Recorder/voz: proteção contra cancelamento durante getUserMedia, resultados
  tardios e falha ao iniciar/parar gravação; libera tracks/contexto/chunks.
- TTS: parar cancela requisição ativa e prefetched, ignora áudio tardio e libera
  playback. Falhas de síntese/reprodução passam a ter aviso na UI. Avisos de voz
  também aparecem no quiz. Novos testes para interrupção e recuperação.
- Nota: salvar com falha mantém texto e popover aberto, explica e permite tentar
  novamente; bloqueia envio duplicado durante salvamento.
- Ajustes: foco inicial, Tab/Shift+Tab contidos no modal e devolução ao controle
  que abriu. Teste de comportamento adicionado.
- ESLint: mantém a alteração local que ignora `.cache`.

Não assuma que cobertura unitária comprova os fluxos reais. Complemente testes
comportamentais onde houver risco, especialmente componentes de Quiz/Companion,
recorder real e nota com falha. Não altere testes para encobrir erro.

### 4. Termine a sprint original

Preserve arquitetura, banco, migrations, contratos, retrieval, memória e memória
entre vídeos, evidence relation, grounding, autorização de tools, companion,
sessões/retomada, markers, quiz, debate, voz/TTS e player. Sem refactor amplo,
troca de biblioteca/framework ou novas capacidades desnecessárias. v1.1 recebe
ideias que não impedem a v1.0.

Execute os trabalhos pendentes:

1. Analise e teste Conversa → Quiz → Conversa → Quiz → responder → rever
   timestamp → Conversa. Teste reload e fechar/reabrir: perguntas/respostas e
   sessão preservadas, sem deslocamento indevido de vídeo ou mensagens perdidas.
2. Audite visualmente desktop em diferentes janelas: painéis, headers, ações,
   cards, timeline, quiz, transcript, settings, modais, menus, tooltips, inputs,
   loaders, vazio/erro. Corrija alinhamento, overflow, clipping, focus e tokens
   de forma central quando possível, mantendo identidade do LENS.
3. Valide Orb idle, hover, listening com amplitude, transcribing, thinking,
   streaming, speaking com amplitude, waiting/muted/error; reduced motion,
   DPR, GPU, bateria e background. Só acrescente novos estados se necessários.
4. Avalie voz com frases abaixo, escolha voz/velocidade de forma conservadora
   e documente naturalidade, clareza, latência, consistência e pronúncia real.
   Sem clone de Paul Bettany, áudio de filme, modelos/assets sem licença.
5. Teste microfone → gravação → upload → transcrição → Companion → TTS →
   reprodução. Iniciar/cancelar/enviar, permissão negada, sem dispositivo,
   troca de dispositivo, áudio curto/longo razoável/silêncio, termos técnicos,
   português com inglês, interrupção de TTS e nova gravação durante TTS.
   Preserve política de pausa/retomada e áudio somente em memória.
6. Faça dogfood real: adicionar vídeo, play/pause, perguntar sobre trecho,
   follow-up, exemplo, discordância/debate, salvar insight, marker, pedir
   navegação, quiz/resposta, conversa/quiz, rever trecho, voz/TTS, encerrar,
   fechar/reabrir, retomar e conferir posição/thread/memória/cross-video.
7. Audite todas as views, tabs, botões, menus, modais, links e atalhos. Busque
   callbacks vazios, links #, placeholder visível, mock, erro silencioso, ação
   duplicada, telas antigas e becos sem saída. Corrija/esconda/remova quando
   intenção for clara; não invente funcionalidade grande para preencher rota.
8. Teste teclado real: Tab, Shift+Tab, Enter, Space, Escape, labels/aria,
   focus visible, modais, contraste, reduced motion e controles principais.
9. Teste API/DB offline; OpenAI sem chave/inválida/limite/timeout; vídeo inválido,
   sem transcript/carregando/erro YouTube; falhas de quiz/TTS/microfone;
   reload, sessão/conversa vazia, Orb vazia, sem memória/cross-video. Explicar
   e permitir recuperar, sem stack trace bruto ou tela travada. Simulações
   controladas devem ser identificadas como tal, sem afetar dados de estudo.
10. Configure somente dependências necessárias para `pnpm build:tauri` e
    execute app nativo real: startup, player, localhost/plugin, API/banco,
    Companion, navegação/atalhos, mic/permissões/voz/TTS, persistência,
    fechar/reabrir, janela mínima, resize/maximize/fullscreen aplicáveis.
    Bloqueio externo deve ter evidência exata, nunca status verde inventado.
11. Atualize README como produto, mantendo setup técnico: o que é, por que
    existe, capacidades reais, fluxo/diagrama, arquitetura com links, screenshots
    reais sem dados privados (ou slots preparados), gate e privacidade real.
12. Termine auditoria e eventual sanitização do benchmark descrita abaixo;
    rode-o novamente e compare métricas antes/depois.

Repita auditar → implementar → typecheck/lint/testes/build → produto → visual →
dogfood → corrigir → repetir. Classifique problemas P0/P1/P2/P3. Corrija P0/P1
e P2 desta sprint de baixo risco; registre P3. Não finalize com gate unitário
verde se fluxo real está ruim.

### 5. Benchmark e privacidade: ainda pendente

`services/api/bench/cross-video-state.json.gz` foi inspecionado sem exibir textos
pessoais completos e **não foi modificado**. Contém 2 vídeos, 376 chunks,
3 sessões, 9 threads, 66 mensagens com texto vazio, 9 memórias, 5 hipóteses,
10 eventos e 2 perguntas abertas; também vetores congelados.

Uma busca por padrões encontrou zero e-mails e zero chaves com prefixo sk-;
isso **não prova ausência de PII**. Títulos/resumos de threads, memórias,
hipóteses, eventos, resoluções, IDs e horários reais precisam de revisão humana
e minimização. O snapshot veio de estudo do banco de desenvolvimento.

O benchmark usa prefixos desses IDs em `cross-video.json` (`itemSets`) e vetores
pré-computados. Anonimização deve preservar relações, adequar itemSets e manter
coerência semântica com embeddings; não apenas trocar textos e conservar vetores
incompatíveis. Rode `pnpm --filter @lens/api bench:cross-video` antes/depois.
Não publique snapshot ou faça push até concluir revisão de privacidade.

### 6. Pesquisa consultada e avaliação de voz

Abordagem conservadora: usar instructions, voz e speed do pipeline OpenAI
existente. Sem SSML arbitrário, clonagem ou novo servidor pesado. A documentação
oficial OpenAI informa controle de sotaque, entonação, ritmo e tom via prompt:
https://developers.openai.com/api/docs/guides/text-to-speech

Orb/performance: https://r3f.docs.pmnd.rs/advanced/scaling-performance
Tauri: https://v2.tauri.app/start/prerequisites/

Referências GitHub consultadas: https://github.com/Project-OpenVoice/openvoice
e https://github.com/rsg28/jarvis (README aponta MIT; não houve cópia de código,
voz ou assets). Servem como referências de assistants, não validação perceptual
nem motivo para trocar o stack. Atividade e licenças devem ser conferidas de
novo antes de qualquer reutilização.

Frases para ouvir, comparar e registrar latência/clareza/tom:

- Explicação: “Uma embedding representa o significado do texto em um vetor.”
- Correção: “Quase. Autenticação identifica; autorização define o acesso.”
- Pergunta: “Qual parte desse trecho ainda ficou pouco clara?”
- Aviso: “A transcrição está indisponível. Você pode continuar pelo texto.”
- Transição: “Vamos conectar essa ideia ao exemplo anterior.”
- Técnica: “O cache reduz a latência; pgvector encontra vetores semelhantes.”
- Quiz: “Você acertou a ideia central. Falta explicar o efeito de keepdim.”
- Memória: “Encontrei algo relacionado em outro estudo. Quer revisar?”
- Inglês: “Let's revisit the evidence before we draw a conclusion.”

### 7. Gate final e entrega

Rode novamente `pnpm check`, build nativo, smoke test, dogfood, quiz/conversa,
voz/TTS e retomada. Registre total real e novos testes, typecheck/lint/builds,
warnings e limites. Faça commits pequenos; revise diff, segredos, `.env` fora
e artifacts de teste fora antes de eventual push. Não force push.

Relatório objetivo com: Implementado; UX; Orb; Voice (referências, escolha,
resultado); UI consistency; Dogfood (passos reais); Rotas/controles (quantidade e
destino de cada problema); Tauri; Testes; Bugs P0/P1/P2/P3; Privacidade; Commits
com SHAs; pendências reais que ainda bloqueiam v1.0. Separe executado, simulado
e não validado. Pronto exige integrado, testado, usado e conferido visualmente.
