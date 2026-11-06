# ADR-0100: reações de pessoas usam o log da Room e uma projeção substituível

Status: proposta
Data: 2026-11-06
Origem: #905, parte 1 da #876

## Contexto

Pessoas reagem a mensagens das Rooms e das conversas pessoais com uma lista curada, uma reação por pessoa e mensagem. Troca e retirada precisam aparecer em tempo real, preservar o log imutável e funcionar em mensagens anteriores à página visível. O fundador autorizou migration e contrato nesta fatia.

## Decisão

- `reaction.changed` grava `{ messageSeq, emoji }` por `appendEvent`, com autor pessoa; `null` representa retirada. A repetição do mesmo `eventId` devolve o evento anterior sem reaplicar a projeção. Uma reação nunca solicita run.
- `message_reaction` é uma projeção do estado atual por workspace, conversa, mensagem e pessoa, com unicidade no banco. O lock da Room serializa escolhas; a projeção muda na mesma transação do evento. Retirar atualiza o emoji para nulo; nenhum caso de uso apaga linhas.
- O domínio revalida `canReact` e o alvo sob o lock: membro ativo em conversa não arquivada, somente mensagem existente. Quem não lê recebe 404, incluindo conversas pessoais alheias e apagadas. Leitor recebe recusa, ainda que seja Owner.
- A leitura paginada das reações responde a foto atual e o `lastSeq` na mesma transação de leitura. A web aplica somente eventos posteriores a essa foto, evitando que uma leitura atrasada desfaça uma mudança ao vivo. Eventos antigos de reação não aparecem como linhas da conversa.
- O SSE existente distribui os eventos pelo canal da Room após o commit, com retomada por seq. O aviso no Valkey contém só ids e seq, nunca emoji. Logs e telemetria não recebem emoji nem payload.
- As FKs para mensagem e conversa usam `ON DELETE CASCADE`. A exclusão física continua no caminho de manutenção da #808 (ADR-0086); quando ela apagar eventos ou a conversa pessoal, inclui a projeção inteira. Esta fatia não implementa esse purge. A exclusão lógica já esconde e recusa reações.

## Alternativas rejeitadas

- **Só replay do log no navegador:** uma reação antiga pode estar fora da página carregada; exigiria baixar todo o histórico para exibir uma mensagem.
- **Editar o evento da mensagem:** quebra a imutabilidade e a retomada por seq.
- **Apagar a projeção ao retirar:** perde a distinção entre retirada e ausência e introduz DELETE numa operação comum.
- **Múltiplos emojis por pessoa:** contradiz a decisão do fundador na #876.

## Consequências

Uma tabela e um índice únicos adicionais; cada reação consome um seq da conversa. O log guarda as escolhas como conteúdo da conversa, sujeito às mesmas permissões. Nenhuma reação é feedback para agent, nem notificação. A lista curada fica no contrato; agents não têm rota nem capability de reação nesta parte.

## Como é conferido

`can-react.unit.test.ts`, `reactions.int.test.ts` e `room-reactions.routes.int.test.ts` conferem permissões, troca, retirada, idempotência, concorrência e dois workspaces. `message-reactions.test.tsx` cobre o seletor e erros. A FK de cascade é conferida no schema real aplicado pelas migrations; o purge completo será testado na #808. Conferência de navegador isolado cobre desktop, toque, teclado, 320 px e os dois temas. Revisão confere que emoji não chega a logs nem dispara run.

## Quando rever

Quando reações de agents entrarem (parte 2 da #876), ou o volume de eventos de reação tornar insuficiente a paginação atual do log.

## Em linguagem simples

Cada escolha ou retirada entra no histórico da conversa, e uma lista pequena guarda o que aparece agora embaixo de cada mensagem. Isso permite mostrar as reações sem carregar a conversa inteira. Só quem participa pode reagir; todos que podem ler veem as mudanças na hora. A reação apenas expressa algo, sem ensinar nem acionar o agent.
