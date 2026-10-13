# Ágora — instruções para agentes

Este arquivo é a fonte única de instruções, para qualquer ferramenta de agente (Claude Code, Codex): nada aqui depende de uma delas. As skills ficam em `.agents/skills/` (edite lá, nunca por `.claude/skills`, que é um link). Antes de alterar uma pasta, leia o `AGENTS.md` dela, se existir: hoje, `apps/web` e `experiments`.

O Ágora é um workspace em que pessoas e agents de IA trabalham juntos em Rooms de conversa. O repositório está no começo: `apps/run-worker`, `apps/connectors` e o código em `rust/` ainda são lugares reservados.

## Comandos

| Tarefa | Comando |
| --- | --- |
| Instalar | `pnpm install` |
| Subir tudo em desenvolvimento | `pnpm dev` |
| Subir e derrubar só Postgres e Valkey (o serviço do compose ainda se chama `redis`) | `pnpm infra:up` e `pnpm infra:down` |
| Teste de um arquivo | `pnpm --filter <pacote> test <arquivo>` |
| Lint e formatação de arquivos | `pnpm biome check --write <arquivos>` |
| Lint de tudo, como no CI | `pnpm lint` |
| Checagem de tipos de um pacote | `pnpm --filter <pacote> typecheck` |
| Gerar e aplicar migrations | `pnpm db:generate` e `pnpm db:migrate` |
| Teste de um crate Rust | `cargo test -p <crate> <nome>` |
| Tudo o que o CI roda, menos as imagens e o modelo de arquitetura | `pnpm verify` |
| Um check só, quando o `verify` acusar | o nome que aparece na falha (`pnpm check:<nome>`, `pnpm test:scripts`, `pnpm arch:validate`) |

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
| Revisar o pull request de outro agente | `docs/REVIEW.md` |
| Repartir o trabalho entre agentes, pedir a revisão e limpar no fim | `docs/ORCHESTRATION.md` |
| Saber o nome certo de um conceito do produto | `docs/GLOSSARY.md` |
| Ver que peças existem e quem fala com quem | `architecture/` (LikeC4; confira com `pnpm arch:validate`) |
| Sessão do Claude Code na nuvem (lá o hook já sobe Postgres e Valkey: não rode `pnpm infra:up`) | `docs/cloud.md` e `scripts/cloud/` |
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
- **Idioma (ADR-0015).** Em inglês: código, nomes de arquivos, funções e variáveis, comentários, mensagens de erro e de lint, nomes de teste, saída de scripts, textos de interface, mensagens de commit e títulos de pull request. Em português, com termos técnicos em inglês: issues, descrições de pull request, ADRs, skills, este arquivo, README e demais documentos.
- **Comentários.** Comente o porquê, a invariante e o que parece erro mas é de propósito, citando a decisão (`// ADR-0010: lock the Room row`). Não comente o que o código já diz nem a história da mudança, e não deixe código desativado em comentário.
- Nada é exportado "para depois": export sem uso falha, também na API pública dos pacotes. O item público nasce no pull request em que ganha o primeiro uso.
- Arquivo de migration já aplicado não muda, nem para traduzir comentário (ADR-0003).
- O servidor de chave-valor é o Valkey 9.1, não o Redis (ADR-0017). O cliente continua `@redis/client` e os nomes `redis` e `REDIS_*` ficam até a renomeação.
- O que o Biome e o CI verificam não é repetido aqui: leia a mensagem do check. A lista dos checks, e do que eles não barram, está no ADR-0015. Nenhuma regra é só aviso; não silencie uma regra nem desligue um teste para o código passar. O caso de teste que falta vai em "O que não foi feito".

## Limites

- **Faça sem perguntar:** ler qualquer arquivo, rodar testes e lint, criar arquivos dentro do escopo da issue.
- **Pergunte antes, salvo quando a issue pedir explicitamente:** mudar schema de banco, adicionar dependência, alterar um contrato em `packages/contracts`, tocar em `rust/`. Mudar uma regra de produto pede pergunta sempre.
- **Não faça:** versionar segredos, commit ou push direto em `development` ou na `main`, alterar um teste para fazê-lo passar, publicar ou implantar qualquer coisa.

## Skills

Carregue a skill antes de começar; não adivinhe o padrão.

- `arquitetura` — ao criar ou mover módulo, rota, caso de uso, repositório, tabela ou workflow, e ao decidir onde um arquivo mora.
- `testes` — antes de escrever código de produção ou qualquer teste, ao corrigir um bug e diante de um teste instável.
- Do fornecedor, copiadas e travadas (`.agents/skills/vendor.lock.json`, ADR-0018): `temporal-developer` — determinismo, versionamento e replay de workflows; onde colocar e como nomear vem de `arquitetura`. `shadcn` — ao adicionar ou compor componentes de `apps/web`. `likec4-dsl` — ao editar arquivos `.c4` em `architecture/`.

## Documentação das bibliotecas

O que você lembra destas APIs pode ser de outra versão; as versões em uso estão nos `package.json`. Antes de usar uma API de que não tem certeza, leia a página oficial pelo índice abaixo (`llms.txt` lista as páginas). ADR e skill nossa vencem a documentação e a skill do fornecedor: se divergirem, siga a nossa e diga isso no pull request.
- Backend e Library: Hono **4**, não 5 https://hono.dev/llms.txt · Zod 4 https://zod.dev/llms.txt · Drizzle **0.45**, não a 1.0 dos guias "v1", e migrations só pelo nosso aplicador https://orm.drizzle.team/llms.txt · Postgres 18 https://www.postgresql.org/docs/18/ · Node 24 `https://nodejs.org/docs/latest-v24.x/api/<módulo>.md` · Temporal https://docs.temporal.io/llms.txt (página + `.md`; skill `temporal-developer`) · pi https://github.com/earendil-works/pi (`packages/agent/README.md`, `packages/ai/README.md`) · OpenAI https://developers.openai.com/api/llms.txt · WorkOS https://workos.com/docs/llms.txt · OpenTelemetry https://opentelemetry.io/llms.txt · Qdrant https://qdrant.tech/llms.txt · Notion https://developers.notion.com/llms.txt · Google Drive: página de https://developers.google.com/workspace/drive/api + `.md.txt`
- Web e ferramentas: React 19 https://react.dev/llms.txt · Vite 8 https://vite.dev/llms.txt · Tailwind 4 https://tailwindcss.com/docs · shadcn https://ui.shadcn.com/llms.txt (skill `shadcn`) · Radix `https://www.radix-ui.com/primitives/docs/components/<nome>.md` · Vitest 5 https://vitest.dev/llms.txt · Biome 2 `pnpm biome explain <regra>` · LikeC4 https://likec4.dev/llms.txt (skill `likec4-dsl`) · GitHub Actions https://docs.github.com/llms.txt · Docker https://docs.docker.com/llms.txt

## Pronto significa

- `pnpm verify` passa.
- Cada critério de aceite da issue foi conferido, um a um.
- O teste novo falha sem a mudança e passa com ela.
- Nenhum arquivo gerado ou copiado de terceiros foi editado à mão (`packages/domain/migrations/meta`, `apps/web/src/components/ui`, as skills de fornecedor travadas em `.agents/skills/`).
- Você desfez o que abriu e não tocou no que não abriu (lista em `docs/ORCHESTRATION.md`, seção "Limpeza"); a resposta final diz o que foi limpo e o que ficou.

## Commits e pull requests

- **Branches (ADR-0016).** Todo trabalho sai de `development` (a branch padrão) numa branch curta: `feat/<issue>-<slug>`, `fix/…`, `chore/…`, `docs/…` ou `spike/…`. Ele volta para `development` por pull request. A `main` só recebe de `development`, por pull request de promoção, quando um épico fecha ou o fundador decide; a exceção é `hotfix/*`. Nunca abra pull request da `main` para `development` nem para outra branch. A branch é apagada no merge.
- Uma issue por pull request, com `Closes #N` na descrição: a issue fecha quando o pull request entra em `development`. Sem issue (e na promoção): `Sem issue associada: <motivo>`.
- A descrição segue `.github/pull_request_template.md`, com a prova de cada critério de aceite. Antes de abrir, rode `pnpm check:pr <arquivo>`: ele confere branches, descrição, testes alterados, dependência nova e commits, e a mensagem diz o que falta (regras em `docs/README.md`, seção "Formato do pull request").
- Commit e título de pull request: `<tipo>: <assunto>`, em inglês, no imperativo, sem ponto final (`fix: reject an empty Room name`).
- Todo pull request de agente passa pela revisão independente de outro agente, em contexto limpo e de outro modelo que o autor, antes de ir ao fundador. Quem escreveu não revisa. O como está em `docs/ORCHESTRATION.md`.
- Só se faz merge com a verificação verde. Não há trava automática (o plano do GitHub não permite): a regra é esta linha.
