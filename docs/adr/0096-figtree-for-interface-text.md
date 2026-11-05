# ADR-0096: Figtree é a fonte da interface

Status: aceita (2026-11-05)
Data: 2026-11-05
Origem: #853, escolha explícita do fundador após comparar capturas reais

## Contexto

O fundador pediu uma ferramenta de uso diário com aparência mais arredondada. Após comparar DM Sans, Inter, Geist e Figtree em Work, Library e uma conversa, escolheu Figtree e aprovou a dependência oficial.

## Decisão

A interface usa Figtree, servida pelo pacote oficial `@fontsource-variable/figtree`. O token `font/sans` e `--font-sans` apontam para ela. DM Sans sai das dependências. Instrument Serif permanece somente no wordmark, como decidiu o ADR-0093; a mudança deste ADR se limita à família do restante da interface.

## Alternativas rejeitadas

- DM Sans, Inter e Geist: opções comparadas e não escolhidas pelo fundador.
- Trocar a fonte da marca: a exceção da serifa foi preservada explicitamente.

## Consequências

Os textos do produto, inclusive login e convite, usam Figtree. A marca continua igual. A landing page não entra nesta entrega.

## Como é conferido

`bun run check:tokens` compara biblioteca, CSS e família servida pelo pacote. `scripts/check-tokens.test.mjs` prova a escolha de Figtree e a reserva da serifa ao wordmark. Capturas de Work, Library, conversa e login conferem a aplicação real.

## Quando rever

Quando o fundador aprovar outra família após comparar o produto.

## Em linguagem simples

O produto passa a usar a fonte escolhida nas capturas, Figtree. A logo mantém a fonte serifada original.
