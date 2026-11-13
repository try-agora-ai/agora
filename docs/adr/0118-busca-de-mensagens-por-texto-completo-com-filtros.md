# ADR-0118: A busca de mensagens usa a busca de texto do Postgres, com filtros escritos na própria consulta

Status: proposta
Data: 2026-11-13
Origem: launch pack aprovado pelo fundador em 2026-11-13. Estende a busca do Work (#651) e reaproveita o índice do ADR-0110.

## Decisão

- `GET /search/messages?q=…` e a busca do Work (Ctrl+K, `searchWork`) acham mensagens com `to_tsvector('simple', payload->>'text') @@ websearch_to_tsquery('simple', …)`, a mesma expressão do índice GIN `room_event_message_text_idx` (migration 0067): nenhuma migration nova. A última palavra, enquanto é digitada, vale como começo de palavra (`to_tsquery('simple', 'palavra:*')`, só letras e números).
- Filtros na consulta: `from:` (pessoa ou agent, pelo começo do nome), `in:` (Room, pelo nome), `after:`, `before:`, `on:` (dias em UTC), `is:agent`, `is:person`. Um filtro que não se lê fica no texto.
- Só as Rooms em que a pessoa é membro ativo, no workspace dela, lidas pelas participações; a política (`canReadRoom`) confere cada uma. O Owner não busca Rooms em que não está, como no #651.
- Consulta sem letra nem número (`40%`) segue no `ILIKE` do #651, para não perder o que a busca de texto ignora.
- A consulta nunca vai para log.

## Alternativas rejeitadas

- **Qdrant ou busca semântica**: outro caminho de permissão para provar; o Postgres já tem o índice.
- **Configuração de idioma (`portuguese`, `english`)**: as Rooms misturam idiomas (ADR-0110).

## Como é conferido

`packages/domain/src/modules/rooms/search-messages.int.test.ts` (dois workspaces, Room invisível, pessoa removida, filtros, prefixo, sintaxe) e `message-search-query.unit.test.ts`.
