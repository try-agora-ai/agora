# ADR-0097: Na conversa pessoal, um run trabalha por vez; o que chega durante ele fica pendente e um único run novo responde a tudo quando ele termina

Status: aceita (2026-11-05)
Data: 2026-11-05
Origem: #799, decisão do fundador de 2026-11-05, no lugar do teto de fila (N3); emenda o ADR-0086 só para conversas pessoais; aplica o ADR-0010, o ADR-0034 e o ADR-0094

## Contexto

Até aqui, cada mensagem sem menção da conversa pessoal criava o seu run. Quem escrevia três vezes seguidas recebia três respostas paralelas, cada uma sem ver as outras, e o custo só tinha o limite de 100 mensagens por minuto. A revisão apontou a falta de um teto (N3). O fundador escolheu o modelo de [steering da Dust](https://docs.dust.tt/docs/user-documentation/agents/steering-conversations): um agent trabalha por vez, a mensagem enviada durante o trabalho fica pendente, e várias pendentes são lidas juntas.

## Decisão

- **Um run por vez, só na conversa pessoal.** Run em trabalho é o que não terminou e que ninguém parou. Sob o lock da linha da Room (ADR-0010), a mensagem sem menção, com um run em trabalho, é gravada normalmente e não cria run. Sem run em trabalho, cria o run na mesma transação, como antes. Rooms comuns não mudam: cada menção segue com o seu run, e o fim de um run não cria outro.
- **Mensagem pendente.** É a mensagem de uma pessoa cujo `seq` é maior que o maior `triggerSeq` dos runs da conversa. Não há coluna, evento nem contrato novo: a #801 deriva o estado pendente do log (`message.posted` e `run.state_changed` queued), que a pessoa já recebe por leitura e tempo real.
- **O fim do run dispara, uma vez.** Na mesma transação que grava o fim, e depois da resposta no log, se houver pendentes, cria um único run com `triggerSeq` igual ao `seq` da última. O lançamento no Temporal vem depois do commit. Não há intervalo em que a mensagem fique órfã: ou ela foi gravada antes do commit e o disparo a vê, ou depois, e não encontra run em trabalho.
- **Repetição e morte de worker.** O run nasce junto com o fim, e o índice único de (`room`, `trigger`, `agent`) e o `event_id` derivado impedem o segundo. A activity repetida encontra o fim já gravado e só lança de novo o run `queued`, o que não executa nada duas vezes; o lançamento perdido fica com a varredura (ADR-0034). Nenhuma activity ou comando de workflow é novo, e o replay não muda.
- **Falha.** Todo fim que não seja o Stop dispara: falha do modelo, limite, tempo, cancelamento sem texto. Não há laço, porque cada run só nasce de mensagem que ainda não tem run. Se quem pediu perdeu o acesso ou apagou a conversa, a autorização sob o lock não cria nada.
- **O contexto inteiro.** O run lê o log até o seu próprio evento `queued`, o que inclui a resposta anterior e deixa de fora o que chegar depois, que será pendente do próximo. O que ele foi pedido, todas as mensagens desde o gatilho do run anterior, vai por último, depois da resposta que elas não leram, e entra primeiro no orçamento de tokens, com os anexos de cada uma. Nas Rooms o corte é o mesmo de antes.
- **Imagens de um run.** Continuam no máximo 5, o que uma mensagem já podia levar, até 25 MB brutos. As mensagens mais recentes têm prioridade, e o modelo as recebe na ordem em que foram escritas. Um arquivo repetido é lido e enviado uma vez, com a mensagem mais nova. A mensagem que o orçamento corta não lê arquivo nem envia imagem. O que fica de fora é dito ao modelo no contexto, pelo nome do arquivo.
- **Stop (confirmado pelo fundador em 2026-11-05).** O Stop continua sem postar o parcial, e o que já está no log permanece. Ele não cria run para as pendentes, que continuam guardadas: a próxima mensagem cria um run que lê todas. Um run parado deixa de contar como em trabalho na hora do Stop, sob o lock: o que for escrito depois não espera o workflow dele terminar. A agenda da Room (ADR-0066) ainda atende um pedido do mesmo agent por vez.
- **"Try again".** Com um run em trabalho, é recusado com `run_not_retryable`, e `canRetry` fica falso na linha até ele terminar.
- **Fora desta decisão.** Pegar pendentes entre as rodadas de um mesmo run, como a Dust faz, fica para quando o Metis tiver Tools (#800, #803). Na P2 ele só tem a leitura da ajuda, e uma rodada equivale à resposta inteira.
- **Privacidade (ADR-0086, ADR-0094).** Só ids e contagens em logs, telemetria e histórico do Temporal.

## Alternativas rejeitadas

- **Teto de fila (N3):** recusa o que a pessoa escreveu e continua com respostas paralelas que não se veem.
- **Um run por mensagem, em série:** responde a perguntas já superadas pela seguinte e multiplica o custo.
- **Cancelar o run ao receber mensagem:** perde o trabalho em curso; o fundador pediu o contrário.
- **Disparar depois do commit, em outro passo:** a morte do worker nesse intervalo deixaria a mensagem órfã até a próxima.
- **Coluna ou evento de pendência:** duplicaria o que o log já diz e pediria migration e contrato.
- **Disparar também no Stop:** quem para costuma querer corrigir o rumo antes; o fundador confirmou que a próxima mensagem lê todas.

## Consequências

Mais fácil: uma resposta só para o que a pessoa escreveu em sequência, com custo limitado a um run por vez em cada conversa, e várias conversas continuam independentes. Mais difícil: toda escrita de fim de run do Metis passa pela leitura das pendentes. Um run travado sem workflow segura as pendentes até alguém parar: o Stop libera a próxima mensagem. Com muitas pendentes, o orçamento corta primeiro as mais antigas. Depois do Stop, a pendente espera a próxima mensagem. Retry de um run antigo também lê o que veio depois dele. Um run do Metis sem modelo disponível falha e oferece "Try again".

## Como é conferido

`personal-pending-messages.int.test.ts` (Postgres e Valkey reais): espera e disparo único, ordem do contexto, anexos de todas, corrida entre o post e as mensagens, post repetido e lançamento perdido, reenvio de pendente, cada tipo de fim, Stop, mensagem depois do Stop, "Try again", isolamento por conversa e workspace, exclusão, Rooms sem mudança e logs sem texto. `metis-personal-chat.wf.test.ts`: workflow real com modelo falso, dois runs, histórico só com ids.

## Quando rever

Se o fundador mudar o Stop, quando o Metis tiver Tools (#800, #803), ou se a espera atrapalhar conversas com vários agents.

## Em linguagem simples

Na conversa privada, o Metis faz uma coisa de cada vez. Se você escrever enquanto ele responde, sua mensagem aparece na conversa e espera. Quando ele termina, começa uma nova resposta que lê tudo o que você escreveu. Se você parar o Metis, nada se perde, e sua próxima mensagem faz com que ele leia tudo de uma vez.
