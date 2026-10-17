# #92 · Separador de dia

Desenho do `Conversation / Day separator` da [issue #92](https://github.com/try-agora-ai/agora/issues/92), no fluxo do pen.dev (ADR-0028): o componente entra em `design/spike-pen/build-lib.mjs`, marcado como proposta, a biblioteca é gerada pelo script, e `day-separator.pen` é feito pelo editor sem interface (`pen interactive -o`), só com instâncias de `design/spike-pen/agora.lib.pen`. O fluxo e as armadilhas estão em [`docs/research/pen-dev.md`](../../docs/research/pen-dev.md).

É **desenho novo**: o protótipo tinha "Today" e nenhum desenho o tinha como componente (`docs/research/prototype-gap.md`). O desenho fica **pendente do aceite do fundador**; se ele mudar o texto, o fuso ou o visual, o código segue.

| Arquivo | O que tem |
| --- | --- |
| `day-separator.pen` | `Room / Conversation / Day separators`: uma conversa de três dias, com um separador antes da primeira mensagem de cada dia, na largura da coluna da Room numa janela de 1280 (952) |
| `png/room-conversation-day-separators.png` | A tela, em escala 2 |
| `png/components/` | O PNG de cada variante do componente da biblioteca, em escala 2 |

![A conversa com os separadores](png/room-conversation-day-separators.png)

## Componente novo

`Conversation / Day separator` (`metadata.component`), com `Day=Today|Yesterday|Date`. Só acrescenta à biblioteca; nada existente muda.

| Variante | PNG | Texto |
| --- | --- | --- |
| `Day=Today` | `png/components/conversation-day-separator-day-today.png` | `Today` |
| `Day=Yesterday` | `png/components/conversation-day-separator-day-yesterday.png` | `Yesterday` |
| `Day=Date` | `png/components/conversation-day-separator-day-date.png` | O dia da semana e a data: `Wednesday, October 14`; de outro ano, com o ano: `Wednesday, October 14, 2025` |

- **Visual:** o rótulo centralizado em `12 Regular`, `muted-foreground`, altura de linha 1,5, com `spacing/1` acima e abaixo. É o "Today" que as telas aprovadas da #111 já desenham à mão (`design/176-agent-working`), agora como componente, e tem o mesmo tom da `Conversation / System line`. Sem linha horizontal: a conversa já separa os itens por `spacing/5`, e a linha disputaria atenção com os balões.
- **Onde aparece:** antes da primeira mensagem de cada dia, também antes da primeira da Room, e entre duas mensagens de dias diferentes. Uma linha de sistema (alguém entrou, um agent foi adicionado) conta como item do dia, como as mensagens. Entre itens do mesmo dia, nenhum separador.
- **Acessibilidade:** lido como separador (`role="separator"`), com o texto do dia como nome.

## Perguntas ao fundador

1. **O texto.** Recomendo `Today`, `Yesterday` e, para os outros dias, o dia da semana com a data em inglês (`Wednesday, October 14`), com o ano só quando não é o ano corrente. A alternativa curta (`Oct 14`) cabe melhor em tela estreita, mas perde o dia da semana, que é o que ajuda a situar "o que foi combinado na quarta".
2. **O fuso.** Recomendo o dia no fuso de quem lê (o do navegador): para a pessoa, "hoje" é o dia dela. Duas pessoas em fusos diferentes podem ver o separador em lugares diferentes perto da meia-noite, e isso é esperado. A alternativa, um fuso do workspace, pede uma configuração que ainda não existe.

## Como refazer

```console
$ node design/spike-pen/build-lib.mjs                     # a biblioteca
$ node design/92-day-separator/build.mjs                  # day-separator.pen e os PNGs
$ node design/spike-pen/check-pen.mjs design/92-day-separator/day-separator.pen
```

A saída da sessão do editor fica em `logs/screen.txt` e a do check em `logs/check.txt`.
