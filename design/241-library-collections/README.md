# #241 · Library → Collections e o acesso pessoa por pessoa

Telas da [issue #241](https://github.com/try-agora-ai/agora/issues/241), do épico [#2](https://github.com/try-agora-ai/agora/issues/2), no fluxo do pen.dev (ADR-0028), como as da [#240](../240-library-connections/README.md): arquivos `.pen` feitos pelo editor sem interface (`pen interactive -o`), só com instâncias de `design/spike-pen/agora.lib.pen` e variáveis `$agora:`, revisados pelos PNG no pull request. O fluxo e as armadilhas estão em [`docs/research/pen-dev.md`](../../docs/research/pen-dev.md). O código das telas é a #258.

**O aceite do fundador está pendente** (decisão de 2026-10-17, como na #176): cada tela leva no nome "· pending founder approval", e cada componente novo está marcado como proposta em `design/spike-pen/lib/collections.mjs`. O código não espera o ok.

| Arquivo | Telas |
| --- | --- |
| `collections.pen` | A lista que um Owner vê, com todas as Collections (`Owner view`), e vazia (`No collections`); a lista de um member, só com as dele (`Member view`), e vazia (`Member view · None shared`); remover (`Remove`) e a remoção recusada porque a Collection está em Rooms (`Remove refused`) |
| `editor.pen` | Criar: o começo (`New collection`), com a árvore e o que foi escolhido (`New collection · Picking`), sem nome (`New collection · Name missing`) e sem nenhuma Connection (`New collection · No connections`); editar, com algo que foi apagado na origem (`Edit collection · Deleted at the source`) |
| `access.pen` | A página da Collection com quem tem acesso (`Product docs · Access`), dar acesso (`Give access`), retirar acesso (`Remove access`), só os Owners com acesso (`Board materials · Only Owners`); a página vista por um member (`Member view · Product docs`) e o endereço de uma Collection a que ele não tem acesso (`Member view · Direct link`) |

Os PNG ficam em `png/<tela>.png` (escala 1, 1440 × 900), e os dos componentes novos da biblioteca em `png/components/` (escala 2).

## Estados da issue e onde estão

| Estado pedido | PNG |
| --- | --- |
| Lista de Collections: o Owner vê todas | `library-collections-owner-view-…` |
| Lista de Collections: o member vê as suas | `library-collections-member-view-…` |
| Lista vazia | `library-collections-no-collections-…` (Owner), `library-collections-member-view-none-shared-…` (member) |
| Criar e editar: o nome | `library-collections-new-collection-…`, `library-collections-new-collection-name-missing-…` |
| O seletor em árvore pelas Connections do workspace, com página, base de dados, pasta e a Connection inteira | `library-collections-new-collection-picking-…` (Notion aberto até as páginas e bases de dados de uma página; Google Drive aberto, com a pasta `Product specs` escolhida e outra pasta e um shared drive não; Files inteiro) e `library-collections-new-collection-…` (as três Connections fechadas) |
| O que está selecionado | A coluna "Selected" de `library-collections-new-collection-picking-…` e da edição, com tudo o que está marcado na árvore; vazia em `library-collections-new-collection-…` |
| Nó que sumiu da origem | `library-collections-edit-collection-deleted-at-the-source-…` |
| Acesso: adicionar pessoa do workspace | `library-collections-give-access-…` |
| Acesso: lista de quem tem acesso | `library-collections-product-docs-access-…`, `library-collections-board-materials-only-owners-…` |
| Acesso: retirar | `library-collections-remove-access-…` |
| Remover: confirmação | `library-collections-remove-…` |
| Remover: recusada porque a Collection está em N Rooms | `library-collections-remove-refused-…` |

Todos os nomes terminam em `-pending-founder-approval.png`.

## Como refazer

```console
$ node design/spike-pen/build-lib.mjs                          # a biblioteca, se mudou
$ node design/241-library-collections/build.mjs                # todas as telas, os PNG e os componentes
$ node design/241-library-collections/build.mjs editor         # um arquivo só
$ node design/spike-pen/check-pen.mjs design/241-library-collections/*.pen
```

Cada `.pen` tem o seu módulo (`collections.mjs`, `editor.mjs`, `access.mjs`), com a página da Library em `page.mjs`; `export.mjs` desenha e exporta, e `build.mjs` só escolhe os alvos. O gerador escreve cada `.pen` do zero (só com o import `agora`) e manda os comandos `execute` ao editor sem interface; cada execução gera ids novos. A saída de cada sessão fica em `logs/<arquivo>.txt` (sem nenhuma linha `problem`) e a do check em `logs/check.txt`.

## Decisões do desenho (recomendações, à espera do aceite)

1. **Collections entra na navegação da Library**, entre Agents e Connections, como a #240 previu. Um member vê "Agents" e "Collections"; "Connections" continua só do Owner. As telas da #240 não foram refeitas e mostram os dois itens de antes: o código (#257, #258) usa a lista com os três.
2. **A lista diz de onde vem, quem tem acesso e em quantas Rooms está.** Para o Owner: "From Notion, Google Drive and Files · 5 items", "4 people have access" (ou "Only Owners have access") e "In 2 Rooms" (ou "Not in any Room"), com o menu da linha (Edit, Remove). Para o member: de onde vem e quem deu o acesso, sem o número de Rooms, que contaria Rooms de que ele não é membro.
3. **Criar e editar é uma página, não um diálogo**: a árvore e o que foi escolhido precisam de altura. À esquerda, a árvore com as Connections do workspace na raiz; escolher a raiz leva a Connection inteira ("Whole Connection"), e abrir mostra o que ela tem (no Notion, páginas e bases de dados; no Drive, pastas e shared drives; em Files, os arquivos). As telas mostram as três formas: páginas e uma base de dados do Notion, uma pasta do Drive (`Product specs`, ao lado da pasta `Board` e do shared drive `Marketing` que a #240 sincroniza) e Files inteiro. Escolher um nó leva tudo o que está embaixo dele, também o que for criado depois (#2: seleção dinâmica). A árvore usa `Library / Sync option` da #240 e recua 16 px por nível (a escala de espaçamento não tem o passo de 56 px que os 24 px da #240 pediriam no segundo nível). À direita, "Selected" lista o que foi escolhido, com o caminho e um "x" para tirar.
4. **Sem busca no seletor**: a busca por título está fora do escopo (#241, "Fora do escopo"; #2, "Busca por títulos fora da Demonstração").
5. **O que sumiu da origem continua na lista, marcado.** Uma página apagada no Notion depois de escolhida aparece em "Selected" com o badge "Deleted in Notion", e o aviso diz que os agents não a encontram mais e que o Owner pode tirá-la ou escolher o que a substituiu. Ela não aparece na árvore, que mostra só o que existe na origem. O código decide quando o item marcado some sozinho; o desenho não presume.
6. **Acesso na página da Collection, aba "Access".** A lista começa pelos Owners, com o badge "Owner" e "Owners always have access", sem ação; cada member tem quem deu o acesso, quando, e "Remove". "Give access" abre um diálogo Form, Medium, com as pessoas do workspace e caixas de seleção; quem já tem acesso aparece marcado e apagado ("Has access"), e Owners e convites pendentes não aparecem. A aba "Content" mostra o que a Collection escolhe, só leitura.
7. **O que o acesso dá, nas palavras da tela**: "People with access can use Product docs and link it to the Rooms they admin" (#2: o admin da Room só vincula Collections a que tem grant). O que acontece com os membros de uma Room que perdem o acesso (a suspensão) é do épico 3 e não foi escrito nas telas.
8. **Remover pede confirmação, e uma Collection em Rooms é recusada.** O diálogo Alert diz que ninguém mais a usa e que o que ela escolheu continua nas Connections. Quando a API recusa porque a Collection está em Rooms, o mesmo diálogo, em `State=Submit error`, diz quantas são e lista cada uma com o admin dela, para o Owner saber onde tirá-la; o botão de remover sai e "Cancel" vira "Close".
9. **Member num endereço sem acesso**: "Page not found", sem revelar que a Collection existe (AGENTS.md: 404 para quem não pode ver).

## Componentes novos (proposta)

Entraram num módulo novo, `design/spike-pen/lib/collections.mjs`, da área `Collections` (que já estava na lista de áreas de `docs/DESIGN.md`), abaixo de todos os outros na biblioteca, sem mudar nem mover nenhum componente existente:

| Componente | Variantes (ids) | Para quê |
| --- | --- | --- |
| `Collections / Collection row` | `View=Owner\|Member` (`collection-row-owner`, `-member`) | Uma Collection da lista: ícone, nome (`-name`), de onde vem (`-meta`), quem tem acesso ou quem deu o acesso (`-access-text`), as Rooms (`-rooms-text`, só Owner) e o menu da linha (só Owner) |
| `Collections / Selected item` | `State=Default\|Missing` (`selected-item-default`, `-missing`) | O que a Collection escolhe: ícone do tipo (`-icon`), nome (`-name`), caminho (`-path`) e o "x" para tirar (`-remove`, desligado na página da Collection). Missing é o que foi apagado na origem, com o badge |
| `Collections / Access row` | `Kind=Person\|Owner` (`access-row-person`, `-owner`) | Quem tem acesso: avatar, nome, email (`-meta`), quem deu e quando (`-detail`) e "Remove"; o Owner tem o badge e nenhuma ação |
| `Collections / Person option` | `State=Unchecked\|Checked\|Has access` (`person-option-unchecked`, …) | Uma pessoa do workspace no diálogo "Give access": caixa, avatar, nome e email; Has access é quem já tem, marcado e apagado |

## Limites conhecidos

- As telas são de 1440 × 900; nenhuma largura estreita foi desenhada.
- Tipografia e larguras são literais, como na biblioteca (o check não as cobre).
- O fundo escurecido é `color/foreground` com opacidade 0,5, como nos diálogos da #178 e da #240.
- Sem estado de carregamento da lista, da árvore nem do diálogo de acesso: o código mostra um `Skeleton` da altura de uma linha.
- A árvore não mostra o estado de sincronização de cada Connection, nem o que fazer com uma Connection que precisa reconectar: ela lista o que já foi sincronizado.
- Renomear a Collection é o mesmo campo "Name" de editar; não há tela à parte.
- A remoção recusada lista duas Rooms; com muitas, o código corta a lista e diz quantas faltam.
- Os checks de desenho (`check-pen.mjs`, `bun run test:scripts`) conferem tokens, referências e a exportação, não as regras do produto. Quatro estados têm guarda própria em `scripts/design-generators.test.mjs`, que roda os comandos do gerador num pen.dev em memória e confere os nós desenhados, e os do `.pen` versionado: a remoção recusada nomeia as Rooms; a árvore tem uma pasta do Drive escolhida e uma Connection inteira; "Selected" lista o que está marcado na árvore, na criação e na edição; e a edição lista, marcado, o que foi apagado na origem, que não aparece na árvore. Que um member não veja "Connections" nem o número de Rooms só se confere nos PNG.

## Implementado

As capturas do app (#258) ficam em `implemented/`, 1440 × 900, ao lado dos PNG do desenho, como pede o ADR-0028. Vêm do app rodando de verdade (`apps/api` e `apps/web` em desenvolvimento, com `DEV_SIGN_IN=true` e os dados de exemplo), entrando como a Owner Ana Lima, como o member Bruno Costa, como o member Davi Rocha (Globex, sem Collection) e como a Owner Carla Dias (Globex, sem Connection). O Core rodou da imagem de `rust/crates/core/Dockerfile`, com as três Connections e as páginas, pastas e arquivos criados pela API dele; seis pessoas foram acrescentadas ao Acme no banco descartável da captura, e as Collections e os acessos, pela API do app. A remoção recusada veio depois da #248 em `development`, num banco descartável novo: "Product docs" ligada a Weekly sync e Launch plan pela API do app, que recusou a remoção com `roomCount: 2`.


A `implemented/library-collections-owner-view.png` foi refeita na #285, quando a lista passou a mostrar quem tem acesso e "In N Rooms" pelo próprio `GET /collections`: API e web desta branch num banco descartável, entrando como a Owner Carla Dias (Acme), com as Collections, os acessos e os vínculos às Rooms feitos pelos casos de uso, as três Connections gravadas direto no banco descartável (o cofre e o OAuth não rodaram) e o Core simulado na borda da rede, só com os data sources e os nós escolhidos.

| Captura | PNG do desenho | Componente → código |
| --- | --- | --- |
| `implemented/library-collections-owner-view.png` | `png/library-collections-owner-view-…` | `Collections / Collection row` (View=Owner) → `collection-row.tsx`; `collection-list.tsx` |
| `implemented/library-collections-no-collections.png` | `png/library-collections-no-collections-…` | `collection-list.tsx` |
| `implemented/library-collections-member-view.png` | `png/library-collections-member-view-…` | `Collections / Collection row` (View=Member) → `collection-row.tsx` |
| `implemented/library-collections-member-view-none-shared.png` | `png/library-collections-member-view-none-shared-…` | `collection-list.tsx` |
| `implemented/library-collections-remove.png` | `png/library-collections-remove-…` | `remove-dialog.tsx`, sobre o `confirm-dialog.tsx` (#483) |
| `implemented/library-collections-remove-refused.png` | `png/library-collections-remove-refused-…` (sem a lista das Rooms) | `remove-dialog.tsx`, sobre o `confirm-dialog.tsx` (#483) |
| `implemented/library-collections-new-collection.png` | `png/library-collections-new-collection-…` | `Library / Sync option` → `sync-option.tsx`; `collection-editor.tsx` |
| `implemented/library-collections-new-collection-picking.png` | `png/library-collections-new-collection-picking-…` | `Collections / Selected item` → `selected-item.tsx` |
| `implemented/library-collections-new-collection-name-missing.png` | `png/library-collections-new-collection-name-missing-…` | `collection-editor.tsx` |
| `implemented/library-collections-new-collection-no-connections.png` | `png/library-collections-new-collection-no-connections-…` | `collection-editor.tsx` |
| `implemented/library-collections-edit-collection.png` | `png/library-collections-edit-collection-deleted-at-the-source-…` (sem o item apagado) | `collection-editor.tsx` |
| `implemented/library-collections-product-docs-access.png` | `png/library-collections-product-docs-access-…` | `Collections / Access row` → `access-row.tsx`; `collection-page.tsx` |
| `implemented/library-collections-give-access.png` | `png/library-collections-give-access-…` | `Collections / Person option` → `person-option.tsx`; `give-access-dialog.tsx` |
| `implemented/library-collections-remove-access.png` | `png/library-collections-remove-access-…` | `confirm-dialog.tsx` |
| `implemented/library-collections-board-materials-only-owners.png` | `png/library-collections-board-materials-only-owners-…` | `collection-page.tsx` |
| `implemented/library-collections-member-view-product-docs.png` | `png/library-collections-member-view-product-docs-…` | `collection-page.tsx` |
| `implemented/library-collections-member-view-direct-link.png` | `png/library-collections-member-view-direct-link-…` | `collection-page.tsx` |

O que a tela ainda não mostra, porque a API de `development` não dá o dado, e onde está a diferença:

- **O número de Rooms** ("In 2 Rooms") na lista e no cabeçalho: o `GET /collections` não diz a quantas Rooms cada Collection está ligada. Na **remoção recusada**, o erro `collection_in_use` da #248 traz só o número (`roomCount`), então a tela diz "is in 2 Rooms" sem a lista das Rooms com o admin de cada uma.
- **"Deleted in Notion"**: nenhuma resposta diz que um item escolhido sumiu da origem.
- **Para o member**: de onde vêm os itens ("From Notion…"), o caminho do item e quem deu o acesso, que vêm de rotas só do Owner (`/library/data-sources`, os grants). O member vê o número de itens e o tipo de cada um.
- A ordem das Connections e das Collections é a da API, não a do desenho.
