# ADR-0126: "Waiting on you" é lido do que o produto já guarda, sem tabela nem Attention Broker

Status: proposta
Data: 2026-11-13
Origem: launch pack aprovado pelo fundador em 2026-11-13. Segue o ADR-0070 (sem Attention Broker). Forma revista no mesmo dia, também aprovada pelo fundador: a primeira versão lia como um log, com uma linha por run, prévias de dois parágrafos e cada falha repetida listada à parte.

## Decisão

- `GET /waiting` (caso de uso `listWaitingOnYou`, no módulo `runs`, que já lê `rooms`) responde em duas seções, só das Rooms e conversas em que a pessoa é membro ativo, no workspace dela. A forma é montada no domínio; a web só desenha.
- **Needs you**, o que espera uma ação da pessoa:
  - **Approvals**: aprovações `pending` de runs de outra pessoa que `canDecideApproval` deixa a pessoa decidir, a que vence primeiro no topo. A página decide ali mesmo (Approve; Decline com motivo opcional), pela mesma rota de decisão do card da Room.
  - **Agents waiting on you**: aprovações `pending` (de escrita ou de conta) de runs que a pessoa pediu, com Open para a Room.
  - **Failures**: runs que a pessoa pediu e falharam ou pararam num limite, **uma linha por (Room, agent)**, com a contagem, a hora da última e o `runId` dela, que o Retry tenta de novo (rota de retry, ADR-0040). Uma falha sai quando o run dela foi tentado de novo ou dispensado, e leva junto as anteriores do mesmo agent na mesma Room; sai também quando o agent respondeu depois à pessoa naquela Room. A ordem é pelo `seq` do log, não pelo relógio.
  - **Mentions** (#1156, escolha do orquestrador por delegação do fundador em 2026-11-18, revisável na revisão de staging): as mensagens de outro que mencionam a pessoa diretamente, ainda não lidas nem respondidas, **uma linha por Room**: quem mencionou, quantas são e a hora da última, nunca o texto, e Open para a Room. Uma linha por Room, como as falhas, deixa toda menção pendente alcançável sem limite de leitura. Sai quando a pessoa lê a Room depois dela ou escreve na Room depois dela. As pendentes são lidas numa consulta à parte, agrupada por Room, que já tira as respondidas. Hoje toda menção a pessoa é direta (a mensagem lista pessoas e agents por id); uma menção de grupo ou a todos, quando existir, fica em Updates.
- **Updates**: respostas de agents a runs que a pessoa pediu e, já lidas, as menções a ela escritas por outro (a menção não lida está em Needs you, não aqui), **uma linha por Room**: o nome, quem participou, quantas são, e a história em uma linha (os três últimos passos: quem e o começo do que escreveu, cortado no servidor; a web tira o Markdown com `plainPreview` e fica com as primeiras palavras). Sem chamada a modelo. A web agrupa por dia ("Today", "Yesterday", data) no fuso de quem lê.
- **Mensagens diretas** (#1161, escolha do orquestrador por delegação do fundador, revisável na revisão de staging): cada mensagem direta com mensagem da outra pessoa depois do `last_read_seq` é **uma linha de Updates**, com `directWith` (a outra pessoa), a contagem e a história das três últimas, lidas numa consulta à parte, uma linha por mensagem direta, sem o limite das outras leituras. Ler até o fim tira a linha: não fica em **Earlier**. A mensagem direta não entra nas aprovações, falhas nem menções (ADR-0135). "Mark all read" já a cobre, pelo `lastSeq` da linha. A web relê a página no `room.attention` de tipo `direct_message`.
- "Não lido" é depois do `last_read_seq` da pessoa na Room (a mesma regra do "@" da lista, #17 e ADR-0070). Uma Room com tudo lido continua listada por 7 dias, recolhida em **Earlier**.
- **Mark all read** usa o marcador de leitura que já existe (`POST /rooms/:roomId/read`, `markRoomRead`) para cada Room com updates não lidos, até o `lastSeq` da Room, que a resposta traz. Nenhuma rota nova.
- **Resolve sozinho**: aprovação decidida ou expirada sai; falha tentada de novo, dispensada ou respondida sai; menção lida ou respondida sai; updates viram lidos quando a pessoa lê a Room. Nada é gravado para isso.
- O selo da navegação é `needsYou`: aprovações, agents esperando, falhas e menções diretas. Updates não entram no selo; o cabeçalho da página diz "N need you · M updates since you left" (`updatesSinceYouLeft`). A web lê de novo a cada `room.mentioned` e `room.attention` do canal da pessoa.
- Nada é prévia de parágrafo: cada linha tem uma linha só (`line-clamp-1`), em texto puro. O conteúdo das mensagens vai só na resposta à pessoa, nunca em log nem telemetria.
- O nome na interface é "Waiting on you", não "Inbox" (o glossário desaconselha "Inbox" como sinônimo de Work).

## Alternativas rejeitadas

- **Tabela de notificações com estado lido/não lido por item**: mais um estado a manter coerente com a aprovação e com o `last_read_seq`; o launch não pede marcar um item sozinho.
- **Uma linha por run terminado** (a primeira forma deste ADR): virava log, repetia a mesma falha várias vezes e não dava a continuidade da Room.
- **Resumo da Room por modelo**: custo e latência a cada leitura da página; a história com nomes e primeiras palavras basta para saber o que mudou.

## Como é conferido

`packages/domain/src/modules/runs/waiting-on-you.direct-messages.int.test.ts` (a linha da mensagem direta só para a outra pessoa, nunca para o Owner, um terceiro ou outro workspace, e que sai com a leitura), `packages/domain/src/modules/runs/waiting-on-you.int.test.ts` (outro workspace, outra Room, decisão que tira o item, falhas agrupadas que saem com o retry e com a resposta, menção direta que sai com a leitura e com a resposta, updates agrupados por Room que viram lidos com a leitura), `apps/api/src/routes/attention.routes.int.test.ts`, `apps/web/src/components/agora/waiting-on-you.test.tsx` e `apps/web/src/screens/Work.waiting.test.tsx` (selo só com o Needs you, Mark all read e Retry chegando às rotas).
