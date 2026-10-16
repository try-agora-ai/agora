# #178 · Library → Agents

Telas da [issue #178](https://github.com/try-agora-ai/agora/issues/178) (proposta B de [`docs/research/prototype-gap.md`](../../docs/research/prototype-gap.md)), no fluxo do pen.dev (ADR-0028), como as da [#21](../21-owner-rooms/README.md) e da [#123](../123-members/README.md): arquivos `.pen` feitos pelo editor sem interface (`pen interactive -o`), só com instâncias de `design/spike-pen/agora.lib.pen` e variáveis `$agora:`, revisados pelos PNG no pull request. O fluxo e as armadilhas estão em [`docs/research/pen-dev.md`](../../docs/research/pen-dev.md).

Library → Agents foi implementada na #16 sem desenho (decisão do fundador de 2026-10-15). Este desenho a cobre, e o código foi ajustado a ele no mesmo pull request. **O aceite do fundador está pendente.**

| Arquivo | Telas |
| --- | --- |
| `catalog.pen` | O catálogo (`Library / Agents / Workspace`), o menu da linha (`Row menu`), a visão de quem não gerencia agents (`Member view`), a aba `Archived`, a busca (`Search`), o vazio de busca (`No matching agents`), o catálogo vazio para quem cria e para quem não cria agents (`No agents yet`, `No agents yet · Member view`) e a aba Archived vazia (`No archived agents`) |
| `profile.pen` | O perfil do agent (`Profile`), sem ações (`Profile · Member view`), arquivado (`Profile · Archived`) e a confirmação de arquivamento: nas Rooms (`Archive · In Rooms`), em nenhuma Room (`Archive · In no Room`), arquivando (`Archive · Archiving`) e falha (`Archive · Failed`) |
| `form.pen` | O formulário: `New agent`, campos faltando (`New agent · Missing fields`), nome já usado (`New agent · Name taken`), criando (`New agent · Creating`), falha (`New agent · Not created`), `Edit agent`, sair com mudanças (`Edit agent · Discard changes`) e restaurar com outro nome (`Restore · Choose a new name`) |

Os PNG ficam em `png/<tela>.png` (escala 1, 1440 × 900), e os dos componentes novos da biblioteca em `png/components/` (escala 2).

## Como refazer

```console
$ node design/spike-pen/build-lib.mjs                    # a biblioteca, se mudou
$ node design/178-agents-library/build.mjs               # todas as telas, os PNG e os componentes
$ node design/178-agents-library/build.mjs catalog       # um arquivo só
$ node design/spike-pen/check-pen.mjs design/178-agents-library/*.pen
```

`build.mjs` escreve cada `.pen` do zero (só com o import `agora`) e manda os comandos `execute` ao editor sem interface; cada execução gera ids novos. A saída de cada sessão fica em `logs/<arquivo>.txt` (sem nenhuma linha `problem`) e a do check em `logs/check.txt`.

## Decisões do desenho (recomendações, à espera do aceite)

1. **Perfil em Sheet, não em página própria** (pergunta 7 de `prototype-gap.md`). O perfil do épico 1 tem quatro fatos (modelo, versão, quem criou, quem editou por último) e duas ações; uma página seria quase vazia e tiraria a pessoa do catálogo. O `docs/DESIGN.md` já põe "Detalhes do agent" em Sheet, 400 de largura. Quando Knowledge, Capabilities e o teste do agent chegarem (outros épicos), o perfil passa a "trabalho longo, em vários passos" e vira página, pela mesma tabela; "About {agent}" na lista de menção deve abrir este Sheet até lá.
2. **Ações na linha e no perfil.** Na aba Workspace, a linha termina no menu "…" (Edit, Archive), o mesmo padrão de Manage → Members e do painel Members; no Archived, termina em "Restore", a única ação, visível em vez de escondida num menu de um item. O perfil repete as ações no rodapé (Archive e Edit; Restore quando arquivado), porque é onde a pessoa está quando decide. Quem não gerencia o agent não vê menu, Restore nem rodapé; a API decide de novo.
3. **Vazio de busca com "Clear search".** O texto diz o que foi buscado ("No agent's name or description has “budget”.") e a ação devolve a lista inteira. "New agent" fica no cabeçalho, sempre à vista para quem pode criar; repeti-lo no vazio sugeriria criar um agent com o nome buscado, o que o formulário não faz.
4. **Agent só do workspace** (resposta do fundador à pergunta 5): o formulário não tem "Only me" nem campo de disponibilidade.
5. **Arquivar diz as Rooms afetadas.** A descrição nomeia as Rooms em que a pessoa está e conta as outras ("It stops answering mentions in launch-plan, research and 2 other Rooms you're not in."), e muda quando o agent não está em nenhuma Room. O texto é o que a #17 (#164) monta a partir de `GET /agents/:agentId/rooms`.

## Componentes novos (proposta)

Entraram no fim de `build-lib.mjs`, sem mudar nem renomear nenhum componente existente:

| Componente | Variantes (ids) | Para quê |
| --- | --- | --- |
| `Agents / Agent catalog row` | `Kind=Workspace\|Archived`, `State=Default\|Active` (`agent-catalog-row-workspace-default`, `-workspace-active`, `-archived-default`) | Um agent do catálogo: avatar (`-avatar`), nome (`-name`) com o `Controls / Badge` "Agent" (`-badge`), descrição (`-description`), modelo (`-model-text`) e, no fim, o menu (`-menu`) ou "Restore" (`-restore`); a tela os desliga para quem não gerencia o agent. Active é a linha com o menu aberto |
| `Agents / Agent profile` | `Kind=Workspace\|Archived` (`agent-profile-workspace`, `-archived`) | O perfil no Sheet: cabeçalho (avatar, nome, badge "Agent", badge "Archived" no arquivado, descrição, fechar), os fatos (`-model-value`, `-version-value`, `-created-value`, `-edited-value`) e o rodapé (`-footer`) com Archive e Edit, ou Restore |

As linhas e o perfil usam o `Agents / Agent badge` da #17 (Kind=Agent, e Kind=Archived no perfil arquivado).

## Limites conhecidos

- O fundo escurecido é `color/foreground` com opacidade 0,5, como nos diálogos; sem sombra, como no resto da biblioteca.
- A lista de modelos aberta não foi desenhada: o código usa o `select` nativo, desenhado como o gatilho de `Controls / Select`, e a lista é a do navegador.
- Tipografia e larguras são literais, como na biblioteca (o check não as cobre).
- Sem estado de carregamento desenhado: o código mostra um `Skeleton` da altura de uma linha.

## Implementado

As capturas do app (`implemented/`, 1440 × 900, `NODE_ENV=development DEV_SIGN_IN=true bun run dev`, entrando como a Owner Ana Lima e, na visão de member, como Bruno Costa; os agents foram criados pela API do app) ficam ao lado dos PNG do desenho, como pede o ADR-0028:

| Captura | PNG do desenho | Componente → código |
| --- | --- | --- |
| `implemented/library-agents-workspace.png` | `png/library-agents-workspace.png` | `Agents / Agent catalog row` → `agent-catalog-row.tsx` |
| `implemented/library-agents-row-menu.png` | `png/library-agents-row-menu.png` | `Overlay / Menu item` → `menu-item.tsx`, `row-menu.tsx` |
| `implemented/library-agents-member-view.png` | `png/library-agents-member-view.png` | `agent-catalog-row.tsx` |
| `implemented/library-agents-archived.png` | `png/library-agents-profile-archived.png` (a aba atrás do perfil) | `agent-list.tsx` |
| `implemented/library-agents-search.png` | `png/library-agents-search.png` | `agent-catalog.tsx` |
| `implemented/library-agents-no-matching-agents.png` | `png/library-agents-no-matching-agents.png` | `agent-list.tsx` |
| `implemented/library-agents-profile.png` | `png/library-agents-profile.png` | `Agents / Agent profile` → `agent-profile.tsx` |
| `implemented/library-agents-profile-member-view.png` | `png/library-agents-profile-member-view.png` | `agent-profile.tsx` |
| `implemented/library-agents-profile-archived.png` | `png/library-agents-profile-archived.png` | `agent-profile.tsx` |
| `implemented/library-agents-archive.png` | `png/library-agents-archive-in-rooms.png` | `confirm-dialog.tsx` |
| `implemented/library-agents-new-agent.png` | `png/library-agents-new-agent.png` | `agent-form-dialog.tsx` |
| `implemented/library-agents-new-agent-missing-fields.png` | `png/library-agents-new-agent-missing-fields.png` | `agent-form-dialog.tsx` |
| `implemented/library-agents-edit-agent.png` | `png/library-agents-edit-agent.png` | `agent-form-dialog.tsx` |
| `implemented/library-agents-edit-agent-discard-changes.png` | `png/library-agents-edit-agent-discard-changes.png` | `confirm-dialog.tsx` |
| [`library-agents-no-agents-yet.png`](https://github.com/try-agora-ai/agora/raw/8c4d7558eb3a302bf1bc0115e175e8b10710d1d4/.pr-assets/185/library-agents-no-agents-yet.png) | `png/library-agents-no-agents-yet.png` | `agent-list.tsx` |
| [`library-agents-no-agents-yet-member-view.png`](https://github.com/try-agora-ai/agora/raw/8c4d7558eb3a302bf1bc0115e175e8b10710d1d4/.pr-assets/185/library-agents-no-agents-yet-member-view.png) | `png/library-agents-no-agents-yet-member-view.png` | `agent-list.tsx` |
| [`library-agents-no-archived-agents.png`](https://github.com/try-agora-ai/agora/raw/8c4d7558eb3a302bf1bc0115e175e8b10710d1d4/.pr-assets/185/library-agents-no-archived-agents.png) | `png/library-agents-no-archived-agents.png` | `agent-list.tsx` |
| [`library-agents-archive-in-no-room.png`](https://github.com/try-agora-ai/agora/raw/8c4d7558eb3a302bf1bc0115e175e8b10710d1d4/.pr-assets/185/library-agents-archive-in-no-room.png) | `png/library-agents-archive-in-no-room.png` | `confirm-dialog.tsx` |
| [`library-agents-archive-archiving.png`](https://github.com/try-agora-ai/agora/raw/8c4d7558eb3a302bf1bc0115e175e8b10710d1d4/.pr-assets/185/library-agents-archive-archiving.png) | `png/library-agents-archive-archiving.png` | `confirm-dialog.tsx` |
| [`library-agents-archive-failed.png`](https://github.com/try-agora-ai/agora/raw/8c4d7558eb3a302bf1bc0115e175e8b10710d1d4/.pr-assets/185/library-agents-archive-failed.png) | `png/library-agents-archive-failed.png` | `confirm-dialog.tsx`, `agent-catalog.tsx` |
| [`library-agents-new-agent-name-taken.png`](https://github.com/try-agora-ai/agora/raw/8c4d7558eb3a302bf1bc0115e175e8b10710d1d4/.pr-assets/185/library-agents-new-agent-name-taken.png) | `png/library-agents-new-agent-name-taken.png` | `agent-form-dialog.tsx` |
| [`library-agents-new-agent-creating.png`](https://github.com/try-agora-ai/agora/raw/8c4d7558eb3a302bf1bc0115e175e8b10710d1d4/.pr-assets/185/library-agents-new-agent-creating.png) | `png/library-agents-new-agent-creating.png` | `agent-form-dialog.tsx` |
| [`library-agents-new-agent-not-created.png`](https://github.com/try-agora-ai/agora/raw/8c4d7558eb3a302bf1bc0115e175e8b10710d1d4/.pr-assets/185/library-agents-new-agent-not-created.png) | `png/library-agents-new-agent-not-created.png` | `agent-form-dialog.tsx` |
| [`library-agents-restore-choose-a-new-name.png`](https://github.com/try-agora-ai/agora/raw/8c4d7558eb3a302bf1bc0115e175e8b10710d1d4/.pr-assets/185/library-agents-restore-choose-a-new-name.png) | `png/library-agents-restore-choose-a-new-name.png` | `restore-name-dialog.tsx` |

As dez últimas estão no commit [`8c4d755`](https://github.com/try-agora-ai/agora/tree/8c4d7558eb3a302bf1bc0115e175e8b10710d1d4/.pr-assets/185) e saem da árvore no commit seguinte, como nos pull requests de design. Os vazios são do workspace Globex do `db:seed`, que não tem agents (Carla Dias, Owner, e Davi Rocha, member). Arquivando, criando e as duas falhas são o app de verdade com a requisição segurada na rede pelo navegador da captura (Playwright) e depois cortada, como numa API fora do ar. "Choose a new name" é real: o agent "Recap" foi criado, arquivado e outro "Recap" criado pela API do app antes de clicar em Restore.

Diferenças conhecidas entre as capturas e o desenho:

- Os nomes das Rooms, das pessoas e das versões nas capturas são os dados de exemplo do `db:seed` e os agents criados para a captura, não os do desenho; por isso a confirmação de arquivamento nomeia "Launch plan and Weekly sync" sem "other Rooms you're not in".
- O fechar do perfil aparece com o anel de foco: o Sheet põe o foco nele ao abrir, como manda o `docs/DESIGN.md` ("Foco e teclado"). Pelo mesmo motivo, o Cancel de "Archive · In no Room" aparece com o anel; na aba Archived vazia, o anel é do clique da captura na aba.
- "Choose a new name" restaura "Recap", não "Atlas": arquivar o Atlas do seed para a captura o deixaria marcado Archived nas Rooms de exemplo.
