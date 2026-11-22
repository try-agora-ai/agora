# ADR-0118: A call do Google Meet é uma Room; cada agent entra por um bot de reunião atrás da porta MeetingBot

Status: proposta; nota da #1070 (2026-11-17): desligado no lançamento, por decisão do fundador. O código fica na `development`, desligado por configuração: sem as variáveis `MEETING_BOT_*`, a API responde 404 às rotas de call, ao webhook do bot e aos convites da agenda, a web não mostra nada de call e o run-worker não registra o workflow nem os passos da call. A direção para depois do lançamento é uma call interna na Room, a decidir em ADR próprio. Nota da #1214 (2026-11-22): mídia e bot revistos pelo [ADR-0138](0138-call-interna-na-room-por-livekit.md), call interna na Room por LiveKit; sem `LIVEKIT_*`, as rotas de call respondem 404 mesmo com o bot configurado
Data: 2026-11-13
Origem: épico #1043 (#1044, #1047 a #1054)

## Contexto

A demo e a landing page prometem agents que participam de reuniões no Meet: escutam, respondem quando chamados, entram quando têm algo a acrescentar e deixam o resumo depois. O Google não oferece API para que um software entre no Meet; os bots de reunião rodam um Chrome que entra como convidado. O Vexa (Apache 2.0) não toca áudio na call na versão aberta. O Attendee (ELv2) entra no Meet, lê as legendas do próprio Meet em português, entrega webhooks assinados e toca mp3 na call. O Recall.ai faz o mesmo como serviço pago.

## Decisão

- **A call é uma Room.** As falas viram eventos `call.utterance` no log da Room, escritos pelo sistema com quem falou no payload (pelo nome que a call mostra, e o id da pessoa quando o nome é de um membro). `call.started` e `call.ended` marcam o começo e o fim. O link da reunião fica na tabela `call`, nunca no log.
- **Um bot por agent.** Cada agent tem identidade própria na call, como na Room. Só o bot mais antigo ainda na call é ouvido, para cada fala ser escrita uma vez; a voz dos próprios agents não é escrita de novo, porque a resposta já está na Room.
- **Bot de reunião atrás da porta `MeetingBot`.** A primeira implementação é o Attendee, self-hosted, por HTTP e sem SDK; o Recall.ai é o plano B atrás da mesma porta. O Attendee não grava nada (`recording_settings.format = none`), lê as legendas em `pt-BR` e entrega os webhooks à rota interna da API, verificados por HMAC antes de qualquer leitura.
- **Quem coloca o agent na call é a requester.** Só um admin ativo da Room inicia a call (`canStartCall`); essa pessoa é a requester de todo Run da call, que passa pelos mesmos portões de um Run de mensagem. Pela agenda, a requester é quem organizou o evento.
- **Um workflow por call.** `callSessionWorkflow` recebe só ids e seqs, e o texto da call nunca passa pelo histórico do Temporal. Para cada fala, o portão de participação (ADR-0117) decide por agent, e o controle de vez escolhe um: quem foi chamado vence; senão, a nota mais alta do classificador; os outros levantam a mão. A resposta do Run é postada na Room e falada pelo bot (`SpeechSynthesizer`, OpenAI TTS). As falas que chegam enquanto o agent fala atualizam o estado de todos, mas só a mais nova pode iniciar um Run.
- **Depois da call.** O fim da call pede ao primeiro agent um Run de resumo, com decisões, pendências com responsável e perguntas em aberto, postado na Room.
- **Agenda por convite por e-mail.** Cada agent tem um endereço `<nome>-<12 dígitos do id>@agents.tryagora.ai`. Um Email Worker da Cloudflare recebe o convite, tira o `.ics` e o posta assinado (HMAC com carimbo de tempo) em `POST /internal/calendar/invites`. O organizador precisa ser pessoa do workspace do agent. O primeiro convite cria a Room da reunião (organizador admin, convidados do workspace como membros) e agenda o bot com `join_at`; uma versão nova reagenda; o cancelamento apaga o bot agendado. Um convite recusado tem resposta por e-mail.
- **Revê o ADR-0005 para a voz.** O áudio fica dentro do bot de reunião; a web segue recebendo só eventos da Room por SSE.

## Alternativas rejeitadas

- **Vexa:** não fala na call na versão aberta.
- **Um bot para todos os agents:** os agents perderiam identidade na call, e falar por vários com uma voz confunde quem ouve.
- **Sincronizar o calendário por OAuth:** o escopo do Google Calendar pede verificação que leva semanas e só enxerga quem conectou.
- **Modelo de voz para voz:** passaria por fora da memória, das permissões e dos portões dos Runs.

## Consequências

- **Privacidade:** quem está na call e não é da Room ouve o que o agent diz. Cada bot avisa no chat do Meet que a call é transcrita na Room, e o diálogo de "Add agent to call" avisa quem inicia.
- **Custo:** um Chrome por bot, cerca de 1 a 2 vCPU e 1,5 GB. Cada worker do Attendee roda um bot por vez; as tarefas curtas (webhooks, legendas) têm workers próprios, para nunca esperarem um bot.
- **Licença:** a ELv2 permite usar o Attendee como peça interna, mas não revendê-lo como serviço hospedado. Precisa de revisão jurídica antes do lançamento pago.
- **Legendas:** o Meet erra nomes; o chamado pelo nome tolera erros (ADR-0117).

## Como é conferido

- **Testes de unidade:**
  - adaptador do Attendee: assinatura byte a byte com a do Python e eventos traduzidos;
  - leitor de `.ics`: Google, fuso, cancelamento;
  - endereço de convite, reconhecimento de quem falou e políticas `canStartCall` e `canEndCall`.
- **Componentes da web:**
  - diálogo "Add agent to call";
  - faixa da call;
  - cartão da transcrição.
- **Simulação local com webhooks assinados**, cobrindo:
  - chamado pelo nome;
  - pedido de silêncio;
  - Run respondido em cerca de 4 s;
  - resumo ao fim;
  - convite agendado, recusado e cancelado.
- **Falta:** os testes de integração com dois workspaces (webhook e convite) e a medição de latência numa call real (#1051).

## Quando rever

- O Google bloquear bots convidados, ou o Attendee parar de ser mantido: Recall.ai.
- p95 do fim da pergunta ao começo da voz acima de 7 s numa call real.
- Lançamento pago: revisão da ELv2.

## Em linguagem simples

O agent entra no Meet como um convidado, por um robô que roda no nosso servidor. Ele lê as legendas do próprio Meet, e tudo o que é dito vai para a Room, onde o agent já tem memória e permissões. Quando chamam o nome dele, ou quando tem certeza de que tem algo útil, ele responde em voz e por escrito na Room. No fim, deixa um resumo. Para levar o agent a uma reunião, basta colar o link do Meet na Room ou convidá-lo pelo Google Calendar.
