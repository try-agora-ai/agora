# ADR-0024: Dado de produto nunca é apagado do Postgres: a remoção marca a linha e as leituras filtram as ativas

Status: aceita
Data: 2026-10-15
Origem: decisão do fundador no pull request #135 (issue #14), primeiro uso na remoção de membros da Room.

## Contexto

A issue #14 removia a linha de `room_member` quando alguém saía da Room ou era removido, e só o evento `member.removed` guardava o fato. O fundador decidiu, em 2026-10-15: "pode remover do front, mas tudo sempre soft delete e fica registrado". Para a pessoa, o dado some da tela; no banco, o registro de quem participou, com que papel e até quando, fica. A regra vale para todo dado de produto, não só para membros.

## Decisão

- Nenhum código do produto apaga linha de tabela do schema (`DELETE` em SQL ou `.delete(tabela)` no Drizzle). Remover, sair, excluir ou arquivar é um `UPDATE` que marca a linha.
- A marca é um `status` com o valor de fim (`removed`, `archived`, conforme o conceito do glossário) e uma data `<valor>_at` em `timestamptz` (`removed_at`). Uma constraint garante que a data existe exatamente quando o `status` é o de fim.
- Toda leitura de produto filtra as linhas ativas no repositório do módulo, na mesma consulta. Política de acesso, contagens (como a de admins da Room) e listas nunca enxergam uma linha marcada.
- Unicidade que vale "enquanto ativo" vira índice único parcial (`... where status = 'active'`), para que a pessoa ou o recurso possa voltar sem apagar o registro anterior: voltar cria uma linha nova.
- Primeiro uso: `room_member` ganha o status `removed` e `removed_at` (migration `0004_room_member_soft_delete.sql`); `markMemberRemoved` substitui a remoção da linha.

Exceções, fora da regra:

- Dado efêmero no Valkey (presença, digitando, avisos de Pub/Sub, limites de taxa): expira ou é apagado, porque não é registro de produto e o Postgres não o guarda (ADR-0005, ADR-0017).
- Tabelas de login do Better Auth (`session`, `verification`, `account`): são do ciclo de vida da biblioteca, que expira e apaga sessões e códigos (ADR-0020). Nosso código não as apaga.
- Os bancos de teste, limpos com `TRUNCATE` antes de cada teste (ADR-0007).
- As chaves estrangeiras com `on delete cascade` que já existem continuam, só como proteção do banco; nenhum fluxo do produto apaga um workspace ou uma Room.

## Alternativas rejeitadas

- **Apagar a linha e deixar o log da Room como registro:** só vale para o que tem evento na Room. Um dado fora da Room (workspace, agent, Collection) perderia o histórico, e a regra mudaria de tabela para tabela.
- **Tabela de arquivo para onde a linha removida é movida:** duas tabelas com o mesmo formato para manter em cada migration, e a volta de uma pessoa exigiria mover de novo.
- **Só uma coluna `deleted_at`, sem `status`:** o produto já tem `status` em `room_member` e terá outros estados de fim; uma marca só de data não diz qual foi o fim.

## Consequências

- Mais fácil: auditar quem teve acesso a quê e quando, e desfazer uma remoção por engano.
- Mais difícil: toda consulta nova precisa lembrar o filtro de ativos; esquecê-lo devolve dado removido, inclusive a quem perdeu o acesso. Por isso o filtro mora no repositório, junto das outras condições (`inWorkspace`), e a leitura nova ganha um teste com uma linha marcada.
- O banco cresce com as linhas marcadas; os índices de leitura das linhas ativas podem precisar ser parciais.
- Proibido: `DELETE` em tabela de produto, e leitura de produto que ignore a marca.
- Pendente: apagar dados por pedido do titular (LGPD) é anonimização ou um fluxo próprio, com ADR próprio quando a issue existir; a regra aqui não impede esse fluxo.

## Como é conferido

- `packages/domain/src/no-hard-delete.unit.test.ts` falha se algum arquivo do produto em `apps/`, `packages/` ou `scripts/` (fora das migrations e dos testes) apagar linha de uma tabela exportada por `packages/domain/src/schema.ts`, por Drizzle ou por SQL.
- `room-members.int.test.ts`, "removing and leaving keep the participation recorded as removed, with the date, and the person can come back", confere a linha marcada e a volta da pessoa.
- O filtro de ativos em cada leitura, e o uso de `status` e data nas tabelas novas, ficam para a revisão.

## Quando rever

Quando uma tabela crescer a ponto de as linhas marcadas pesarem nas consultas, ou quando o pedido de exclusão de dados pessoais (LGPD) exigir apagar de fato.

## Em linguagem simples

Quando alguém sai de uma Room ou é removido, ele some da tela, mas o banco guarda que ele esteve lá, com que papel e até quando. Vale para todo dado do produto: nada é apagado de verdade, só marcado como removido. Isso permite saber quem teve acesso a quê e desfazer enganos. O custo é que cada consulta precisa lembrar de esconder o que foi removido, e um teste impede que alguém escreva código que apague.
