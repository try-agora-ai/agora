# #21 · Owner vê todas as Rooms com acesso registrado

Telas da [issue #21](https://github.com/try-agora-ai/agora/issues/21), no fluxo do pen.dev (ADR-0028), como as da [#138](../members-panel/README.md) e da [#123](../123-members/README.md): arquivos `.pen` feitos pelo editor sem interface (`pen interactive -o`), só com instâncias de `design/spike-pen/agora.lib.pen` e variáveis `$agora:`, revisados pelos PNG no pull request. O fluxo e as armadilhas estão em [`docs/research/pen-dev.md`](../../docs/research/pen-dev.md).

Pela decisão do fundador de 2026-10-15 (ADR-0028), as telas foram implementadas sobre este desenho no mesmo pull request, sem esperar a aprovação dele.

| Arquivo | Telas |
| --- | --- |
| `room-read-only.pen` | A Room aberta pela Owner sem ser membro: lendo (`Room / Read-only / Owner reading`), entrando (`Joining`), falha ao entrar (`Join failed`), o painel Members aberto durante a leitura (`Members panel`), depois de entrar (`Joined`) e a visão de um membro comum com o aviso (`Room / Members / Owners can read`) |
| `all-rooms.pen` | Manage → All rooms: a aba Rooms (`Manage / All rooms / Rooms`), a aba Access log (`Access log`), o filtro por Room aberto (`Access log by Room`) e o log vazio (`Access log empty`) |

Os PNG ficam em `png/<tela>.png` (escala 1), e os dos componentes novos da biblioteca em `png/components/` (escala 2).

## Como refazer

```console
$ node design/spike-pen/build-lib.mjs                # a biblioteca, se mudou
$ node design/21-owner-rooms/build.mjs               # todas as telas, os PNG e os componentes
$ node design/21-owner-rooms/build.mjs all-rooms     # um arquivo só
$ node design/spike-pen/check-pen.mjs design/21-owner-rooms/*.pen
```

`build.mjs` escreve cada `.pen` do zero (só com o import `agora`) e manda os comandos `execute` ao editor sem interface; cada execução gera ids novos. A saída de cada sessão fica em `logs/<arquivo>.txt` (sem nenhuma linha `problem`) e a do check em `logs/check.txt`.

## Componentes novos (proposta)

Entraram no fim de `build-lib.mjs`, sem mudar nenhum componente existente:

| Componente | Variantes (ids) | Para quê |
| --- | --- | --- |
| `Room / Read-only bar` | `State=Default\|Joining\|Failed` (`read-only-bar-default`, `-joining`, `-failed`) | No lugar do compositor quando a pessoa lê sem ser membro: ícone `eye`, "Read-only", "·", o texto (`read-only-bar-<state>-text`) e o botão "Join Room" (`read-only-bar-<state>-action`). Joining: o botão em Loading com "Joining…". Failed: o texto vira o motivo, em `color/destructive` |
| `Controls / Tab` | `State=Default\|Active` (`tab-default`, `tab-active`) | O gatilho das Tabs do shadcn; a tela os põe num frame `color/muted`, raio `lg`. Rótulo em `tab-<state>-label` |
| `Controls / Select` | `State=Default\|Open` (`select-default`, `select-open`) | O gatilho do Select do shadcn, com `chevron-down`; Open tem a borda em `color/ring`. Rótulo em `select-<state>-label`. A lista aberta é um popover de `Overlay / Menu item`, com `check` na opção escolhida |
| `Room / Room row` | `State=Default\|Active` (`room-row-default`, `room-row-active`) | Uma Room em All rooms: nome (`-name`), o Badge "Member" (`-badge`, desligado com `enabled:false` nas Rooms em que a pessoa não está), admins (`-admins-text`), número de membros (`-members-text`) e `chevron-right` |
| `Room / Access log row` | `State=Default` (`access-log-row-default`) | Uma abertura registrada: avatar e nome da Owner (`-avatar`, `-name`), a Room (`-room-name`) e quando (`-opened`) |

O aviso do painel usa `Feedback / Notice` (Variant=Info) com o ícone trocado para `eye`, e a linha de entrada usa `Conversation / System line` (Event=Added).

## Regras do desenho

- **Ler sem ser membro.** A Owner abre qualquer Room do workspace pela tela All rooms, só para ler. No lugar do compositor fica a faixa "Read-only · You're reading as a workspace Owner. Join to write and be mentioned." com "Join Room".
- **A barra Work não muda.** Ela lista só as Rooms de que a pessoa é membro, também para a Owner: a Room aberta para leitura não aparece nem fica selecionada (Ana vê só general e research). Depois de entrar, launch-plan entra na lista e fica selecionada.
- **Invisível enquanto lê.** Fora da Room, a Owner não aparece na lista de membros, nos avatares de quem está online nem em "digitando". Também não vê "Add people" nem menu em nenhuma linha.
- **Papéis dentro da Room.** Só "Admin" e "Member". "Owner" nunca aparece dentro de uma Room: a Owner que entra é "Member", no fim da lista, com o menu da própria linha.
- **Entrar fica registrado na conversa.** A linha de sistema "Ana Souza joined".
- **O aviso é fixo e igual para todos.** No topo do painel Members, todo membro vê "Workspace Owners can read this conversation." O aviso nunca diz quem abriu nem quando.
- **O registro é das Owners.** Toda abertura sem ser membro vira uma linha do Access log (quem abriu, que Room, quando), com filtro por Room e por Owner. Manage só existe para Owners.
- **Falha ao entrar.** A faixa fica, o texto vira "Couldn't join. Try again." e "Join Room" continua disponível, como o diálogo em Submit error (docs/DESIGN.md).

## Textos

| Tela | Textos |
| --- | --- |
| Read-only bar | "Read-only", "·", "You're reading as a workspace Owner. Join to write and be mentioned.", "Join Room"; Joining: "Joining…"; Failed: "Couldn't join. Try again." |
| Painel Members | "Workspace Owners can read this conversation.", "Ana Souza (you)" com "Member" |
| Conversa | "Ana Souza joined" |
| All rooms | "All rooms", "Every Room in Acme. Opening a Room you're not in is recorded in the Access log.", abas "Rooms" e "Access log", seção "Rooms 6", colunas "Room", "Admins", "Members", badge "Member" |
| Access log | filtros "All rooms" e "All Owners", colunas "Owner", "Room", "Opened", datas como "Oct 16, 2026 · 10:42"; vazio: "No Owner has opened a Room they're not in yet." |

## Limites conhecidos

- O frame das abas usa `spacing/1` (4 px) de respiro; o `p-[3px]` do shadcn não está na escala de espaçamento.
- O Tab ativo tem borda `color/border` no lugar da sombra do shadcn: o `.pen` desta biblioteca não usa sombra (como na #123).
- O Access log mostra a data absoluta; o fuso e o formato relativo ("2 hours ago") ficam para o código decidir.
- O filtro por Owner aberto não foi desenhado: é o mesmo popover do filtro por Room, com as Owners.
- Sem paginação no Access log e sem busca em All rooms; a tela mostra seis Rooms e seis aberturas.
- Como na #138, o ponto de presença usa `color/primary`, e tipografia e larguras são literais.

## Implementado

As capturas do app (`implemented/`, 1440×900, dados de exemplo de `bun run dev` com `DEV_SIGN_IN=true`, entrando como a Owner Ana Lima) ficam ao lado dos PNG aprovados, como pede o ADR-0028:

| Captura | PNG do desenho | Componente |
| --- | --- | --- |
| `implemented/manage-all-rooms-rooms.png` | `png/manage-all-rooms-rooms.png` | `Room / Room row`, `Controls / Tab` → `all-rooms.tsx` |
| `implemented/manage-all-rooms-access-log.png` | `png/manage-all-rooms-access-log.png` | `Room / Access log row`, `Controls / Select` → `all-rooms.tsx` |
| `implemented/room-read-only-owner-reading.png` | `png/room-read-only-owner-reading.png` | `Room / Read-only bar` → `read-only-bar.tsx` |
| `implemented/room-read-only-members-panel.png` | `png/room-read-only-members-panel.png` | `Feedback / Notice` (Info) → `notice.tsx` |
| `implemented/room-read-only-joined.png` | `png/room-read-only-joined.png` | `Conversation / System line` (Added) → `system-line.tsx` |

Em Manage, "All rooms" fica ao lado de "Members" (#127), como no desenho; as capturas são anteriores à entrada da tela Members na `development` e mostram só "All rooms".
