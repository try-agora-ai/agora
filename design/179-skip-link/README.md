# #179 · Skip to conversation

Desenho do link "Skip to conversation" da [issue #179](https://github.com/try-agora-ai/agora/issues/179), no fluxo do pen.dev (ADR-0028): `room.pen` feito pelo editor sem interface (`pen interactive -o`), só com instâncias de `design/spike-pen/agora.lib.pen` e variáveis `$agora:`. O fluxo e as armadilhas estão em [`docs/research/pen-dev.md`](../../docs/research/pen-dev.md).

O código veio antes do desenho, ao contrário do fluxo de `docs/DESIGN.md`: o pull request #199 entregou o link com a aparência do `Button` e a revisão pediu o desenho. Este desenho reproduz o que o código já faz e fica **pendente do aceite do fundador**; se ele mudar o desenho, o código segue.

| Arquivo | Telas |
| --- | --- |
| `room.pen` | `Work / Room / Skip link focused`: uma Room aberta com o link em foco, sobre o canto de cima, à esquerda, da sidebar |

O PNG da tela fica em `png/work-room-skip-link-focused.png` (escala 1), e o do componente em `png/components/skip-link-focused.png` (escala 2).

## Componente novo (proposta)

`Navigation / Skip link`, `State=Focused`, em `build-lib.mjs`. Só acrescenta à biblioteca: um componente e a variável `color/ring-50`; nada existente muda.

- **Só um estado desenhado.** Sem foco o link não aparece (no código, `sr-only`): só o leitor de tela o encontra. Não há o que desenhar.
- **Aparência:** a borda e o fundo do `Controls / Button` `Variant=Outline`, raio `radius/lg`, texto `Label / 13 Medium`, altura 38. Com o foco, a borda vira `color/ring` e ganha o anel de foco do shadcn, 3 px de `ring` a 50 % (`color/ring-50`, derivada do token; veja `docs/DESIGN.md`, "Variáveis").
- **Posição:** fixo, a 12 px do topo e da esquerda, sobre o wordmark da sidebar. Aparece por cima do que estiver ali e some quando o foco sai.
- **Comportamento:** é o primeiro elemento focável da página, antes da sidebar. Ao abrir uma Room o foco vai para o compositor (#108); o link é alcançado com Tab a partir do topo da página ou com Shift+Tab a partir do compositor. Seguido (Enter), leva o foco à conversa sem mudar o endereço.
- Só existe com uma Room aberta: fora dela não há conversa para onde pular.

## Como refazer

```console
$ node design/spike-pen/build-lib.mjs             # a biblioteca, se mudou
$ node design/179-skip-link/build.mjs             # a tela e o PNG do componente
$ node design/spike-pen/check-pen.mjs design/179-skip-link/room.pen
```

A saída da sessão do editor fica em `logs/room.txt` e a do check em `logs/check.txt`.
