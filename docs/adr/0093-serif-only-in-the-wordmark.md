# ADR-0093: Serifa só na marca

Status: aceita (2026-11-04); fonte da interface alterada para Figtree (ADR-0096)
Data: 2026-11-04
Origem: #850, decisão explícita do fundador

## Contexto

O fundador pediu "nao gosto dessa fonte serifada dentro do produto" e depois esclareceu: "a logo pode manter a serifada padrão".

## Decisão

Instrument Serif fica somente no wordmark Agora, inclusive no login e na marca pequena da sidebar. Títulos das páginas de entrada, convite, cena da marca e nomes das Rooms usam DM Sans, como o restante da interface. A dependência Instrument Serif e `font/serif` permanecem para a marca. Essa separação é aplicada diretamente no produto e na biblioteca gerada; os demais tokens continuam sob as regras de paridade do ADR-0065.

## Alternativas rejeitadas

- Retirar a serifa da marca: contraria o esclarecimento do fundador.
- Manter a serifa nos títulos: o pedido restringe a exceção à marca.
- Rever toda a paridade com o protótipo: fora do escopo da #850.

## Consequências

A marca mantém sua identidade e o texto do produto usa a mesma família. A landing page fica fora desta entrega.

## Como é conferido

`bun run check:tokens`, os testes de `scripts/check-tokens.test.mjs` e capturas conferem a serifa só no wordmark e a correspondência com a biblioteca gerada.

## Quando rever

Quando o fundador aprovar outra família ou outro uso da serifa.

## Em linguagem simples

A logo mantém a fonte original. Os demais textos do produto usam DM Sans.
