# Ágora — instruções para agentes

Este arquivo é a fonte única de instruções. `CLAUDE.md` só o importa. As skills ficam em `.agents/skills/` (edite lá, nunca por `.claude/skills`, que é um link). Antes de alterar um pacote, leia o `AGENTS.md` dele, se existir.

O Ágora é um workspace em que pessoas e agents de IA trabalham juntos em Rooms de conversa. O repositório ainda está no começo: se um comando ou uma pasta citados aqui não existirem, a issue "Subir o esqueleto do projeto" ainda não foi entregue.

## Comandos

| Tarefa | Comando |
| --- | --- |
| Instalar | `pnpm install` |
| Subir tudo em desenvolvimento | `pnpm dev` |
| Subir e derrubar só Postgres e Redis | `pnpm infra:up` e `pnpm infra:down` |
| Teste de um arquivo | `pnpm --filter <pacote> test <arquivo>` |
| Testes dos scripts de `scripts/` | `pnpm test:scripts` |
| Lint e formatação de arquivos | `pnpm biome check --write <arquivos>` |
| Checagem de tipos de um pacote | `pnpm --filter <pacote> typecheck` |
| Fronteiras entre pacotes | `pnpm check:deps` |
| Gerar e aplicar migrations | `pnpm db:generate` e `pnpm db:migrate` |
| Teste de um crate Rust | `cargo test -p <crate> <nome>` |
| Tudo o que o CI roda, menos as imagens | `pnpm verify` |
| O que o CI roda para as imagens de contêiner | `./scripts/smoke-images.sh` |

Use Node.js 24. Rode sempre a variante por arquivo ou por pacote; a suíte inteira fica para o fim.

## Mapa

| Quero… | Fica em |
| --- | --- |
| Regra de negócio, caso de uso, repositório, política de acesso | `packages/domain/src/modules/<módulo>` |
| Formato de requisição, resposta ou evento | `packages/contracts` |
| Rota HTTP ou SSE | `apps/api` |
| Workflow ou activity do Temporal | `apps/run-worker` |
| Tela ou componente | `apps/web` |
| Sincronização de fontes externas | `apps/connectors` |
| Núcleo de dados e cofre de credenciais | `rust/` |

## Regras que valem sempre

- A issue é a fonte da verdade do trabalho. Se ela estiver incompleta ou errada, corrija a issue antes do código.
- Toda consulta ao banco é limitada ao workspace de quem pede. Um teste com dois workspaces prova o isolamento.
- Só `appendEvent` grava no log de eventos de uma Room, e eventos não são alterados nem apagados.
- Permissão é decidida no módulo `policy`, por funções `canX`. Rota e caso de uso não decidem por conta própria.
- Quem não pode ver um recurso recebe 404, para não revelar que ele existe.
- Cada serviço é dono do seu banco. Nenhum serviço lê ou grava nas tabelas de outro; eles conversam por HTTP.
- Bibliotecas de terceiros que podem ser trocadas (modelos, login, email, loop de agents) ficam atrás de uma interface nossa. Só a implementação importa o pacote.
- O conteúdo das mensagens das Rooms não vai para logs nem para a telemetria.
- Textos de interface em inglês. Issues, skills e documentação em português, com termos técnicos em inglês.
- O que o Biome e o CI verificam não é repetido aqui: leia a mensagem do check.

## Limites

- **Faça sem perguntar:** ler qualquer arquivo, rodar testes e lint, criar arquivos dentro do escopo da issue.
- **Pergunte antes:** mudar schema de banco, adicionar dependência, alterar um contrato em `packages/contracts`, mudar uma regra de produto, tocar em `rust/`.
- **Não faça:** versionar segredos, commit direto na `main`, alterar um teste para fazê-lo passar, publicar ou implantar qualquer coisa.

## Skills

Carregue a skill antes de começar; não adivinhe o padrão.

- `arquitetura` — ao criar ou mover módulo, rota, caso de uso, repositório, tabela ou workflow, e ao decidir onde um arquivo mora.
- `testes` — antes de escrever código de produção ou qualquer teste, ao corrigir um bug e diante de um teste instável.

## Pronto significa

- `pnpm verify` passa.
- Cada critério de aceite da issue foi conferido, um a um.
- O teste novo falha sem a mudança e passa com ela.
- Nenhum arquivo gerado foi editado à mão.

## Commits e pull requests

- Uma issue por pull request, com `Closes #N` na descrição.
- Descrição com o que muda, por quê e como testar.
- Branch a partir da `main`, com prefixo `feat/`, `fix/` ou `chore/` e o número da issue.
