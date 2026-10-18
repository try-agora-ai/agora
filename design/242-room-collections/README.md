# #242 · Collections da Room e citações na resposta do agent

Telas da [issue #242](https://github.com/try-agora-ai/agora/issues/242), do épico [#2](https://github.com/try-agora-ai/agora/issues/2), no fluxo do pen.dev (ADR-0028), como as da [#240](../240-library-connections/README.md) e da [#241](../241-library-collections/README.md): arquivos `.pen` feitos pelo editor sem interface (`pen interactive -o`), só com instâncias de `design/spike-pen/agora.lib.pen` e variáveis `$agora:`, revisados pelos PNG no pull request. O fluxo e as armadilhas estão em [`docs/research/pen-dev.md`](../../docs/research/pen-dev.md). O código das telas é a #259; o vínculo e as citações no backend são a #248 e a #250.

**O aceite do fundador está pendente** (decisão de 2026-10-17): cada tela leva no nome "· pending founder approval", e cada componente novo está marcado como proposta no módulo da sua área em `design/spike-pen/lib/`. O código não espera o ok.

| Arquivo | Telas |
| --- | --- |
| `collections.pen` | O painel Collections que o admin da Room vê (`Admin view`) e vazio (`No collections`); adicionar, com as Collections a que o admin tem acesso e a que já está na Room (`Add`), e sem nenhuma (`Add · No access`); remover (`Remove`); as linhas na conversa (`Added and removed`); o painel de quem não é admin (`Member view`) e vazio (`Member view · None`) |
| `citations.pen` | A resposta do agent com uma citação (`One source`), com as três fontes (`Three sources`) e com duas marcas no mesmo trecho (`Two marks in one passage`); o cartão do trecho ao passar o mouse (`Hover`) e ao focar pelo teclado (`Keyboard focus`); a citação de um documento apagado na origem (`Deleted at the source`) |

Os PNG ficam em `png/<tela>.png` (escala 1, 1440 × 900), e os dos componentes novos da biblioteca em `png/components/` (escala 2).

## Estados da issue e onde estão

| Estado pedido | PNG |
| --- | --- |
| Onde a Room mostra as suas Collections | `room-collections-admin-view-…`: o botão Collections no cabeçalho, antes de Members, abre o painel |
| Adicionar: a lista das Collections a que o admin tem acesso | `room-collections-add-…` |
| Adicionar: vazia | `room-collections-add-no-access-…` |
| Adicionar: já vinculada | `room-collections-add-…` (Product docs, marcada e apagada, "In this Room") |
| Remover | `room-collections-remove-…` (e o "x" de cada linha em `room-collections-admin-view-…`) |
| A linha de sistema na conversa | `room-collections-added-and-removed-…` (e nas demais telas do painel) |
| A visão de quem não é admin | `room-collections-member-view-…`, `room-collections-member-view-none-…` |
| A Room sem Collections, para o admin | `room-collections-no-collections-…` |
| Mensagem de agent com uma citação | `room-citations-one-source-…` |
| Com várias citações e as três fontes (Notion, Drive, arquivo) | `room-citations-three-sources-…` |
| Duas marcas no mesmo trecho | `room-citations-two-marks-in-one-passage-…` |
| O cartão do trecho ao passar o mouse, com título e ícone da fonte | `room-citations-hover-…` |
| O cartão ao focar pelo teclado | `room-citations-keyboard-focus-…` (um arquivo enviado: "Open file") |
| A lista das fontes no fim da mensagem | "Sources", no fim da resposta, em todas as telas de `citations.pen` |
| A citação de um documento que já saiu da origem | `room-citations-deleted-at-the-source-…` |

Todos os nomes terminam em `-pending-founder-approval.png`. O cartão de cada fonte, nos dois estados, está também em `png/components/citation-card-*.png`.

## Como refazer

```console
$ node design/spike-pen/build-lib.mjs                       # a biblioteca, se mudou
$ node design/242-room-collections/build.mjs                # todas as telas, os PNG e os componentes
$ node design/242-room-collections/build.mjs citations      # um arquivo só
$ node design/spike-pen/check-pen.mjs design/242-room-collections/*.pen
```

Cada `.pen` tem o seu módulo (`collections.mjs`, `citations.mjs`), com a Room em `room.mjs`; `export.mjs` desenha e exporta, e `build.mjs` só escolhe os alvos. O gerador escreve cada `.pen` do zero (só com o import `agora`) e manda os comandos `execute` ao editor sem interface; cada execução gera ids novos. A saída de cada sessão fica em `logs/<arquivo>.txt` (sem nenhuma linha `problem`) e a do check em `logs/check.txt`.

O pen.dev não percorre os nós de dentro de uma instância, então a posição do cartão sobre a citação é medida numa cópia da linha, desenhada e apagada na mesma chamada (`measure`, em `room.mjs`).

## Decisões do desenho (recomendações, à espera do aceite)

1. **As Collections ficam num painel lateral, não no cabeçalho.** Um botão `layers` no cabeçalho da Room, antes de Members, abre o painel Collections, do mesmo jeito que o painel Members (`docs/DESIGN.md`: os painéis fazem parte do layout, não são sobreposições). O cabeçalho do painel ganhou a aba `Active=Collections`, com Members inativo ao lado, como `Active=Activity`. No cabeçalho só caberiam um contador ou poucos nomes, e o painel tem lugar para de onde vem cada Collection e quem a adicionou. O botão novo entra em `Work / Header` no código (#259); as telas o desenham trocando o botão Members do componente pelos dois.
2. **O painel diz para que servem e o vazamento aceito**: "Agents in this Room search these Collections when they answer. Everyone in the Room reads those answers." O diálogo de adicionar repete isso com mais clareza ("even people without access to the Collection"), porque é a decisão aceita até o épico 3 (#2: um membro sem acesso lê respostas com conteúdo da Collection vinculada).
3. **Adicionar é um diálogo Form, Medium**, com uma caixa por Collection, como "Give access" da #241: só as Collections a que o admin tem acesso (#2; um Owner, que tem acesso a todas, vê todas, mas só se for admin da Room, #248). A que já está na Room aparece marcada e apagada, com "In this Room". A ação nomeia o resultado ("Add 1 Collection"). Sem acesso a nenhuma, o corpo diz isso e aponta para o Owner, e só sobra "Close".
4. **Remover pede confirmação** (Alert): agents da Room param de buscar nela; as respostas que já estão na conversa guardam as citações; a Collection continua na Library.
5. **A linha de sistema segue as outras da Room**: "Carla Dias added the Collection Sales playbook" (`layers-plus`) e "Carla Dias removed the Collection Onboarding" (`circle-minus`; o `layers-minus` do lucide-react não existe na versão do Lucide do pen.dev, e o código pode usá-lo).
6. **Quem não é admin vê o mesmo painel, sem "Add collection" e sem o "x"**, e a nota "Only Room admins add and remove Collections." A Room sem Collections diz que os agents respondem sem buscar na Library.
7. **A citação é um número com o ícone da fonte, depois do trecho que ela sustenta.** O ícone é `Conversation / Source icon` (Notion, Google Drive, File), um marcador provisório desenhado com os tokens, como `Library / Provider mark` da #240: o código usa o logo de cada serviço (`Logo / Provider / <marca>`, `docs/DESIGN.md`). Os números seguem a ordem da primeira aparição (#250), e duas marcas no mesmo trecho ficam lado a lado.
8. **O cartão do trecho** abre ao passar o mouse e ao focar pelo teclado (o mesmo cartão; o foco ganha o anel `ring`). Ele mostra a fonte e onde o documento está, o título, o trecho que o agent leu (guardado na citação) e "Open in Notion", "Open in Google Drive" ou "Open file". Clicar no número ou em "Open" abre a origem em outra aba; o arquivo enviado abre pela rota da API que confere se a pessoa lê a Room (#250). O cartão abre embaixo da linha, como um popover, e em cima dela quando falta espaço embaixo; a tela do documento apagado o mostra em cima para a lista ficar à vista.
9. **"Sources", no fim da resposta**, lista cada fonte citada uma vez, na ordem dos números: o número, o ícone, o título e onde o documento está. Clicar abre a origem, como a citação.
10. **O documento apagado na origem continua citado**, apagado: a citação fica em cinza, e o cartão mantém o trecho, com "Deleted in Notion" e "This is the passage the agent read before the document was deleted.", sem "Open". Na lista, o mesmo selo no lugar do ícone de abrir. A resposta não muda, porque o log da Room não é alterado.

## Componentes novos (proposta)

Entraram nos módulos das suas áreas, nas `rows` de cada um. Nenhum componente existente mudou; os das áreas que vêm depois de Conversation em `build-lib.mjs` (Room, Work, Agents, Brand, Library, Collections) só desceram no canvas da biblioteca.

| Componente | Variantes (ids) | Módulo | Para quê |
| --- | --- | --- | --- |
| `Conversation / Source icon` | `Source=Notion\|Google Drive\|File` (`source-icon-notion`, …) | `conversation.mjs` | O ícone da fonte, do tamanho do texto |
| `Conversation / Citation` | `Source=…` × `State=Default\|Hover\|Focus\|Missing` (`citation-notion-default`, …) | `conversation.mjs` | O número inline (`-number`) com o ícone (`-icon`) |
| `Conversation / Citation card` | `Source=…` × `State=Default\|Missing` (`citation-card-notion-default`, …) | `conversation.mjs` | O cartão: onde está (`-location`), título (`-title`), trecho (`-passage`) e Open (`-open`); Missing tem o selo (`-badge`) e a nota (`-note`) |
| `Conversation / Source item` | `Source=…` × `State=Default\|Missing` (`source-item-notion-default`, …) | `conversation.mjs` | Uma fonte em "Sources": número (`-number`), ícone, título (`-title`), onde está (`-location`) e abrir (`-open`) ou o selo (`-badge`) |
| `Conversation / System line` | `Event=Collection added\|Collection removed` (`system-line-collection-added`, `-removed`) | `conversation.mjs` | As linhas de `collection.added` e `collection.removed` (#248) |
| `Room / Linked collection` | `View=Admin\|Member` (`linked-collection-admin`, `-member`) | `room.mjs` | Uma Collection no painel: nome (`-name`), de onde vem e quem adicionou (`-meta`) e, para o admin, remover (`-remove`) |
| `Room / Collection option` | `State=Unchecked\|Checked\|Linked` (`collection-option-unchecked`, …) | `room.mjs` | Uma Collection no diálogo de adicionar; Linked é a que já está na Room |
| `Work / Side panel header` | `Active=Collections` (`side-panel-header-collections`) | `work.mjs` | A aba do painel Collections |

A seção "Sources" (separador, rótulo e as linhas) e o texto da resposta com as citações são montados na tela, sobre `Conversation / Message bubble` (`Actor=Agent`), trocando o texto do balão.

## Limites conhecidos

- As telas são de 1440 × 900; nenhuma largura estreita foi desenhada.
- O texto da resposta é desenhado linha por linha, com a quebra escolhida à mão: um `.pen` não põe um nó no meio de um texto. No código, a citação fica inline e quebra com o texto.
- Tipografia e larguras são literais, como na biblioteca (o check não as cobre). A sombra do cartão é o literal de `Conversation / Working line` (Pinned), porque o `index.css` ainda não tem token de sombra.
- Sem estado de carregamento do painel nem do diálogo, nem de erro ao adicionar ou remover: valem os estados `Submitting` e `Submit error` do `Overlay / Dialog`.
- O painel não mostra o que acontece quando o admin perde o acesso a uma Collection vinculada nem a suspensão: são do épico 3.
- Uma citação Missing não tem estado de hover próprio; ao passar o mouse, ela abre o cartão Missing.
- Os checks de desenho (`check-pen.mjs`, `bun run test:scripts`) conferem tokens, referências e a exportação, não as regras do produto. Cinco estados têm guarda própria em `scripts/design-generators.test.mjs`, que roda os comandos do gerador num pen.dev em memória e confere os nós desenhados e os do `.pen` versionado: o diálogo lista as Collections a que o admin tem acesso, com a já vinculada marcada, e o estado sem nenhuma; só o admin tem "Add collection", e quem não é admin vê a nota; as duas linhas de sistema; a resposta numera as três fontes inline e as lista uma vez no fim, inclusive com duas marcas no mesmo trecho; e o cartão mostra o trecho ao passar o mouse e ao focar, e o documento apagado fica marcado na citação, na lista e no cartão.
