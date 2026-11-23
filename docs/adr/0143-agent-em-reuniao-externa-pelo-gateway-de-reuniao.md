# ADR-0143: O agent vai a uma reunião externa (Meet, Zoom, Teams) pelo gateway de reunião, que leva o áudio da reunião para o canal de áudio da call

Status: proposta
Data: 2026-11-23
Origem: épico #1228 (#1230); análise `~/brain/20-agora/agora/raw/2026-11-23-agent-em-reunioes-externas.md`; POC `try-agora-ai/meet-talk`
Substitui: ADR-0118

## Contexto

O ADR-0118 levava cada agent ao Google Meet por um bot do Attendee, que lia a legenda do Meet e tocava um mp3 inteiro: cerca de 16 s até a resposta. O fundador considerou o caminho fracassado e liberou apagar o legado em 2026-11-22. O [ADR-0138](0138-call-interna-na-room-por-livekit.md) pôs a call dentro da Room, numa canal de áudio do LiveKit, e o [ADR-0140](0140-bridge-de-voz-da-call.md) trouxe os agents para ela por um bridge de voz que ouve cada trilha. A POC `meet-talk` pegou o áudio cru do Meet dentro de um Chrome e falou por um microfone virtual, de 0,67 a 0,79 s com voz direta.

## Decisão

- **A reunião externa é uma call da Room com outra origem de áudio.** `call.platform` aceita `livekit` (call na Room), `google_meet`, `zoom` e `teams`. A plataforma sai do link, por `meetingPlatformOf` em `packages/contracts`; um link de outra plataforma é recusado no contrato.
- **A call externa também abre o canal de áudio da call no LiveKit.** O gateway de reunião entra nela com a identidade `meeting_<call>` (tipo `meeting` na porta `CallMedia`), e o bridge do ADR-0140 ouve, decide e fala nesse canal como numa call interna. Portão (ADR-0117), palavra única, Run e voz são os mesmos.
- **Porta `MeetingGateway` no domínio** (`packages/domain/src/ports/meeting-gateway.ts`): `attend({ callId, meetingUrl, agentNames, livekit: { url, room, token } })` e `leave(callId)`, com os estados `joining`, `lobby`, `in_call`, `denied`, `left` e `failed`. Nenhum tipo de fornecedor. O gateway não tem cérebro, banco nem chave da OpenAI; recebe só o token curto do canal.
- **Qualquer membro ativo da Room leva agents a uma reunião externa** (`canBringAgentToMeeting` no `policy`), não só o admin; quem leva é a requester dos Runs da call. A call interna continua com `canStartCall` (admin). Quem não vê a Room recebe 404.
- **Sem o gateway configurado, a reunião externa não existe:** a rota de início com link responde 404, como as demais rotas de call sem a mídia (#1070). Um gateway que não aceita a reunião encerra a call, escrita pelo sistema, e fecha o canal.
- **O link da reunião fica só na tabela `call`** e no pedido ao gateway, nunca no log da Room (como no ADR-0118).
- **O legado do Attendee sai:** a porta `MeetingBot`, o adaptador `adapters/attendee/`, o webhook `/internal/meeting-bot/webhooks`, `docker/attendee/`, `scripts/calls-up.mjs`, o banco do Attendee no init do Postgres e as variáveis `MEETING_BOT_*`. Ficam a tabela `call`, os eventos `call.*`, `take-call-turn`, `write-call-notes`, os convites da agenda e a aba Meetings.

## Alternativas rejeitadas

- **Manter o Attendee:** legenda do Meet e mp3 inteiro, cerca de 16 s por resposta, e um Chrome por agent.
- **Recall.ai como caminho principal:** US$ 0,50 por hora só de transporte e dependência de terceiro; fica como reserva atrás da mesma porta.
- **Um cérebro próprio no gateway:** duplicaria portão, palavra única e voz da call interna; o gateway só leva áudio.
- **Extensão do Chrome sem bot:** o agent falaria como a pessoa, sem identidade própria; fica de reserva para quem bloqueia bots.

## Consequências

- Uma reunião externa custa um Chrome por call no gateway (1 a 2 vCPU, cerca de 2 GB) e passa pela canal de áudio do LiveKit.
- Mais gente pode levar um agent para fora da Room; o aviso por voz e no chat e o nome "(Ágora IA)" passam a ser obrigatórios no gateway.
- Falante externo (quem fala na reunião sem ser usuário do Ágora) muda o contrato de `call.utterance` e fica para uma fatia própria.

## Como é conferido

- `packages/domain/src/modules/policy/can-start-call.unit.test.ts`: tabela de `canBringAgentToMeeting`.
- `packages/domain/src/modules/calls/calls.int.test.ts`: membro leva agent a um Zoom com o gateway falso, dois workspaces, gateway recusando, fim da call tirando o gateway.
- `packages/contracts/src/calls.unit.test.ts`: os links aceitos de cada plataforma e os recusados.
- `apps/api/src/routes/calls-off.routes.int.test.ts`: 404 sem o gateway e sem a mídia.
- Ainda não existe adaptador real: o serviço `apps/meeting-gateway` entra na fatia seguinte do épico #1228. A porta `MeetingBot`, o adaptador do Attendee, as funções `abandonUnjoinedBots` e `reconcileCall` e as variáveis `MEETING_BOT_*` saem assim que a #1217 tirar deles o workflow da call, a voz e o `take-call-turn`.

## Quando rever

O spike (#1229) mostrar que o Chrome no Railway não sai por UDP, ou que as plataformas recusam o convidado em boa parte das reuniões: aí o Recall.ai passa de reserva a principal atrás da mesma porta.

## Em linguagem simples

Para levar um agent a uma reunião no Meet, Zoom ou Teams, um navegador nosso entra na reunião como convidado com o nome do agent e liga o som da reunião ao canal de áudio da call da Room. O agent ouve e responde ali como numa call dentro da Room, em menos de um segundo em vez de 16. Qualquer membro da Room pode fazer isso. O risco é a plataforma recusar o convidado ou mudar a tela; o Recall.ai fica de reserva, pago por hora.
