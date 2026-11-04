# ADR-0090: A volta ao workspace cria uma nova participação nas conversas pessoais mantidas

Status: aceita (2026-11-04)
Data: 2026-11-04
Origem: #798, decisão do fundador de 2026-11-04

## Contexto

O ADR-0086 diz que uma conversa pessoal tem um único `room_member`. A remoção do workspace marca essa participação como `removed`; o ADR-0024 exige uma linha nova na volta. O fundador decidiu na #798: "quem sai do workspace e volta recupera o acesso às próprias conversas pessoais que não foram apagadas. As conversas continuam visíveis só para a própria pessoa."

## Decisão

- O membro único do ADR-0086 é a participação vigente, com `status = 'active'`. As participações removidas ficam como histórico, conforme o ADR-0024.
- A remoção do workspace continua encerrando a participação. Aceitar o convite de volta cria uma linha nova apenas nas conversas pessoais da própria pessoa que não foram apagadas, na mesma transação, com a entrada decidida por `canJoin` e sob as travas do workspace e das conversas.
- A trigger exige o criador da conversa com papel `member` e conta apenas participações ativas. O índice parcial impede duas participações vigentes; outras pessoas continuam recusadas, inclusive com o dono fora.

## Alternativas rejeitadas

- **Reativar a linha removida:** perde o registro da participação encerrada e contraria o ADR-0024.
- **Manter a participação ativa durante a ausência:** uma leitura que confia nessa marca poderia continuar autorizando quem saiu.

## Consequências

A volta preserva o histórico e a privacidade sem nova tabela ou coluna. O número de participações históricas cresce a cada saída; continua proibido inserir outra pessoa ou recuperar conversa apagada.

## Como é conferido

`conversations.int.test.ts`, "returning to the workspace restores only one's kept personal conversations, still private", prova o retorno por convite, a recusa de outra pessoa pela trigger com o dono removido, a privacidade antes e depois da volta, a exclusão mantida e a ausência de retorno automático às Rooms comuns.

## Quando rever

Se surgir outra forma de voltar ao workspace além do aceite de convite.

## Em linguagem simples

Quem sai perde acesso; quem volta reencontra suas conversas guardadas, sempre privadas. Conversas apagadas continuam apagadas, e o histórico de cada saída fica preservado.
