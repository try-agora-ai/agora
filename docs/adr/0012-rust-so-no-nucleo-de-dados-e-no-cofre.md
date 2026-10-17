# ADR-0012: Rust só no núcleo de dados e no cofre de credenciais, derivados do código aberto da Dust

Status: aceita
Data: 2026-10-07
Origem: decisão do fundador sobre a base técnica do backend. A implementação começa no épico #2.

## Contexto

O Ágora precisa ingerir documentos, dividi-los em trechos, gerar embeddings e buscar com um filtro obrigatório de quem pode ver o quê. É onde estão o volume de dados e o risco de vazamento. Também precisa guardar as credenciais das Connections. A Dust resolve os dois problemas em Rust, com código aberto sob licença MIT. O restante do produto (API, Rooms, agents, integrações) tem um ecossistema mais maduro em TypeScript.

## Decisão

- Rust é usado em dois serviços: o núcleo de dados (ingestão, trechos, embeddings, busca com filtro e tabelas) e o cofre de credenciais das Connections.
- Os dois partem do código aberto da Dust, mantendo o aviso de copyright da licença MIT.
- Todo o resto do backend é TypeScript: API, log da Room, orquestração, gate, loop dos agents, connectors e Metis.
- Cada serviço em Rust tem o próprio banco (ADR-0004) e a própria imagem. O lado TypeScript fala com eles por HTTP, por uma porta em `packages/domain/src/ports/`.
- Os tipos dessa fronteira são gerados a partir do Rust (ADR-0002).
- O código em Rust mora no workspace Cargo `rust/` (ADR-0006).

## Alternativas rejeitadas

- **Todo o backend em Rust:** rejeitado pelo fundador. O ecossistema de agents e de integrações é mais maduro em TypeScript, e o desenvolvimento seria mais lento.
- **Todo o backend em TypeScript:** reescreveríamos do zero a parte mais sensível, que já existe testada em produção na Dust.
- **Usar a Dust inteira como base:** traz o produto dela junto; só o núcleo de dados e o cofre nos servem.

## Consequências

- Duas linguagens, dois conjuntos de ferramentas e dois jobs de CI.
- O código derivado da Dust precisa ser acompanhado: correções de segurança de lá não chegam sozinhas.
- Mexer em `rust/` pede pergunta antes, salvo quando a issue pedir (`AGENTS.md`).
- Um serviço em Rust novo, fora desses dois, pede um ADR.

## Como é conferido

- O núcleo de dados existe desde a #238 (`rust/crates/core`, ADR-0041); o cofre ainda não.
- Job "Rust (fmt, clippy and tests)" do CI: `cargo fmt --check`, `cargo clippy -D warnings` e `cargo test` contra Postgres e Qdrant reais.
- Tipos para o TypeScript: `bun run check:core-schemas`, no `bun run verify`, falha quando o Zod gerado em `packages/contracts` está atrás dos tipos Rust.
- Aviso de copyright: `bun run check:dust` confere os arquivos listados em `rust/dust-derived.txt` (aviso, commit de origem e `LICENSE-DUST`), no `bun run verify` e no job de Rust.
- Porta em `packages/domain/src/ports/`: ainda não, nasce com o primeiro chamador (#243, #244, #245).
- "Rust só nesses dois serviços": só revisão.

## Quando rever

Quando o sandbox de execução de código ou o proxy de saída forem planejados (candidatos a Rust), ou se manter o código derivado da Dust custar mais do que reescrevê-lo.

## Em linguagem simples

Usamos uma linguagem mais rígida e mais rápida só nas duas partes em que um erro custa caro: a que guarda e busca os documentos dos clientes e a que guarda as senhas de acesso às ferramentas deles. Para essas partes, aproveitamos um código aberto já usado em produção por outra empresa, o que é permitido pela licença. O resto é feito na linguagem em que se trabalha mais depressa. O custo é manter duas linguagens. O risco é dependermos de acompanhar as correções do código original.
