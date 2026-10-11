# Ágora — instruções para agentes

Este arquivo é a fonte única de instruções. `CLAUDE.md` só o importa. As skills ficam em `.agents/skills/` (edite lá, nunca por `.claude/skills`, que é um link). Antes de alterar um pacote, leia o `AGENTS.md` dele, se existir.

O Ágora é um workspace em que pessoas e agents de IA trabalham juntos em Rooms de conversa. O repositório está no começo: `apps/run-worker`, `apps/connectors` e o código em `rust/` ainda são lugares reservados.

## Comandos

| Tarefa | Comando |
| --- | --- |
| Instalar | `pnpm install` |
| Subir tudo em desenvolvimento | `pnpm dev` |
| Subir e derrubar só Postgres e Redis | `pnpm infra:up` e `pnpm infra:down` |
| Teste de um arquivo | `pnpm --filter <pacote> test <arquivo>` |
| Testes dos scripts de `scripts/` | `pnpm test:scripts` |
| Lint e formatação de arquivos | `pnpm biome check --write <arquivos>` |
| Lint de tudo, como no CI | `pnpm lint` |
| Checagem de tipos de um pacote | `pnpm --filter <pacote> typecheck` |
| Fronteiras entre pacotes | `pnpm check:deps` |
| Gerar e aplicar migrations | `pnpm db:generate` e `pnpm db:migrate` |
| Teste de um crate Rust | `cargo test -p <crate> <nome>` |
| Modelo de arquitetura (LikeC4) | `pnpm arch:validate` |
| Descrição do pull request, antes de abrir | `pnpm check:pr <arquivo>` |
| Tudo o que o CI roda, menos as imagens e o modelo de arquitetura | `pnpm verify` |
| O que o CI roda para as imagens de contêiner | `./scripts/smoke-images.sh` |

Use Node.js 24. `<pacote>` é o nome no `package.json` (`@agora/api`, `@agora/domain`, `@agora/web`, `@agora/contracts`). Os testes precisam de `pnpm infra:up`. Rode sempre a variante por arquivo ou por pacote; a suíte inteira fica para o fim.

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
| Saber por que uma escolha de engenharia foi feita | `docs/adr/` |
| Saber o nome certo de um conceito do produto | `docs/GLOSSARY.md` |
| Ver que peças existem e quem fala com quem | `architecture/` (LikeC4) |
| Sessão do Claude Code na nuvem (lá o hook já sobe Postgres e Redis: não rode `pnpm infra:up`) | `docs/cloud.md` e `scripts/cloud/` |
| Achar qualquer outro documento | `docs/README.md` |

## Regras que valem sempre

- A issue é a fonte da verdade do trabalho. Se ela estiver incompleta ou errada, corrija a issue antes do código.
- Toda consulta ao banco é limitada ao workspace de quem pede. Um teste com dois workspaces prova o isolamento.
- Só `appendEvent` grava no log da Room, e eventos não são alterados nem apagados.
- Permissão é decidida no módulo `policy`, por funções `canX`. Rota e caso de uso não decidem por conta própria.
- Quem não pode ver um recurso recebe 404, para não revelar que ele existe.
- Cada serviço é dono do seu banco. Nenhum serviço lê ou grava nas tabelas de outro; eles conversam por HTTP.
- Bibliotecas de terceiros que podem ser trocadas (modelos, login, email, loop de agents) ficam atrás de uma interface nossa. Só a implementação importa o pacote.
- O conteúdo das mensagens das Rooms não vai para logs nem para a telemetria.
- ADR aceita em `docs/adr/` vale como regra. Se a tarefa pedir o contrário, pare e proponha mudar a tarefa ou a decisão. Toda decisão de arquitetura nova vira ADR no mesmo pull request.
- Mudou a arquitetura, muda o modelo em `architecture/` no mesmo pull request. A marca `#construindo` ou `#entregue` é atualizada no pull request que entrega a peça.
- Use os termos de `docs/GLOSSARY.md` no código, nos testes e nos textos. Termo novo entra no glossário no mesmo pull request, como proposta, e vale com a aprovação do fundador.
- Id de entidade leva prefixo legível na API, nos endereços e nos logs (`room_…`, `run_…`, `agent_…`, `user_…`); no banco fica sem prefixo, ordenado pelo tempo (ADR-0013).
- Textos de interface em inglês. Issues, skills e documentação em português, com termos técnicos em inglês.
- `apps/web/src/components/ui` é código de terceiros copiado (shadcn/ui): não é editado à mão e fica fora do Biome. Para mudar um componente, gere de novo pelo shadcn ou crie um componente nosso fora dessa pasta.
- O que o Biome e o CI verificam não é repetido aqui: leia a mensagem do check.

## Limites

- **Faça sem perguntar:** ler qualquer arquivo, rodar testes e lint, criar arquivos dentro do escopo da issue.
- **Pergunte antes, salvo quando a issue pedir explicitamente:** mudar schema de banco, adicionar dependência, alterar um contrato em `packages/contracts`, tocar em `rust/`. Mudar uma regra de produto pede pergunta sempre.
- **Não faça:** versionar segredos, commit direto na `main`, alterar um teste para fazê-lo passar, publicar ou implantar qualquer coisa.

## Skills

Carregue a skill antes de começar; não adivinhe o padrão.

- `arquitetura` — ao criar ou mover módulo, rota, caso de uso, repositório, tabela ou workflow, e ao decidir onde um arquivo mora.
- `testes` — antes de escrever código de produção ou qualquer teste, ao corrigir um bug e diante de um teste instável.

## Pronto significa

- `pnpm verify` passa.
- Cada critério de aceite da issue foi conferido, um a um.
- O teste novo falha sem a mudança e passa com ela.
- Nenhum arquivo gerado ou copiado de terceiros foi editado à mão (`packages/domain/migrations/meta`, `apps/web/src/components/ui`).

## Commits e pull requests

- Uma issue por pull request, com `Closes #N` na descrição. Sem issue: `Sem issue associada: <motivo>`.
- A descrição segue `.github/pull_request_template.md`, com a prova de cada critério de aceite. O CI confere o formato.
- Todo pull request de agente passa pela revisão independente de outro agente, em contexto limpo, antes de ir ao fundador. O resultado vai na seção "Revisão independente".
- Só se faz merge com a verificação verde. Não há trava automática: a regra é esta linha.
- Branch a partir da `main`, com prefixo `feat/`, `fix/` ou `chore/` e o número da issue.
