# Ágora — instruções para agentes

Este arquivo reúne as convenções técnicas do Ágora. As skills ficam em `.agents/skills/` (edite lá, nunca por `.claude/skills`, que é um link). Antes de alterar uma pasta, leia o `AGENTS.md` dela, se existir: hoje, `apps/web` e `experiments`. Cada `AGENTS.md` tem ao lado um `CLAUDE.md` com só `@AGENTS.md`, porque o Claude Code carrega o `CLAUDE.md`; as instruções ficam no `AGENTS.md`.

O Ágora é um workspace em que pessoas e agents de IA trabalham juntos em Rooms de conversa. O repositório está no começo: `apps/connectors` tem só a fila de upsert, e `rust/`, o Core.

## Comandos

| Tarefa | Comando |
| --- | --- |
| Instalar | `bun install` |
| Subir tudo em desenvolvimento | `bun run dev` |
| Subir e derrubar só Postgres e Valkey (o serviço do compose ainda se chama `redis`; num worktree, antes `bun run worktree:env`, e veja `docs/DEVELOPMENT.md`) | `bun run infra:up` e `bun run infra:down` |
| Teste de um arquivo | `bun run --filter <pacote> test <arquivo>` |
| Lint e formatação de arquivos | `bun run biome check --write <arquivos>` |
| Lint de tudo, como no CI | `bun run lint` |
| Checagem de tipos de um pacote | `bun run --filter <pacote> typecheck` |
| Gerar e aplicar migrations | `bun run db:generate` e `bun run db:migrate` |
| Teste de um crate Rust | `cargo test -p <crate> <nome>` |
| Autor; publicar | `bun run verify:changed`; `bun run publish:pr <branch> <descrição>`, que roda o CI local (`bun run ci:local <PR>`) |
| Um check só, quando o `verify` acusar | `bun run <nome da falha>` (`check:<nome>`, `test:scripts`, `arch:validate`) |

Use Node.js 24. `<pacote>` é o nome no `package.json` (`@agora/api`, `@agora/domain`, `@agora/web`, `@agora/contracts`, `@agora/telemetry`). Os testes precisam de `bun run infra:up`. Rode sempre a variante por arquivo ou por pacote; a suíte inteira fica para o CI.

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
| Revisar o pull request de outro agente | `docs/REVIEW.md` |
| Preparar worktrees, validar o diff e promover a versão | `docs/DEVELOPMENT.md` |
| Saber o nome certo de um conceito do produto | `docs/GLOSSARY.md` |
| Ver que peças existem e quem fala com quem | `architecture/` (LikeC4; confira com `bun run arch:validate`) |
| Sessão do Claude Code na nuvem (o hook já sobe Postgres e Valkey: não rode `bun run infra:up`) | `docs/cloud.md` e `scripts/cloud/` |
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
- **Idioma (ADR-0015, ADR-0018).** Em inglês: código, nomes de arquivos, funções e variáveis, comentários, mensagens de erro e de lint, nomes de teste, saída de scripts, textos de interface, mensagens de commit e títulos de pull request. Em português, com termos técnicos em inglês: issues, descrições de pull request, ADRs, este arquivo, README e demais documentos. Skills, em inglês ou português (ADR-0018).
- **Comentários.** Comente o porquê, a invariante e o que parece erro mas é de propósito, citando a decisão (`// ADR-0010: lock the Room row`). Não comente o que o código já diz nem a história da mudança, e não deixe código desativado em comentário.
- Nada é exportado "para depois": export sem uso falha, também na API pública dos pacotes. O item público nasce no pull request em que ganha o primeiro uso.
- Arquivo de migration já aplicado não muda, nem para traduzir comentário (ADR-0003).
- O servidor de chave-valor é o Valkey 9.1, não o Redis (ADR-0017). O cliente continua `@redis/client` e os nomes `redis` e `REDIS_*` ficam até a renomeação.
- O que o Biome e o CI verificam não é repetido aqui: leia a mensagem do check. A lista dos checks, e do que eles não barram, está no ADR-0015. Nenhuma regra é só aviso; não silencie uma regra nem desligue um teste para o código passar. O caso de teste que falta vai em "O que não foi feito".

## Limites

- **Faça sem perguntar:** ler qualquer arquivo, rodar testes e lint, criar arquivos dentro do escopo da issue.
- **Pergunte antes, salvo quando a issue pedir explicitamente:** mudar schema de banco, adicionar dependência, alterar um contrato em `packages/contracts`, tocar em `rust/`. Mudar uma regra de produto pede pergunta sempre.
- **Não faça:** versionar segredos, commit ou push direto em `development` ou na `main`, alterar um teste para fazê-lo passar, publicar ou implantar qualquer coisa.

## Agent skills

Carregue a skill antes de começar; não adivinhe o padrão. Quando usar cada uma está em `.agents/skills/README.md`.

- **Do Ágora:** `arquitetura` (onde o código mora, quem importa quem) e `testes` (antes de qualquer código ou teste, e ao corrigir bug).
- **Instaladas** (`skills-lock.json`), de Matt Pocock: da ideia à issue, `grill-with-docs` → `to-spec` → `to-tickets`; e `diagnosing-bugs`, `retro`, `prototype`, `research`, `wayfinder`, `writing-for-agents`. Dos fornecedores: `temporal-developer`, `shadcn`, `likec4-dsl`, `qdrant-advisor`; a documentação de cada biblioteca está em `docs/LIBRARIES.md`.
- **O que elas leem:** issues em `docs/agents/issue-tracker.md`, rótulos em `docs/agents/triage-labels.md`, glossário e ADRs em `docs/agents/domain.md`. Onde divergem das skills, valem esses arquivos.

## Pronto significa

- Autor: `bun run verify:changed` passa; CI: o status `local-ci` está verde no commit final (`docs/DEVELOPMENT.md`).
- Cada critério de aceite da issue foi conferido, um a um.
- O teste novo falha sem a mudança e passa com ela.
- Nenhum arquivo gerado ou copiado de terceiros foi editado à mão (`packages/domain/migrations/meta`, `apps/web/src/components/ui`, as skills de `skills-lock.json`, que só mudam por `npx skills update`).

## Commits e pull requests

- **Branches (ADR-0016).** Todo trabalho sai de `development` (a branch padrão) numa branch curta: `feat/<issue>-<slug>`, `fix/…`, `chore/…`, `docs/…` ou `spike/…`. Ele volta para `development` por pull request. A `main` só recebe de `development`, por pull request de promoção, quando um épico fecha ou o fundador decide; a exceção é `hotfix/*`. Nunca abra pull request da `main` para `development` nem para outra branch. A branch é apagada no merge.
- Uma issue por pull request, com `Closes #N` na descrição: a issue fecha quando o pull request entra em `development`. Sem issue (e na promoção): `Sem issue associada: <motivo>`.
- A descrição segue `.github/pull_request_template.md`, com a prova de cada critério de aceite. Antes de abrir, rode `bun run check:pr <arquivo>`, que confere branches, descrição, testes alterados, dependência nova e commits e diz o que falta (regras: `docs/README.md`, "Formato do pull request").
- Commit e título de pull request: `<tipo>: <assunto>`, em inglês, no imperativo, sem ponto final (`fix: reject an empty Room name`).
- O pull request atende aos critérios técnicos de `docs/REVIEW.md` e aos gates de `docs/DEVELOPMENT.md`.
- Só se faz merge com o status `local-ci` verde no commit exato, e só o fundador aprova a `main` (ADR-0087). Os git hooks e a guarda de `scripts/agent-hooks/` recusam o resto; quando recusarem, siga o caminho que a mensagem indica, sem contornar.
