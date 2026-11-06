# ADR-0098: A proposta do Metis fica no log da conversa privada, e só o clique da pessoa cria, uma vez

Status: proposta, com status de experimento; as regras de produto são decisões do fundador de 2026-11-04 e 2026-11-05
Data: 2026-11-05
Origem: #848. Emenda o ADR-0083 (o Metis só sugere; aba do editor; Skill de plataforma) e o ADR-0086 (o que a conversa guarda); aplica o ADR-0010, o ADR-0014, o ADR-0026 e o ADR-0040.

## Contexto

O ADR-0083 proíbe o Metis de gravar configuração: a sugestão volta ao formulário, e salvar é do editor. O fundador pediu outro caminho, em 2026-11-04: "Metis pode criar so que com aprovação ué tipo só um botão de validação ao final". Em 2026-11-05, decidiu que o cartão tem Create, Edit e Decline, que Edit abre o editor existente, que nada entra na Library antes de salvar, que a criação é única e que o from scratch continua. O ADR-0083 também diz "gravar as sugestões numa tabela só se justifica com histórico"; a conversa pessoal já é esse histórico.

## Decisão

A entrega foi dividida em 2026-11-06: a #914 entrega contratos, domínio, API e migration; a #932 entrega cartão, editor e entrada da conversa, preservados em branch própria. Até a #932, a web reconhece os eventos novos sem mostrar linha, cartão ou data extra. Por decisão do fundador na mesma data, o run do Metis não registra `propose_skill` enquanto o cartão não estiver disponível, sem flag nova; Build orienta somente o rascunho em texto e o editor atual da Library, sem instruir a chamada ou anunciar um cartão. A #932 reativa ferramenta, instruções e guia junto com a tela. A jornada de agent continua na #848. As regras abaixo descrevem a jornada completa.

- **O que muda no ADR-0083.** O Metis continua sem gravar configuração, mas pode pôr uma proposta na conversa privada. O clique da pessoa cria, com as permissões dela, lidas nesse momento. A proibição do ADR-0083 continua para todo o resto: conceder acesso, conectar conta, postar numa Room, entrar numa Room.
- **Onde fica a proposta.** Num evento `creation.proposed` do log da conversa, gravado por `appendEvent`, de autoria do Metis. O id da proposta (`proposal_…`) é o `eventId` desse evento. Não há tabela: a conversa já é privada, ordenada, em tempo real, e sai junto com a exclusão física (ADR-0086). A migration só acrescenta os tipos à constraint de `room_event.type`.
- **A saída do agent passa pelo gate.** A publicação e a factory da ferramenta ficam em `runs`, sem dependência circular com `metis`, onde continuam as decisões da pessoa. A porta de `post-run-reply` deriva autor e conversa de um run real e ativo, e chama `checkBeforePost` sob o lock da conversa com a versão capturada pela geração. Run ausente, parado, encerrado ou sem geração não publica; versão antiga retorna `permissions_changed`. A recusa não grava proposta nem encerra o run. O DTO apenas traduz a autoria já validada, sem ser um escritor.
- **Só na conversa, só para quem pode.** Vale só em `kind = 'personal'`, para o dono (`canReadConversation`): qualquer outra pessoa, inclusive o Owner, e outro workspace recebem 404. A tool `propose_skill` só é oferecida a quem passa em `canManageSkills`, e o id de Tool fora da lista da pessoa é descartado e contado, como no ADR-0083.
- **Uma decisão por proposta.** `creation.completed` e `creation.declined` usam o mesmo `eventId`, derivado do id da proposta (`nameBasedUuid`, ADR-0040). O índice único de `(room, event_id)` é a garantia: a segunda decisão encontra a primeira. A Skill e o evento entram na mesma transação, sob o lock da Room; a trava da linha do workspace vem antes (ADR-0026). Reenviar o aceite devolve a Skill já criada; aceitar uma proposta recusada, ou recusar uma criada, responde `proposal_decided`. O autor do evento é o sistema, com `decidedBy`, porque o espaço de ids derivados não é de pessoas (ADR-0040).
- **A revalidação é a da criação.** Create envia nada e cria o que foi proposto; o editor envia o que a pessoa salvou. Os dois passam por `SkillBody`, `canManageSkills` e pelas regras de `createSkill` (nome livre, Tools ativas). Uma recusa não grava nada e deixa a proposta aberta. Quem perdeu o papel recebe 404, como nas rotas de Skill, com um `detail` que só o dono da conversa alcança.
- **O editor é o que já existe.** Edit abre o `SkillEditor` em modo de criação, com a proposta como ponto de partida; Tool retirada depois da proposta fica de fora, com aviso. Cancelar volta à conversa com a proposta intacta, e o aviso de alterações não salvas só aparece se algo mudou. Salvar, por Create ou pelo editor, leva à página do item.
- **Skill de plataforma.** "Build Agents and Skills" entra ao lado de "Agora help", com a mesma regra do ADR-0083: origem Ágora, lida e nunca editada, equipada só no Metis.
- **A aba Metis do editor continua por ora.** Ela sai, com "With Metis", quando a jornada estiver pronta também para agents. Até lá, "From conversation" convive com "With Metis" e "From scratch".
- **Privacidade (ADR-0014).** A configuração não vai a log, span nem métrica; o log leva ids, a contagem de descartes e se houve edição.

## Alternativas rejeitadas

- **Uma tabela de propostas:** duplica o que o log já guarda, pede a própria regra de exclusão e o próprio caminho de tempo real.
- **Uma coluna de origem na `skill`, única por proposta:** garante a unicidade, mas não registra Decline, e cada tipo de item precisaria da sua.
- **Criar antes, como placeholder, e confirmar depois (a Dust):** o item existiria na Library antes do clique, o que o fundador recusou.
- **Dois botões, sem Edit:** o fundador pediu o editor existente como terceira saída.
- **Um segundo formulário no chat:** duas regras de validação e duas telas para o mesmo item.
- **Reaproveitar a espera de aprovação do Run, como sugeria a issue:** o run teria de ficar parado até o clique, e a proposta prenderia as mensagens seguintes (ADR-0097). A pessoa decide quando quiser, e o run termina.

## Consequências

- Mais fácil: a proposta herda do log a privacidade, a ordem, o tempo real e a exclusão.
- Mais difícil: o formato do evento só cresce, e uma proposta antiga continua legível mesmo depois de os campos da Skill mudarem; cada leitor do log precisa ignorar esses tipos.
- O Metis só sabe do resultado se a pessoa disser: os eventos de decisão ainda não entram no contexto do run.
- Proibido: criar sem o clique; escrever proposta em `kind = 'room'`; ler a proposta de outra pessoa; pôr a configuração em log ou telemetria.

## Como é conferido

Na #914, `packages/domain/src/modules/metis/creation-proposals.int.test.ts` (Postgres e Valkey reais): proposta sem item, ids descartados, dois workspaces, Owner recebe não encontrado, dez aceites simultâneos criam um, reenvio, Decline, papel perdido antes da decisão e entre commit e resposta, Tool retirada, nome tomado, conversa apagada, texto fora dos logs, tool do Metis, aviso da decisão após commit e rollback diante de falha real do banco. `apps/api/src/routes/creation-proposals.routes.int.test.ts`: contrato, 404, 409, 401. Contratos e leitores de eventos têm testes unitários próprios; `apps/web/src/components/agora/room-creation-events.test.tsx` confere mensagens e membros preservados, sem linha ou data dos eventos novos.

Na #932, os testes do cartão e da conversa pessoal cobrirão cartão, editor, cancelar, mensagem pronta não enviada e decisão recebida por SSE em outra aba. O código anterior desses testes foi preservado junto da tela e não integra a #914.

## Quando rever

Quando agents entrarem na jornada, quando a aba Metis sair, se o Metis precisar saber da decisão no contexto do run, ou quando o experimento for confirmado ou desfeito pelo fundador.

## Em linguagem simples

O servidor pode preparar uma Skill inteira na conversa privada e só cria após a decisão explícita da pessoa, conferindo de novo sua permissão. Uma proposta só vira um item, mesmo com dois cliques, e só o dono da conversa pode lê-la. A tela da #932 apresentará a proposta num cartão: Create cria, Edit abre o editor preenchido e Decline descarta. Nada aparece na Library antes da decisão.
