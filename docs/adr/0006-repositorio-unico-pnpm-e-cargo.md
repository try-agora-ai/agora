# ADR-0006: Um repositório só, com pnpm workspaces para o TypeScript e um workspace Cargo para o Rust

Status: substituída por ADR-0019
Data: 2026-10-10
Origem: #6

## Contexto

Uma funcionalidade costuma tocar a web, a API e os contratos ao mesmo tempo, e quem escreve é um agente que trabalha melhor com tudo à vista. O código em Rust (ADR-0012) tem ferramentas próprias. O time é pequeno e não há pacote publicado para fora.

## Decisão

- Um repositório, `agora`, com todos os serviços.
- TypeScript em pnpm workspaces: `apps/*` e `packages/*`.
- Rust num workspace Cargo separado, em `rust/`. Nenhum dos dois gerencia o outro.
- Os pacotes internos não têm passo de compilação: cada um exporta os arquivos `.ts` pelo campo `exports`. Só a imagem da API usa um bundle.
- Sem orquestrador de tarefas (Turborepo, Nx) e sem project references do TypeScript.

## Alternativas rejeitadas

- **Um repositório por serviço:** uma mudança de contrato viraria vários pull requests coordenados.
- **npm workspaces:** instalação permissiva, que deixa passar dependência não declarada, erro comum de agente.
- **Turborepo ou Nx desde o início:** cache de tarefas não compensa com dois apps e dois pacotes.
- **Pacotes compilados com project references:** mais um ponto de configuração e uma ordem de build para manter.

## Consequências

- Uma mudança que toca web e API é um único pull request, com um único CI.
- Um erro de tipo num pacote aparece em quem o consome.
- O Node recusa executar TypeScript de dentro de `node_modules`. Hoje funciona porque os pacotes do workspace são links; um deploy que copie pacotes para lá precisa de bundle.
- O CI precisa de dois conjuntos de ferramentas quando o primeiro crate existir.

## Como é conferido

- `pnpm-workspace.yaml` (`apps/*`, `packages/*`, `engineStrict`) e `rust/Cargo.toml` (workspace, ainda sem membros).
- O campo `exports` de cada `package.json` limita o que um pacote enxerga do outro; `pnpm check:deps` confere as dependências declaradas.
- `./scripts/smoke-images.sh`, no CI, constrói as imagens a partir da raiz e confere que sobem.
- O CI ainda não tem job de Rust (`cargo fmt`, `clippy`, `cargo test`): entra com o primeiro crate.
- "Sem orquestrador" e "sem project references": só revisão.

## Quando rever

Se o CI passar de alguns minutos por causa de trabalho repetido, se `pnpm typecheck` passar de um minuto, ou quando houver pacote publicado para fora.

## Em linguagem simples

Todo o código do produto fica num lugar só. Assim, uma mudança que mexe na tela e no servidor é revisada e testada de uma vez. Não há custo extra. O risco é o repositório ficar lento conforme crescer; há ferramentas para isso, que só adotaremos quando a lentidão aparecer.
