# ADR-0008: Biome faz lint e formatação, e as fronteiras entre pacotes são impostas por ferramenta

Status: aceita
Data: 2026-10-10
Origem: #6

## Contexto

Quem escreve o código é, na maior parte, um agente. Regra escrita em documento é esquecida; regra que quebra o CI é cumprida. A arquitetura depende de poucas fronteiras: os contratos não dependem de nada, o domínio não conhece o transporte, a API não fala com o banco direto, a web não importa o domínio.

## Decisão

- Biome é a única ferramenta de lint e de formatação, no repositório inteiro.
- Cada fronteira entre pacotes vale em duas camadas: a regra `noRestrictedImports` do Biome barra o import, e `scripts/check-deps.mjs` barra a dependência no `package.json`.
- O campo `exports` de cada pacote define a API pública dele.
- A mensagem de erro de cada regra diz o que fazer.
- Fronteira nova entra em `biome.json` e em `scripts/check-deps.mjs` no mesmo pull request que a cria.
- Código de terceiros copiado (`apps/web/src/components/ui`) fica fora do Biome e não é editado à mão.

## Alternativas rejeitadas

- **ESLint com Prettier:** duas ferramentas, mais lentas e com muita configuração.
- **oxlint com oxfmt:** mais rápido, mas o formatador ainda não chegou à versão 1.0.
- **Fronteiras só em texto (skill e `AGENTS.md`):** não seguram; a primeira pressa as atravessa.
- **Plugin de lint próprio para cada regra:** um script pequeno de checagem é mais fácil de ler e de testar.

## Consequências

- Um import proibido falha no editor e no CI, com a explicação.
- Quando o lint acusa um import, o caminho é mover o código, não silenciar a regra.
- Regras que dependem de tipos completos (promise solta, por exemplo) ficam fora do alcance do Biome.

## Como é conferido

- `pnpm lint` (`biome ci .`) e `pnpm check:deps`, os dois no CI e em `pnpm verify`.
- As regras estão em `biome.json` (blocos `overrides` de `packages/contracts`, `packages/domain`, `apps/api` e `apps/web`) e em `scripts/check-deps.mjs`.
- **Falta:** a fronteira entre módulos de `packages/domain` (um módulo só importa o `index.ts` do outro) é só texto na skill `arquitetura`. Os furos conhecidos nas fronteiras entre pacotes estão na issue #30.
- `scripts/check-deps.mjs` não tem teste próprio.

## Quando rever

Se uma regra necessária não puder ser escrita no Biome nem num script, ou quando o oxfmt chegar à versão 1.0 e houver ganho medido.

## Em linguagem simples

Um programa confere automaticamente se o código está organizado do jeito combinado e recusa o que sai da linha, em vez de dependermos de alguém lembrar. É gratuito e rápido. O risco é haver regras que essa ferramenta não consegue conferir; essas continuam dependendo de revisão.
