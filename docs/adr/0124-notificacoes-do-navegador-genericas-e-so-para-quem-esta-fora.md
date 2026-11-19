# ADR-0124: Notificações do navegador (Web Push) genéricas, só para quem está fora do app, atrás de uma porta nossa

Status: proposta
Data: 2026-11-13
Origem: launch pack aprovado pelo fundador em 2026-11-13 (inspirado no agentes.chat). Emenda o ADR-0070 ("Quando rever": um aviso sai do produto).

## Contexto

O ADR-0070 deixou os avisos dentro do produto (marca na lista, `room.attention` e `room.mentioned` no canal da pessoa) e adiou email e push. O launch pede notificação do navegador para três coisas: aprovação pedida, agent esperando a pessoa e menção. A regra de sempre vale: o conteúdo das mensagens das Rooms não vai para logs nem para a telemetria, e a tela de bloqueio de um celular e o serviço de push do navegador estão fora do produto.

## Decisão

- **Porta `WebPush`** (`ports/web-push.ts`), implementada com a biblioteca `web-push` em `adapters/web-push/` (VAPID, RFC 8292; cifragem, RFC 8291). Só o adaptador importa a biblioteca; os testes usam `FakeWebPush`.
- **Módulo `notifications`**, dono da tabela `push_subscription` (`workspace_id`, `user_id`, `endpoint`, `p256dh`, `auth`; único por `(workspace_id, endpoint)`). Não importa nenhum outro módulo: quem chama passa os nomes. Não é um Attention Broker: sem prioridade, orçamento nem deduplicação além da `tag` do navegador.
- **Texto genérico, por regra**: "Atlas needs your approval in #weekly-sync", "Atlas is waiting on you in #weekly-sync", "Ana mentioned you in #weekly-sync". Nome de quem, tipo e nome da Room (ou "your conversation"); nunca a mensagem, os argumentos da aprovação ou qualquer coisa da Room. O payload leva `url` (`/rooms/room_…`) e `tag`.
- **Mensagem direta** (#1161): "Ana sent you a direct message", sem nome de Room nem conteúdo, com `url` `/rooms/room_…` (a mensagem direta abre no endereço de uma Room, ADR-0135) e `tag` `direct_message:room_…`. Recebe a outra pessoa da mensagem direta, membro ativo, depois do commit; uma menção dentro dela não manda um segundo push. O log "push notifications sent" leva o tipo `direct_message`.
- **Quem recebe**: na aprovação (`requestApproval`, no Run Worker), quem pediu o run recebe "waiting on you", e os outros membros ativos que `canDecideApproval` permite recebem "needs your approval"; na menção (`postMessage`, na API), cada pessoa mencionada, menos quem escreveu. Sempre depois do commit, fora de transação.
- **Quem está no app não recebe**: a chave `app-active:<userId>` no Valkey, com 40 s de vida, renovada ao abrir o `GET /realtime` e a cada ping dele (15 s). Valkey fora lê como "fora do app": no pior caso, uma notificação a mais.
- **Falhas**: uma falha do serviço de push vira `warn` só com ids e o tipo; nunca falha quem chamou. `404`/`410` apagam a inscrição.
- **Chaves**: `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`, iguais na API e no Run Worker. Sem elas, nada sai e `GET /push` diz `available: false`. Só com `NODE_ENV=development`, um par fixo é derivado de uma semente constante, o mesmo nos dois processos, sem arquivo.
- **Rotas**: `GET /push`, `POST /push/subscriptions`, `DELETE /push/subscriptions`. O `endpoint` não vai para log: identifica um aparelho.

## Alternativas rejeitadas

- **Implementar VAPID e a cifragem com `node:crypto`**: menos uma dependência, mas criptografia nossa sem como provar contra um serviço real no prazo.
- **`web-push` 4.0.0**: publicada há uma semana; ficou a 3.6.7.
- **Mandar o trecho da mensagem**: viola a regra do conteúdo; a tela de bloqueio é pública.
- **Gerar o par de desenvolvimento ao acaso na partida**: API e Run Worker teriam pares diferentes, e o push do Run Worker falharia.
- **Presença por Room (`presence:<roomId>`)**: só diz que a pessoa olha aquela Room; quem está em outra Room também está no app.

## Consequências

- Migration nova (`push_subscription`); dependências `web-push` e `@types/web-push` no `domain`.
- `Deps.webPush` é opcional: sem chaves, nada muda.
- Uma aba em segundo plano com o stream aberto conta como "no app".

## Como é conferido

`packages/domain/src/modules/runs/waiting-on-you.int.test.ts`: a aprovação notifica quem pediu e quem decide, nunca outro workspace nem outra Room, e nada leva a palavra-canário dos argumentos; a menção notifica com o nome de quem escreveu; quem está no app não recebe; a inscrição que o serviço diz ter sumido é apagada. `apps/api/src/routes/attention.routes.int.test.ts`: as rotas de inscrição.

## Em linguagem simples

Se você não está com o Ágora aberto e um agent precisa de você, o navegador avisa, sem mostrar o que foi escrito.
