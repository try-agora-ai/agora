# ADR-0025: Presença e "digitando" são efêmeros no Valkey, renovados por HTTP e difundidos sem `id`

Status: proposta
Data: 2026-10-15
Origem: #15 (pull request #137); emendado pela #518 (2026-10-27) na leitura repartida por Room e nas Consequências, e pelo PR #560 (#519) no snapshot completo do `ready` durante a troca planejada.

## Contexto

Cada membro da Room precisa ver quem está presente e quem está escrevendo. Esses estados valem por segundos e não fazem parte da história da Room. O ADR-0005 diz que o SSE só recebe e o HTTP envia, e que o que vai pelo SSE com `id` é o `seq` do log. Faltava decidir onde o estado mora, como ele é renovado, como some e como chega aos outros sem mexer na retomada por `seq`.

## Decisão

- Presença e "digitando" moram só no Valkey, em conjuntos ordenados por Room cuja nota é o instante de expiração de cada entrada, medido por `deps.clock`. Nada vai para o Postgres nem para o log da Room.
- A presença é uma entrada por (Room, pessoa, conexão). A conexão que traz `stream=<uuid>` em `GET /realtime` conta como presença; sem `stream`, só assiste. A pessoa está presente enquanto tiver ao menos uma entrada válida.
- **Só a abertura da conexão cria a entrada, e só o encerramento a apaga.** A entrada vale 45 s.
- **O heartbeat só renova.** `POST /realtime/heartbeat` chega a cada 20 s e confere primeiro que a pessoa é membro ativo de cada Room da lista. Depois renova a entrada da conexão, mas só se ela ainda estiver registrada e válida pelo `deps.clock`. Ele nunca cria entrada. A conferência e a renovação rodam num único script no Valkey, para um encerramento não cair entre as duas.
- **Heartbeat de conexão desconhecida recebe 404.** Isso vale para uma conexão que fechou, cuja entrada expirou ou que o Valkey perdeu. Para quem pede, é a mesma resposta de uma Room que a pessoa não vê, e nada é recriado. O cliente que recebe esse 404 fecha a conexão e abre outra, com id novo e a posição de cada Room. A abertura confere de novo o acesso e registra a presença. Se a pessoa perdeu a Room, a abertura recusa.
- **Conexão viva cuja entrada expirou** (os heartbeats atrasaram mais que 45 s). A pessoa some da lista dos outros quando a entrada vence. O heartbeat atrasado recebe 404, e a conexão nova a traz de volta. Como a conexão nova retoma pelo `seq`, nenhum evento da Room se perde.
- **O selo da 1ª versão deste ADR saiu.** Ele bloqueava por 45 s a volta de uma entrada apagada. Sem a criação pelo heartbeat, ficou sem função, e o cliente continua sorteando um id novo a cada conexão.
- "Digitando" chega por `POST /realtime/typing`, expira em 5 s e aceita no máximo um sinal a cada 2 s por pessoa e Room; o excedente é descartado e contado no log.
- O canal `room-live:<room_id>` só avisa que algo mudou. Em cada instância, o leitor por Room da #517 reúne as verificações simultâneas do mesmo workspace e da mesma Room: uma chamada ao Valkey lê os quatro conjuntos do estado efêmero, com expiração pelo `deps.clock`. Antes de entregar uma lista alterada, lê a pertença das pessoas numa consulta, em uma transação `repeatable read`, e decide cada pessoa pelo `policy`, com os próprios fatos; o Owner leitor também tem o papel atual conferido. Os frames iniciais de compatibilidade também revalidam o acesso, mesmo quando repetem as listas do `ready`. Estado e permissão não ficam em cache entre verificações. Cada stream manda a lista inteira (`room.presence`, `room.typing`), sem `id`, só quando ela difere do último envio dele, sem o próprio "digitando". O snapshot completo do `ready` usa esse mesmo leitor e sempre confere o acesso por pessoa, inclusive com listas vazias. A expiração não avisa ninguém; o stream confere num intervalo, pelo mesmo leitor.
- Na troca planejada (#519, ADR-0005), a conexão substituta registra sua presença antes de a antiga fechar. Como a pessoa conta enquanto tiver uma conexão válida, a lista dos outros não a perde. A web mantém presença e "digitando" até o `ready` da substituta e então substitui ambos pelo snapshot completo, inclusive listas vazias, para refletir expirações durante a sobreposição. Frames atrasados da antiga não alteram esse estado.
- O cliente considera "digitando" válido só enquanto a conexão está aberta: ao perdê-la, por queda ou reabertura sem sobreposição, limpa a indicação, e a conexão nova recebe o snapshot completo no `ready`.

## Alternativas rejeitadas

- **Guardar no Postgres ou como evento da Room:** gravaria no log algo que não é história, a cada 20 s por pessoa, e evento da Room não é apagado.
- **Expiração nativa por chave (`SET … PX`) em vez de conjunto com nota:** os testes não controlariam o tempo, que seria o do servidor do Valkey, e ler quem está presente pediria varrer chaves.
- **Renovar a presença pelo próprio stream, no servidor:** a instância que segura o stream pode morrer sem encerrar; o heartbeat do cliente prova que a aba está viva.
- **Heartbeat que cria a entrada quando ela não existe, protegido por um selo de 45 s após o encerramento** (a 1ª versão deste ADR). O selo vale um tempo fixo, medido pelo relógio do Valkey. Um heartbeat que chegue depois dele recriava a presença de uma conexão fechada, como a 2ª rodada da revisão do #137 reproduziu. Um selo mais longo só empurraria o problema e deixaria uma chave por conexão fechada.
- **Só renovar com `ZADD XX`, sem conferir a validade:** também renovaria uma entrada que já expirou, mas que o Valkey ainda não limpou. A presença voltaria sem aviso aos outros, e o cliente não saberia que perdeu a entrada.
- **Um código de erro próprio (por exemplo, `410` ou `stream_not_found` no contrato):** o 404 já leva o cliente a reabrir, que é o certo nos dois casos, e não muda o contrato.
- **Mandar presença e "digitando" com `id`:** moveria o `Last-Event-ID`, e a retomada por `seq` do ADR-0005 deixaria de valer.

## Consequências

- Reiniciar o Valkey apaga presença e "digitando". O heartbeat seguinte de cada aba recebe 404, e a aba reabre a conexão, que traz a pessoa de volta (em até 20 s, mais a reabertura). O "digitando" volta com o sinal seguinte.
- Um aviso relê o estado uma vez por Room, workspace e instância, repartindo-o entre os streams que verificam juntos; verificações por intervalo usam o mesmo caminho. A chamada ao Valkey é um script que lê e limpa os quatro conjuntos; não roda dentro da transação do Postgres. Listas inalteradas não acrescentam consultas para membros, e o Owner leitor continua sendo revalidado mesmo sem mudança. Um navegador lento segura só o próprio envio, e um aviso durante uma leitura provoca outra verificação, sem guardar estado nem permissão para o próximo grupo.
- Um heartbeat de conexão fechada recebe 404 e não recria a presença, por mais tarde que chegue.
- Uma aba cujos heartbeats atrasem mais que 45 s some da lista e reabre a conexão, mesmo com a anterior ainda aberta.
- Fica proibido escrever presença ou "digitando" fora de `modules/rooms/room-live.ts`.

## Como é conferido

`packages/domain/src/modules/rooms/follow-room-live-fanout.int.test.ts` prova que uma mudança com 50 streams faz exatamente um `EVAL` no tráfego real do Valkey e três comandos de entrega no Postgres (BEGIN, consulta de pertenças, COMMIT), além da autorização do POST; prova também que 50 snapshots simultâneos do `ready` usam uma leitura e revalidam o acesso na chamada seguinte, que os frames iniciais não reutilizam a permissão do `ready` após a pessoa sair da Room, o isolamento entre workspaces, a decisão por pessoa, o Owner leitor sem presença e o corte após perder o papel ou ser suspenso. Os testes de presença e digitação permanecem; os casos do PR #560 cobrem o snapshot completo no `ready`, as listas vazias após expiração e a troca planejada sem oscilação de presença: `packages/domain/src/modules/rooms/room-presence.int.test.ts` (duas abas contam como uma, expiração com relógio controlado, heartbeat de conexão fechada, logo depois e muito depois do encerramento, heartbeat que chega depois de a entrada expirar, volta pela reabertura depois de o Valkey perder o estado, recusa de não membro, pessoa tirada da Room que deixa de receber, limite de frequência, nada escrito no Postgres), `apps/api/src/routes/presence.sse.int.test.ts` (o formato no stream e o 404 do heartbeat de conexão fechada) e `apps/web/src/lib/realtime.test.ts` (heartbeat por conexão, reabertura quando o servidor não reconhece a conexão, "digitando" limpo na queda) e `apps/web/src/lib/api.test.ts` (só o 404 vira reabertura).

## Quando rever

Quando a contagem de entradas de presença crescer sem conexões correspondentes, ou quando uma Room com muitos streams fizer a releitura do estado pesar no Valkey.

## Em linguagem simples

Saber quem está na Room e quem está escrevendo é guardado só na memória rápida do sistema, por segundos, e nunca no histórico. Cada aba avisa a cada 20 segundos que continua aberta; se parar de avisar, a pessoa some em 45 segundos, e se fechar a aba, some na hora. Um aviso que chegue de uma aba já fechada nunca a traz de volta. Se a aba ainda estiver aberta e o sistema a tiver esquecido, ela se reconecta sozinha. O custo é que, se essa memória reiniciar, a presença some por alguns segundos até o próximo aviso.
