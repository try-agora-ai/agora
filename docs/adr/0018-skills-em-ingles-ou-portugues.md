# ADR-0018: Skills podem ser escritas em inglês ou em português

Status: proposta
Data: 2026-10-14
Origem: #57

## Contexto

O ADR-0015 põe as skills entre os textos escritos em português. A esteira de desenvolvimento passou a usar skills de Matt Pocock instaladas com `npx skills` (#57): vêm em inglês, não são editadas à mão e só mudam por `npx skills update`. Traduzi-las quebraria a atualização. Skill é ferramenta de desenvolvimento, lida por agentes.

## Decisão

- Skills, do Ágora ou de terceiros, podem ser escritas em inglês ou em português.
- O resto da regra de idioma do ADR-0015 continua: código e o que ele lista em inglês; issues, descrições de pull request, ADRs, `AGENTS.md`, README e demais documentos em português.

## Alternativas rejeitadas

- **Traduzir as skills instaladas:** cada `npx skills update` desfaria a tradução, ou a tradução impediria a atualização.
- **Exigir português só nas skills do Ágora:** dois padrões para o mesmo tipo de arquivo, sem ganho para quem as lê, que é um agente.

## Consequências

- Skill nova do Ágora pode nascer em inglês; as existentes (`arquitetura`, `testes`) ficam como estão.
- O revisor não aponta o idioma de uma skill como defeito.

## Como é conferido

Só revisão: nenhum check confere o idioma.

## Quando rever

Se uma skill em inglês for mal seguida por um agente por causa do idioma, ou se o fundador precisar ler skills com frequência.

## Em linguagem simples

As instruções que os agentes de código usam podem ficar em inglês, como vêm das fontes que usamos. O que o fundador lê (issues, pull requests, decisões, documentos) continua em português.
