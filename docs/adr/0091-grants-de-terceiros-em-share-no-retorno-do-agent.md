# ADR-0091: O retorno trava os grants do destinatário para escrita e os de terceiros para leitura, numa passagem por id

Status: aceita (2026-11-04); emendada (ADR-0105: na mudança de um grupo, só as linhas que ela reescreve vão para escrita)
Data: 2026-11-04
Origem: #757, revisão da K5b. Complementa o ADR-0054 na aquisição dos grants e das Collections usados no retorno do agent.

## Contexto

O retorno lê grants de outros membros da Room. Tomá-los em `FOR UPDATE` fecha um deadlock com a edição de um agent por um member: a edição já segura os grants de quem edita em `FOR SHARE` e depois lê os dos membros. Rooms e Collections disjuntas não impedem esse encontro. A reconciliação também lê grants pessoa por pessoa.

## Decisão

- A concessão e a retirada seguram o workspace, as Rooms afetadas por id e as Collections por id, antes dos grants. A Collection alterada fica em `FOR UPDATE`; as demais necessárias ao retorno, em `FOR SHARE`.
- Os grants ativos do destinatário e os grants de terceiros necessários ao retorno formam uma lista por id. Uma única passagem adquire cada linha: `FOR UPDATE` para o destinatário, `FOR SHARE` para terceiros, antes de mudar qualquer grant. A implementação lê os ids e adquire as linhas individualmente, revalidando workspace e status ativo.
- Não se tomam primeiro os grants do destinatário e depois os dos outros. Também não se toma tudo em `FOR SHARE` para depois promover os próprios a `FOR UPDATE`: duas retiradas poderiam esperar uma pela outra na promoção.
- A edição e a reconciliação mantêm suas leituras em `FOR SHARE`, ordenadas por id em cada chamada. Os grants do destinatário são lidos juntos; releituras de linhas já travadas não adquirem locks novos. As leituras das outras pessoas são compatíveis com a concessão, que não as trata como escrita.
- As Collections necessárias ao retorno já ficam travadas antes da lista de grants. Uma concessão ou retirada nessas Collections termina antes ou espera; a releitura das Rooms depois dos grants, prevista no ADR-0054, permanece.

## Alternativas rejeitadas

- **`FOR UPDATE` também nos terceiros:** o grant espera a edição enquanto segura o grant de outro membro que a edição ainda precisa; gera `40P01` mesmo em Rooms disjuntas.
- **Reunir todas as leituras da edição e da reconciliação numa consulta:** eliminaria a assimetria, mas ampliaria a mudança das portas e da preparação dos fatos. Os terceiros não são alterados pela concessão, portanto o lock de escrita é desnecessário.
- **Repetir a transação que recebeu deadlock:** esconde o ciclo e acrescenta latência; não corrige a ordem.

## Consequências

As leituras de terceiros não bloqueiam umas às outras. Cada grant candidato custa uma consulta de lock, além da consulta de ids; o custo cresce com o conjunto necessário à operação. Fica proibido ampliar o modo de terceiros para escrita ou separar a passagem por pessoa sem conferir todos os leitores concorrentes.

## Como é conferido

`agent-return-race.int.test.ts`: edição por um member e concessão em Rooms e Collections disjuntas, com barreira entre as leituras da edição; mais 60 tentativas sem barreira, todas afirmando que as duas operações terminam. `agent-return.int.test.ts` confere a ordem dos grants e das Collections, e `reconcile-room-access.int.test.ts` preserva a reconciliação.

## Quando rever

Quando o número de grants candidatos tornar perceptível o tempo das consultas individuais ou surgir outro escritor de grants.

## Em linguagem simples

Ao conceder acesso para devolver um agent à Room, o sistema pode precisar conferir o acesso de outras pessoas. Ele reserva para escrita só os acessos da pessoa que recebe a mudança e confere os demais sem bloquear outras leituras. Isso evita que uma edição e uma concessão fiquem esperando uma pela outra; custa mais consultas quando há muitos acessos a conferir.
