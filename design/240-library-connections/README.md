# #240 · Library → Connections e Files

Telas da [issue #240](https://github.com/try-agora-ai/agora/issues/240), do épico [#2](https://github.com/try-agora-ai/agora/issues/2), no fluxo do pen.dev (ADR-0028), como as da [#178](../178-agents-library/README.md): arquivos `.pen` feitos pelo editor sem interface (`pen interactive -o`), só com instâncias de `design/spike-pen/agora.lib.pen` e variáveis `$agora:`, revisados pelos PNG no pull request. O fluxo e as armadilhas estão em [`docs/research/pen-dev.md`](../../docs/research/pen-dev.md). O código das telas é a #257; Collections, a #241.

**O aceite do fundador está pendente** (decisão de 2026-10-17, como na #176): cada tela leva no nome "· pending founder approval", e cada componente novo está marcado como proposta em `design/spike-pen/lib/library.mjs`. O código não espera o ok.

| Arquivo | Telas |
| --- | --- |
| `connections.pen` | A lista vazia (`No connections`) e com Notion, Google Drive e Files (`Connected`); conectar (`Connect Notion`, `Connect Google Drive`); a volta do provedor (`Back from Notion · Connecting`); a autorização negada (`Not authorized`) e expirada (`Expired`); escolher o que sincronizar (`Choose Notion pages`, `Choose Google Drive folders`); a lista com uma Connection que precisa reconectar e outra com erro (`Needs reconnecting`); a visão de um member (`Member view`) e o endereço de uma Connection aberto por ele (`Member view · Direct link`) |
| `status.pen` | A página da Connection do Notion: sincronizando (`Notion · Syncing`), sincronizada (`Notion · Synced`), com erro (`Notion · Sync error`), precisando reconectar (`Notion · Needs reconnecting`), a confirmação antes de reconectar (`Reconnect Notion`) e a reconexão recusada por ser de outro workspace do Notion (`Reconnect refused`) |
| `files.pen` | A Connection Files: sem arquivos (`No files`), arrastando (`Dragging`), enviando (`Uploading`), na fila, indexado, indexado e cortado e falhou (`Uploaded`), acima de 50 MB (`Over 50 MB`) e tipo não suportado (`Unsupported type`) |

Os PNG ficam em `png/<tela>.png` (escala 1, 1440 × 900), e os dos componentes novos da biblioteca em `png/components/` (escala 2). As capturas do app que implementa as telas (#257) ficam em `app/<tela>.png`, com o nome do PNG sem o sufixo "pending founder approval". A #298 refez as dos estados que ganharam dados (cortados e ignorados, filhos das raízes, quem enviou, desde quando reconectar, conta recusada e a porcentagem do envio) e acrescentou a página do Google Drive com os ignorados (`app/library-connections-google-drive-skipped.png` e `…-skipped-all.png`, depois de "Show all"), que o desenho não tem à parte.

## Estados da issue e onde estão

| Estado pedido | PNG |
| --- | --- |
| Lista de Connections vazia | `library-connections-no-connections-…` |
| Lista com Notion, Drive e Files, cada uma com "Connected by X on …" | `library-connections-connected-…` |
| Conectar o Notion e o Drive, com a recomendação de conta dedicada | `library-connections-connect-notion-…`, `library-connections-connect-google-drive-…` |
| Voltando do provedor (conectando) | `library-connections-back-from-notion-connecting-…` |
| Autorização negada ou expirada | `library-connections-not-authorized-…`, `library-connections-expired-…` |
| Escolher o que sincronizar (no Notion, páginas e bases de dados) | `library-connections-choose-notion-pages-…`, `library-connections-choose-google-drive-folders-…` |
| Sincronizando | `library-connections-notion-syncing-…` (e o Drive em `library-connections-connected-…`) |
| Sincronizado com a contagem | `library-connections-notion-synced-…` |
| Com erro | `library-connections-notion-sync-error-…` (e o Drive em `library-connections-needs-reconnecting-…`) |
| Documentos cortados pelo teto e ignorados (tipo ou tamanho), com a contagem | `library-connections-notion-synced-…` (as duas listas e os contadores; entre os ignorados, um pelo tipo e o PDF de 64 MB pelo tamanho) |
| "Needs reconnecting", com "Reconnect" | `library-connections-needs-reconnecting-…`, `library-connections-notion-needs-reconnecting-…`, `library-connections-reconnect-notion-…` |
| Reconexão recusada (conta de outro workspace do Notion) | `library-connections-reconnect-refused-…` |
| Files: enviar e arrastar | `library-files-no-files-…`, `library-files-uploading-…`, `library-files-dragging-…` |
| Files: acima de 50 MB e tipo não suportado | `library-files-over-50-mb-…`, `library-files-unsupported-type-…` |
| Files: na fila, indexado, indexado e cortado, falhou com o motivo | `library-files-uploaded-…` |
| Visão de um member (sem acesso a Connections) | `library-connections-member-view-…`, `library-connections-member-view-direct-link-…` |

Todos os nomes terminam em `-pending-founder-approval.png`.

## Como refazer

```console
$ node design/spike-pen/build-lib.mjs                          # a biblioteca, se mudou
$ node design/240-library-connections/build.mjs                # todas as telas, os PNG e os componentes
$ node design/240-library-connections/build.mjs status         # um arquivo só
$ node design/spike-pen/check-pen.mjs design/240-library-connections/*.pen
```

`build.mjs` escreve cada `.pen` do zero (só com o import `agora`) e manda os comandos `execute` ao editor sem interface; cada execução gera ids novos. A saída de cada sessão fica em `logs/<arquivo>.txt` (sem nenhuma linha `problem`) e a do check em `logs/check.txt`.

## A jornada do OAuth (como a Dust faz)

1. **Connect.** Na lista, cada provedor tem a sua linha, conectado ou não; a lista vazia são as três linhas com "Connect" (Files tem "Upload files"). "Connect" abre um diálogo Form, Small, que diz com que acesso o Agora lê ("with the access of the account you sign in with, for the whole workspace"), recomenda a conta dedicada (`Feedback / Notice`, Info: "Use a dedicated account, like agora-admin@acme.com, not your own…") e diz o que vem depois. A ação principal nomeia o destino: "Continue to Notion", "Continue to Google".
2. **Retorno do provedor.** A página volta com a linha em `State=Connecting` ("Back from Notion. Finishing the connection…") enquanto a API confere o `state` de uso único e troca o código pelos tokens; em seguida abre o diálogo de escolha.
3. **Negada ou expirada.** Nada é conectado e a lista mostra um `Feedback / Notice`, Error, acima das linhas, com o que fazer: conectar de novo. "Expired" cobre o `state` vencido ou já usado (contra CSRF), sem explicar o mecanismo.
4. **Escolher o que sincronizar.** Diálogo Form, Medium (lista com busca): a árvore de raízes com caixas de seleção (`Library / Sync option`), páginas e bases de dados no Notion, pastas e shared drives no Drive. Escolher uma raiz leva tudo o que está embaixo dela, também o que for criado depois: a seleção é dinâmica (#2). O rodapé diz quantas foram escolhidas e lembra que só aparece o que a conta conectada enxerga.
5. **"Connected by X on …".** Toda Connection conectada diz quem a conectou, quando e com que conta do provedor ("Connected by Ana Lima on Oct 3, 2026 · agora-admin@acme.com"), na lista e na página dela.
6. **"Needs reconnecting".** Quando a credencial deixa de valer, a linha e a página mostram o badge e "Reconnect". O aviso diz que o que já foi sincronizado continua buscável e que nada novo entra até um Owner reconectar. "Reconnect" abre o mesmo diálogo, que pede uma conta do mesmo workspace do Notion; uma conta de outro workspace é recusada, e a Connection fica como estava (`Reconnect refused`).

## Decisões do desenho (recomendações, à espera do aceite)

1. **Library ganha navegação própria na sidebar.** A área Library passa a listar as suas páginas, "Agents" e "Connections", acima das Rooms (que continuam ali, como na #178). Collections (#241) entra nessa lista. Para um member, só "Agents" aparece. O desenho troca o conteúdo da `Navigation / AppSidebar` (Area=Library) pela lista nova; a variante da biblioteca muda quando a #257 implementar.
2. **Files é uma Connection da lista, não uma página à parte.** A issue pede a lista "com Notion, Drive e Files"; Files abre a sua página, com a área de envio e os arquivos, e a navegação fica com dois itens. "Connected by" vale para Files desde o primeiro envio.
3. **A página da Connection** (aberta por "Manage" ou pela linha) tem um link de volta, quem conectou, as ações ("Edit selection" e, quando precisa, "Reconnect"), o aviso do estado, o resumo com as três contagens (`Library / Sync summary`), o que ela sincroniza e as listas de documentos cortados e ignorados, cada um com o motivo. A lista completa abre por "Show all".
4. **Erro de sincronização sem botão.** O aviso diz que o Agora tenta de novo sozinho; um "Sync now" seria regra de produto nova.
5. **Recusado antes de enviar.** Arquivo acima de 50 MB ou de tipo não suportado não chega à fila: o aviso nomeia o arquivo e diz o limite ou os tipos aceitos. A área de envio já diz os tipos e o limite antes de qualquer envio.
6. **Member.** Sem "Connections" na sidebar; o endereço de uma Connection responde "Page not found", sem revelar que ela existe (AGENTS.md: 404 para quem não pode ver).

## Componentes novos (proposta)

Entraram num módulo novo da área `Library`, `design/spike-pen/lib/library.mjs`, abaixo de todos os outros na biblioteca, sem mudar nem mover nenhum componente existente:

| Componente | Variantes (ids) | Para quê |
| --- | --- | --- |
| `Library / Provider mark` | `Provider=Notion\|Google Drive\|Files` (`provider-mark-notion`, `-google-drive`, `-files`) | A marca do provedor na linha e na página. Provisória, feita com os tokens; o código usa o logo do provedor (`Logo / Provider / <marca>`, `docs/DESIGN.md`) |
| `Library / Connection row` | `State=Not connected\|Connecting\|Syncing\|Synced\|Sync error\|Needs reconnecting` (`connection-row-not-connected`, …) | Uma Connection da lista: marca (`-mark`), nome (`-name`), quem conectou ou o que o provedor traz (`-meta`), o badge e o detalhe do estado (`-badge`, `-detail`) e a ação (`-action`: Connect, Manage ou Reconnect) |
| `Library / Sync option` | `State=Checked\|Unchecked\|Mixed` (`sync-option-checked`, …) | Uma raiz da árvore de escolha: seta (`-chevron`), caixa (`-box`), ícone do tipo (`-icon`), nome (`-name`) e tipo (`-kind`). Mixed é o pai com só parte dos filhos escolhida |
| `Library / Document row` | `State=Uploading\|Queued\|Indexed\|Cut\|Skipped\|Failed` (`document-row-uploading`, …) | Um arquivo de Files ou um documento cortado ou ignorado de uma Connection: ícone, nome, tamanho e quem enviou (`-meta`), badge e motivo (`-detail`); Uploading tem a barra de progresso |
| `Library / Drop zone` | `State=Default\|Dragging` (`drop-zone-default`, `-dragging`) | A área de envio de Files, com os tipos e o limite |
| `Library / Sync summary` | `State=Syncing\|Synced\|Sync error\|Needs reconnecting` (`sync-summary-syncing`, …) | O estado da Connection na página dela e as contagens: sincronizados, cortados pelo teto de texto, ignorados por tipo ou tamanho |

## Limites conhecidos

- A marca dos provedores é provisória (veja acima); a biblioteca não tem os logos.
- A caixa de seleção usa `radius/sm` (7,2 px em 16 px), mais redonda que o `Checkbox` do shadcn (4 px); a escala de raios não tem um passo menor. O código usa o `Checkbox` do shadcn.
- As telas são de 1440 × 900; nenhuma largura estreita foi desenhada.
- Tipografia e larguras são literais, como na biblioteca (o check não as cobre).
- O fundo escurecido é `color/foreground` com opacidade 0,5, como nos diálogos da #178.
- Sem estado de carregamento da lista: o código mostra um `Skeleton` da altura de uma linha.
- A página de outro provedor que não o Notion não foi desenhada: a do Drive é a mesma, com pastas e shared drives no lugar de páginas e bases de dados.
- Desconectar uma Connection não está na issue nem no épico e não foi desenhado.
- Os checks de desenho (`check-pen.mjs`, `bun run test:scripts`) conferem tokens, referências e a exportação, não as regras do produto. Duas têm guarda própria: `build.mjs` recusa um `.pen` com uma tela sem "· pending founder approval" no nome, e um teste de `scripts/design-generators.test.mjs` exige que a página de uma Connection liste um documento ignorado pelo tamanho. Que um member não veja "Connections" na sidebar só se confere nos PNG.
