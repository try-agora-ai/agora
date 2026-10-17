# #95 · Grupo de pessoas da Room

Desenho do `Room / People group` da [issue #95](https://github.com/try-agora-ai/agora/issues/95), no fluxo do pen.dev (ADR-0028): o componente entra em `design/spike-pen/build-lib.mjs`, marcado como proposta, a biblioteca é gerada pelo script, e `empty-room.pen` é feito pelo editor sem interface (`pen interactive -o`), só com instâncias de `design/spike-pen/agora.lib.pen` e variáveis `$agora:`. O fluxo e as armadilhas estão em [`docs/research/pen-dev.md`](../../docs/research/pen-dev.md).

O desenho é novo e fica **pendente do aceite do fundador**. O código foi feito sobre ele no mesmo pull request; se o fundador mudar o desenho, o código segue.

| Arquivo | O que tem |
| --- | --- |
| `empty-room.pen` | O começo de uma Room vazia, numa janela de 1280 × 800, com o grupo entre o texto e as ações |
| `png/<tela>.png` | Cada tela, em escala 1 |
| `png/components/` | Cada variante do componente da biblioteca, em escala 2 |

## Componente novo (proposta)

`Room / People group` (`metadata.component`), com `Who=Room|Online` e `More=Yes|No`. Só acrescenta à biblioteca; nada existente muda.

| Variante | PNG | O que mostra |
| --- | --- | --- |
| `Who=Room, More=Yes` | `png/components/room-people-group-who-room-more-yes.png` | Nove na Room: cinco rostos, o agent primeiro, e "+4" |
| `Who=Room, More=No` | `png/components/room-people-group-who-room-more-no.png` | Quatro na Room: um agent e três pessoas |
| `Who=Online, More=Yes` | `png/components/room-people-group-who-online-more-yes.png` | O grupo do `Work / Header`: três rostos com o ponto de presença e "+2" |
| `Who=Online, More=No` | `png/components/room-people-group-who-online-more-no.png` | Duas pessoas com a Room aberta |

- **Rostos:** `People / Avatar` (#88), `Kind=Agent` para agents e `Kind=Person` para pessoas; em `Who=Online`, `Presence=Online`. `spacing/1` entre eles.
- **Excedente:** um círculo de 32 em `secondary`, com `12 Regular` em `foreground`, como no cabeçalho de hoje (#138).
- **`Who=Room`:** `spacing/1` de respiro e `radius/full`, porque é um botão (o foco desenha o anel `ring-50` de 3, como o `Controls / Button`).

## O que o fundador decide

| Pergunta | Proposta | Onde se vê |
| --- | --- | --- |
| A partir de quantos rostos entra o excedente | `Who=Online`: até três rostos, como hoje (#138); a partir de quatro pessoas, três rostos e "+n". `Who=Room`: até cinco rostos; a partir de seis, cinco rostos e "+n" | `room-empty-over-the-limit.png`, `room-empty-crowded-as-a-member.png` |
| Quem aparece em cada variante | `Who=Room`: todos os membros e os agents da Room que não estão arquivados, os agents primeiro, para uma Room cheia de gente não esconder os agents. `Who=Online`: só as outras pessoas com a Room aberta, nunca quem olha (#15) | todas as telas |
| O que o clique abre | `Who=Room` é um botão que abre o painel Members (#14), o mesmo do botão do cabeçalho; `Who=Online` não é clicável, porque o botão Members está ao lado | `room-empty-group-focused.png` |

## Telas

| Tela | PNG |
| --- | --- |
| `Room / Empty / Just you` — quem criou, sozinha | `png/room-empty-just-you.png` |
| `Room / Empty / People and an agent` — quatro, abaixo do limite | `png/room-empty-people-and-an-agent.png` |
| `Room / Empty / Over the limit` — nove, com três outras pessoas online no cabeçalho | `png/room-empty-over-the-limit.png` |
| `Room / Empty / Group focused` — o grupo com o foco do teclado | `png/room-empty-group-focused.png` |
| `Room / Empty / Crowded, as a member` — 105 na Room, vista por um membro (sem as ações) | `png/room-empty-crowded-as-a-member.png` |

O `Work / Header` da biblioteca continua desenhando o próprio grupo online, igual a `Who=Online, More=Yes`; trocá-lo por uma instância do grupo mudaria um componente existente, e esta issue só acrescenta.

## No app

As capturas do app (`implemented/`, 1280 × 800, dados de exemplo de `bun run dev` com `DEV_SIGN_IN=true`, entrando como a Owner Ana Lima e criando uma Room) ficam ao lado dos PNG, como pede o ADR-0028:

| Captura | Desenho | Componente → código |
| --- | --- | --- |
| `implemented/room-empty-just-you.png` | `png/room-empty-just-you.png` | `Room / People group`, `Who=Room, More=No` → `people-group.tsx` |
| `implemented/room-empty-group-focused.png` | `png/room-empty-group-focused.png` | O mesmo, com o foco do teclado (Shift+Tab a partir do compositor) |
| `implemented/room-empty-group-opened-members.png` | — | Enter no grupo abre o painel Members |
| `implemented/room-start-after-adding-a-person.png` | `png/room-empty-people-and-an-agent.png` | Depois de "Ana Lima added Bruno Costa", o começo continua, com o grupo das duas pessoas e a linha abaixo dele (#221) |
| `implemented/room-after-the-first-message.png` | — | A primeira mensagem tira o começo da Room; a linha de sistema fica (#221) |

**Até a primeira mensagem (#221):** o começo da Room fica enquanto ela não tem mensagem de pessoa nem de agent; as linhas de sistema ("Ana Lima added Bruno Costa") aparecem abaixo dele, e o grupo mostra quem foi adicionado. Decisão padrão do orquestrador em 2026-10-17, com a recomendação do autor do #95, a confirmar pelo fundador. Os dados de exemplo não têm agent ativo no workspace da Acme, então a captura mostra duas pessoas, não o agent do desenho; as linhas de sistema não estão no desenho.

## Como refazer

```console
$ node design/spike-pen/build-lib.mjs                      # a biblioteca
$ node design/95-people-group/build.mjs                    # empty-room.pen, as telas e os componentes
$ node design/spike-pen/check-pen.mjs design/95-people-group/empty-room.pen
```

A saída da sessão do editor fica em `logs/empty-room.txt` (sem nenhuma linha `problem`) e a do check em `logs/check.txt`.
