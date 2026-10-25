# #379 · Tools na Library e no agent

Telas da [issue #379](https://github.com/try-agora-ai/agora/issues/379), do épico [#4](https://github.com/try-agora-ai/agora/issues/4) (passo 1 da Demonstração: um Owner configura a Tool do Linear com conta compartilhada e define o público dela como uma Collection), no fluxo do pen.dev (ADR-0028): arquivos `.pen` feitos pelo editor sem interface (`pen interactive -o`), só com instâncias de `design/spike-pen/agora.lib.pen` e variáveis `$agora:`, revisados pelos PNG no pull request. A base é a Library como a [#240](../240-library-connections/README.md) e a [#241](../241-library-collections/README.md) a desenharam, e o editor do agent da [#178](../178-agents-library/README.md). O fluxo e as armadilhas estão em [`docs/research/pen-dev.md`](../../docs/research/pen-dev.md). O código é a #390.

**Aceite do fundador: pendente** (épico #4, P14). Toda tela tem o nome terminado em "pending founder approval", e o `build.mjs` (por `export.mjs`) recusa tela sem a marca. Cada componente novo está marcado como proposta em `design/spike-pen/lib/library.mjs`.

| Arquivo | Telas |
| --- | --- |
| `tools.pen` | A lista vazia (`No tools`), com três Tools (`Tools`), com o Linear precisando reconectar (`Needs reconnecting`) e o endereço de uma Tool aberto por um member (`Member view · Direct link`) |
| `add.pen` | Adicionar o Linear (`Add tool · Linear`) e outro servidor MCP (`Add tool · Other MCP server`), conectando (`Add tool · Connecting`), os três erros (`Address refused`, `Server unreachable`, `Token refused`), e o segundo passo com o público e as operações (`Add tool · Operations`), com a lista de públicos aberta (`Add tool · Audience open`) |
| `page.pen` | A página do Linear (`Linear`), depois de "Update list" com operações novas (`Linear · List updated`), precisando reconectar (`Linear · Needs reconnecting`), a troca do token (`Replace token`) e a troca recusada (`Replace token · Token refused`), e retirar a Tool (`Remove tool`) |
| `agent.pen` | O editor do agent com a seção Tools (`Edit agent · Tools`) e sem Tools no workspace (`Edit agent · No tools`) |

Os PNG ficam em `png/<tela>.png` (escala 1, 1440 × 900), e os dos componentes novos da biblioteca em `png/components/` (escala 2).

## Estados da issue e onde estão

Todos os nomes terminam em `-pending-founder-approval.png`.

| Estado pedido | PNG |
| --- | --- |
| Library → Tools: nome, ícone, público ("Workspace" ou a Collection), "Connected by X on …" e o estado | `library-tools-tools-…` |
| Library → Tools vazia | `library-tools-no-tools-…` |
| Adicionar: o Linear pronto (nome, ícone, endereço) | `library-tools-add-tool-linear-…` |
| Adicionar: "Other MCP server" com o endereço | `library-tools-add-tool-other-mcp-server-…` |
| O token, com a recomendação de conta dedicada, e o nome da conta | `library-tools-add-tool-linear-…`, `library-tools-add-tool-other-mcp-server-…` |
| O público (Workspace ou uma Collection) | `library-tools-add-tool-operations-…`, `library-tools-add-tool-audience-open-…`, e na página, `library-tools-linear-…` |
| Erro: endereço recusado | `library-tools-add-tool-address-refused-…` |
| Erro: servidor fora | `library-tools-add-tool-server-unreachable-…` |
| Erro: token recusado | `library-tools-add-tool-token-refused-…` |
| Operações: a lista que o servidor devolveu, cada uma "Read" ou "Needs approval" (padrão), com a sugestão do servidor marcada | `library-tools-add-tool-operations-…` (todas Needs approval, quatro com "Server: read-only"), `library-tools-linear-…` (depois de o Owner marcar cinco como Read) |
| "Update list" e a operação nova "Needs approval" | `library-tools-linear-list-updated-…` |
| Tool que precisa reconectar (token recusado) | `library-tools-needs-reconnecting-…`, `library-tools-linear-needs-reconnecting-…` |
| A troca do token | `library-tools-replace-token-…`, `library-tools-replace-token-token-refused-…` |
| Retirar a Tool | `library-tools-remove-tool-…` |
| Editor do agent: a seção "Tools", as Tools do workspace para escolher, o público de cada uma e a frase de que a Room decide | `library-agents-edit-agent-tools-…`, `library-agents-edit-agent-no-tools-…` |

## Como refazer

```console
$ node design/spike-pen/build-lib.mjs                # a biblioteca, se mudou
$ node design/379-tools/build.mjs                    # todas as telas, os PNG e os componentes
$ node design/379-tools/build.mjs page               # um arquivo só
$ node design/spike-pen/check-pen.mjs design/379-tools/*.pen
```

`build.mjs` escreve cada `.pen` do zero (só com o import `agora`) e manda os comandos `execute` ao editor sem interface; cada execução gera ids novos. A saída de cada sessão fica em `logs/<arquivo>.txt` e a do check em `logs/check.txt`. As linhas `problem` de `logs/page.txt` são as operações que a lista cortou embaixo: a lista rola, e a tela mostra isso de propósito.

## Regras do desenho

- **Só o Owner** vê Library → Tools, cria, edita e retira Tools (P5), como Connections. Para um member, "Tools" não aparece na sidebar, e o endereço de uma Tool responde "Page not found", sem revelar que ela existe (AGENTS.md: 404).
- **O token nunca aparece depois de guardado.** Enquanto se digita, o campo mostra só pontos; na página, a linha Token diz "Saved on Oct 25, 2026. Agora never shows it again." ou, depois de recusado, "Refused by Linear on Oct 24, 2026". Um token recusado é apagado do campo, não devolvido. A lista mostra a conta ("agora-bot@acme.com"), nunca o token.
- **Dois passos ao adicionar.** O primeiro pede o servidor e a conta; "Connect" confere o token e pede as operações ao servidor antes de guardar qualquer coisa (E3), e é nele que aparecem os três erros. O segundo pede o público e a classificação das operações, e "Add tool" guarda tudo.
- **Toda operação nasce "Needs approval"** (P7). "Server: read-only" é o `readOnlyHint` do servidor, mostrado como sugestão ao lado da escolha, nunca como a escolha. Só o Owner marca "Read".
- **"Update list"** lê de novo as operações do servidor. O que ele passou a oferecer entra com a marca "New" e como Needs approval; o que ele deixou de oferecer sai, e o aviso diz o nome. Antes do "Update list", uma operação nova não chega ao agent.
- **Público:** "Workspace" ou uma Collection, num Select (P6). O texto embaixo diz o efeito: "Agents can use Linear only in the Rooms that have Product docs."
- **Precisa reconectar:** quando o servidor recusa o token (401, E3), a linha e a página mostram "Needs reconnecting" e "Replace token". A troca confere o token novo com o servidor e lê as operações de novo; o antigo fica até o novo funcionar.
- **Editor do agent (P8):** a seção Tools fica embaixo do modelo, com as Tools do workspace, o público de cada uma e a frase "Picking a tool doesn't put it in every Room: a Room allows it only when its audience is the workspace or one of the Room's Collections." Com ela o formulário passa da altura máxima do diálogo (85% da tela, `docs/DESIGN.md`), então o corpo rola, e as telas o mostram rolado até Tools.

## Decisões do desenho (recomendações, à espera do aceite)

1. **Tools na sidebar da Library, depois de Collections**, só para o Owner, como Connections.
2. **A página da Tool**, aberta por "Manage", em vez de um diálogo: ela tem o endereço, o token, o público e a lista inteira de operações, que pede espaço e leitura.
3. **"Remove tool"** para retirar, como "Remove collection" na #241; o diálogo diz que os agents deixam de usá-la em toda Room na hora, que aprovações à espera dela não rodam e que o que já foi feito no Linear fica lá.
4. **O token recusado some do campo** ao adicionar e ao trocar; a conta e o resto ficam.
5. **Sem marcar todas as sugestões de uma vez.** Cada operação é marcada Read pelo Owner, uma a uma; um "Mark suggested as Read" seria mais rápido, mas transforma a sugestão do servidor em escolha com um clique.

## Componentes novos (proposta)

Entraram em `design/spike-pen/lib/library.mjs`, abaixo dos da #240, sem mudar nenhum componente existente:

| Componente | Variantes (ids) | Para quê |
| --- | --- | --- |
| `Library / Provider mark` (variantes novas) | `Provider=Linear\|MCP server` (`provider-mark-linear`, `provider-mark-mcp-server`) | A marca do servidor. Provisória, como as da #240; o código usa o logo do Linear (`Logo / Provider / Linear`) |
| `Library / Tool row` | `State=Active\|Needs reconnecting` (`tool-row-active`, `-needs-reconnecting`) | Uma Tool da lista: marca (`-mark`), nome, "Connected by" e a conta (`-meta`), o público (`-audience-icon`, `-audience-text`), o estado e a contagem de operações (`-badge`, `-detail`) e a ação (Manage ou Replace token) |
| `Library / Server option` | `State=Selected\|Default` (`server-option-selected`, `-default`) | O servidor ao adicionar: rádio, marca, nome e endereço (`-detail`) |
| `Library / Operation row` | `Access=Needs approval\|Read` (`operation-row-needs-approval`, `-read`) | Uma operação: nome, descrição, a marca "New" (`-new`) e a sugestão "Server: read-only" (`-hint`), as duas desligadas por padrão, e a escolha entre Read e Needs approval (`Controls / Tab`) |
| `Library / Tool option` | `State=Checked\|Unchecked` (`tool-option-checked`, `-unchecked`) | Uma Tool no editor do agent: caixa, marca, nome e o público (`-meta`) |

O resto vem da biblioteca: `Overlay / Dialog` (Form, Small e Medium; Alert), `Controls / Form field`, `Controls / Select` com o popover de `Overlay / Menu item`, `Feedback / Notice`, `Controls / Badge`, `Controls / Button` e `Navigation / AppSidebar`.

## Textos

| Onde | Textos |
| --- | --- |
| Lista | "Tools", "Let agents read and act in other apps through an MCP server and a shared account. A tool works only in the Rooms its audience allows, and every operation not marked Read waits for someone in the Room to approve it.", "Add tool", "Manage", "Active", "Needs reconnecting", "12 operations · 5 Read", "Since Oct 24 · agents can't use it", "Replace token" |
| Vazio | "No tools yet", "Connect Linear or another MCP server with a shared account. Then choose who can use it, and which of its operations only read." |
| Adicionar | "Add tool", "Connect an MCP server with a shared account's token. Agora checks it with the server before it saves anything.", "Server", "Linear", "Other MCP server", "Any remote MCP server, by its https address", "Name", "Address", "API key", "Token", "Paste the API key", "Agora keeps it in its vault and never shows it again.", "Use a dedicated account, like agora-bot@acme.com, not your own: agents act in Linear as that account, and the tool keeps working when people leave.", "Account", "Whose token it is. People see it, so they know who acts in Linear.", "Connect", "Connecting…", "Checking the API key and asking Linear for its operations…" |
| Erros | "Agora connects only to https addresses on the public internet.", "mcp.docs.acme.com didn't answer as an MCP server. Check the address, or try again.", "Linear refused this API key, so nothing was saved. Create a new one signed in as the dedicated account, and paste it here." |
| Operações | "Set up Linear", "Linear offers 12 operations. Choose where agents can use them and which ones only read.", "Audience", "Workspace", "Agents can use Linear only in the Rooms that have Product docs.", "Operations", "0 of 12 marked Read", "Every operation needs approval: someone in the Room approves each call before it runs. Mark as Read only the ones that just read. "Server: read-only" is what the server says about itself, a hint and not a guarantee.", "Read", "Needs approval", "Server: read-only", "New", "Add tool" |
| Página | "Tools", "Replace token", "Remove tool", "Address", "Token", "Saved on Oct 25, 2026. Agora never shows it again.", "Refused by Linear on Oct 24, 2026", "Operations · 12", "Each one not marked Read waits for someone in the Room to approve the call. What Linear starts to offer reaches agents only after Update list, and as Needs approval.", "Updated Oct 25, 10:14", "Update list", "Linear offers 2 new operations, list_cycles and archive_issue. They need approval until you mark them Read. delete_label isn't offered anymore, so agents can't use it.", "Linear refused the API key of agora-bot@acme.com on Oct 24. Agents can't use Linear in any Room until an Owner replaces the token." |
| Trocar o token | "Replace token", "Paste a new API key of the dedicated account. Agora checks it with Linear and reads its operations again; the old key stays until the new one works.", "Change it if the new key is of another account.", "Linear refused this API key too, so the old one stays. Check that you copied all of it." |
| Retirar | "Remove Linear?", "Agents stop using it in every Room right away, and approvals waiting for it won't run. Its token is deleted, and what agents already did in Linear stays there. This can't be undone.", "Remove tool" |
| Editor do agent | "Tools", "What this agent may use. Picking a tool doesn't put it in every Room: a Room allows it only when its audience is the workspace or one of the Room's Collections.", "Audience: Product docs", "No tools in Acme yet. Add one in Library → Tools, then pick it here." |

## Limites conhecidos

- A marca do Linear e a do servidor MCP são provisórias (veja acima).
- A caixa de seleção usa `radius/sm`, mais redonda que o `Checkbox` do shadcn, como na #240; o código usa o `Checkbox`.
- O popover do público foi posto pela posição medida no PNG: o editor sem interface não acha um nó dentro do corpo de uma instância.
- Sem tela estreita: 1440 × 900, como as outras da Library.
- Sem estado de carregamento da lista nem de "Update list" em curso; o código usa um `Skeleton` e o botão em Loading, como no resto do app.
- Tipografia e larguras são literais, como na biblioteca (o check não as cobre).
- Os checks de desenho (`check-pen.mjs`, `bun run test:scripts`) conferem tokens, referências, overrides e a exportação, não as regras do produto. Que nenhuma tela mostre o token e que toda operação nova apareça "Needs approval" só se confere nos PNG.
