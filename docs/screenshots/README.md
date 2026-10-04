# Capturas de produto

Use uma sessão de demonstração com vídeo público e mensagens sintéticas. Não
inclua chaves, dados pessoais, histórico privado ou ferramentas de desenvolvimento.
Capture o produto em execução, sem montar telas ou substituir resultados por mocks.

| Arquivo previsto | Conteúdo |
| --- | --- |
| main.png | Biblioteca e abertura de um vídeo |
| companion.jpg | Capturado: vídeo, conversa e referência a um timestamp |
| quiz.jpg | Capturado: quiz ativo com retorno à conversa visível |
| lens-ensina.jpg | Capturado: revisão baseada em erro do quiz e ações de ensino |
| memory.png | Memória e evidência de um estudo de demonstração |
| resume.png | Retomada com posição e conversa preservadas |
| voice.png | Controle de gravação e estado de resposta falada |

Registre a versão, o tamanho da janela e o fluxo executado junto às capturas.
`companion.jpg` e `quiz.jpg` foram capturados em 2026-10-03, na implementação
desta sprint sobre HEAD `48200ab`, pelo Edge a 1280 × 800. API e PostgreSQL reais;
vídeo público de Andrej Karpathy. Perguntas e notas são de demonstração, sem dados
privados. O fluxo alternou conversa/quiz, respondeu por teclado, revisou timestamp
e retomou após reload. As duas imagens foram conferidas visualmente.

As demais imagens da tabela ainda estão pendentes.

`lens-ensina.jpg` foi capturado no Edge em 1280 × 800, com recorte de 1280 × 575
para excluir o histórico pessoal abaixo do painel. A sugestão vem de uma resposta
incorreta real no quiz de demonstração. Dar exemplo retornou à conversa com o quiz
minimizado e produziu uma resposta com proveniência. O layout também foi examinado
em 960 × 700. Nenhum estado da tela foi fabricado para a captura.
