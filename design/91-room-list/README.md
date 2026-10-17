# #91 · Lista de Rooms na biblioteca

Desenho da [issue #91](https://github.com/try-agora-ai/agora/issues/91), no fluxo do pen.dev (ADR-0028). `Navigation / Room list` e os eixos `Mentioned` e `Working` de `Navigation / Item` entram em `design/spike-pen/build-lib.mjs`, e a biblioteca é gerada pelo script. `room-list.pen` é feito pelo editor sem interface (`pen interactive -o`), só com instâncias de `design/spike-pen/agora.lib.pen`. O fluxo e as armadilhas estão em [`docs/research/pen-dev.md`](../../docs/research/pen-dev.md).

Quase tudo é cópia da lista em produção, medida no app rodando (Chrome, 1280 × 900): os quatro estados, a Room aberta e o "@". Duas partes são **desenho novo, com o aceite do fundador pendente**:

- o ponto de agent trabalhando no item, como a #176 o desenhou;
- o "@" e os pontos na Room aberta.

| Arquivo | O que tem |
| --- | --- |
| `room-list.pen` | `Work / Room list / Every state`: as quatro variantes de `Navigation / Room list` lado a lado. `Work / Room list / Signals`: a lista com os sinais (desenho novo) |
| `png/work-room-list-every-state.png`, `png/work-room-list-signals.png` | As duas telas, em escala 1 |
| `png/components/` | O PNG de cada variante dos dois componentes, em escala 1, a das capturas do app |

![Os quatro estados](png/work-room-list-every-state.png)

![A lista com os sinais](png/work-room-list-signals.png)

## Componentes

Os dois só acrescentam à biblioteca. As duas variantes que já existiam em `Navigation / Item` mantêm id e desenho. Elas ganham os eixos novos como `Mentioned=No, Working=No`, como o eixo `Working` entrou em `Navigation / Room item` na #176.

| Componente (`metadata.component`) | Variantes | PNG | No código |
| --- | --- | --- | --- |
| `Navigation / Room list` | `State=Some\|Empty\|Loading\|Error` | `png/components/navigation-room-list-state-<state>.png` | `room-list.tsx`, `RoomList`. Cada `State` é o que as props mostram, não uma prop: `rooms` (`null` é Loading, `[]` é Empty) e `error` (Error) |
| `Navigation / Item` | `State=Default\|Active` × `Mentioned=No\|Yes` × `Working=No\|Yes` (as 8) | `png/components/navigation-item-state-<state>-mentioned-<m>-working-<w>.png` | `item.tsx`, `Item`: `state`, `mentioned` e `working` |

- **Room list:** 240 de largura, sem fundo (fica sobre a `sidebar`), `spacing/1` entre as partes. Em cima, "Rooms" (`12 Regular`, linha de 18) e o "+" de New room, de 24. Abaixo, conforme o estado:
  - **Some:** um `Navigation / Item` por Room, com Launch plan aberta.
  - **Empty:** "No Rooms yet" em `sidebar-foreground-64`, seguido da lista vazia. No app, a lista existe mesmo sem Rooms, com 0 de altura, e ocupa os 4 do espaço.
  - **Loading:** o skeleton de uma linha, 36 de altura, `radius/md`, em `sidebar-accent`.
  - **Error:** a mensagem do app ("Could not reach the API.") em `12 Regular`, linha de 16.
- **Item, `Mentioned=Yes`:** o "@" em `13 SemiBold`, linha de 20, em `sidebar-primary`, depois do rótulo, como no app.
- **Item, `Working=Yes` (desenho novo):** os três pontos de `Conversation / Working dots` (#176) depois do rótulo, na cor do texto da barra. Com os dois sinais, os pontos vêm antes e o "@" fica na borda direita, como a #176 desenhou: a menção pede a pessoa, os pontos só informam.
- **Item, `State=Active` com sinal (desenho novo):** o "@" e os pontos em `sidebar-primary-foreground`. No app de antes, o "@" da Room aberta era `sidebar-primary` sobre o fundo `sidebar-primary` e sumia. A Room aberta ganha um "@" quando a menção chega com a aba escondida.
- **Leitor de tela:** os dois sinais são símbolos para o olho e texto para o leitor. O link é lido como "Launch plan, agent working, mentioned".

## Diferenças do app

- O app usa a DM Sans Variable e o pen.dev a DM Sans: o desenho das letras é o mesmo, a renderização difere um pouco (como na #89).
- O espaço entre os pontos é de 4 px no desenho (`spacing/1`, o `Working dots` da #176) e de 3 px no app (`working-dots.tsx`). Não há passo de 3 px na escala, e a diferença já estava registrada na #176.
- No Loading, o skeleton do app pulsa (`animate-pulse`); o PNG é um quadro parado.

## O que ficou como estava

- `Navigation / Room item` (#17, #176) continua na biblioteca, com o desenho de lá: `sidebar-accent` na Room selecionada, ícone de 18 e rótulo `Regular`. A lista usa o `Navigation / Item`, que é o do app. Arquivar o `Room item` muda a biblioteca e as telas da #17 e da #176, que o usam: fica para a decisão do fundador.
- `Navigation / AppSidebar` (#89) continua desenhando a lista por dentro, sem instância de `Navigation / Room list`. Trocar mudaria um componente existente.

## Como refazer

```console
$ node design/spike-pen/build-lib.mjs                    # a biblioteca
$ node design/91-room-list/build.mjs                     # room-list.pen e os PNGs
$ node design/spike-pen/check-pen.mjs design/91-room-list/room-list.pen
```

A saída da sessão do editor fica em `logs/screen.txt`. A do check, rodado em todos os `.pen` do repositório, fica em `logs/check.txt`.
