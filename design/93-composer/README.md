# #93 · Compositor e lista de menção

Desenho da [issue #93](https://github.com/try-agora-ai/agora/issues/93), no fluxo do pen.dev (ADR-0028): os estados entram em `design/spike-pen/build-lib.mjs`, a biblioteca é gerada pelo script, e `composer.pen` é feito pelo editor sem interface (`pen interactive -o`), só com instâncias de `design/spike-pen/agora.lib.pen`. O fluxo e as armadilhas estão em [`docs/research/pen-dev.md`](../../docs/research/pen-dev.md).

É **cópia do que está em produção**, não desenho novo: a linha acima do compositor veio da #111 e a menção da #17, as duas aprovadas no Figma antes do ADR-0028. Cada estado foi conferido contra o app rodando. O aceite do fundador à cópia fica **pendente e declarado**.

| Arquivo | O que tem |
| --- | --- |
| `composer.pen` | Cada estado do compositor e da lista, na largura da coluna da Room numa janela de 1280 (952) |
| `png/<tela>.png` | Cada tela de `composer.pen`, em escala 2 |
| `png/components/` | O PNG de cada variante de `Room / Composer`, `Conversation / Mention list`, `Agents / Mention option` e `Conversation / Mention`, em escala 2 |

## O que entrou na biblioteca

Só acrescentado: o diff de `agora.lib.pen` não tem nenhuma linha removida, e a refatoração do gerador da lista produz os componentes antigos byte a byte.

| Componente (`metadata.component`) | Variantes novas | Código |
| --- | --- | --- |
| `Room / Composer` | `State=Drafting`, `Error empty`, `Error too long`, `Near limit` | `apps/web/src/components/agora/composer.tsx`, `Composer`, `data-state` |
| `Conversation / Mention list` | `State=Filtering`, `Keyboard`, `No matching agents`, `No results` | `mention-list.tsx`, `MentionList` |

Já estavam na biblioteca desde a #17 e ganharam no código o nome e as props: `Agents / Mention option` (`Kind`, `State` → `mention-option.tsx`, `MentionOption`, props `kind` e `state`) e `Conversation / Mention` (`Kind`, `Place` → `mention.tsx`, `Mention`, props `kind` e `place`).

- **Compositor.** `Drafting` tem uma menção de agent e uma de pessoa, só com o fundo atrás do texto. A linha acima diz o que corrigir em `12 Medium`, `destructive` (`Error empty`, `Error too long`) ou o limite em `12 Regular`, `muted-foreground` (`Near limit`); o contador aparece a partir de 19.000 caracteres e fica vermelho só acima de 20.000. O campo tem o foco na Room (`autoFocus`), então a borda e o anel do app (`focus-within`) são 2 px em `ring`; no erro, 2 px em `destructive`. As telas que usam `State=With mention button`, variante de antes desta issue e desenhada sem foco, recebem a mesma borda por override da instância, e o placeholder do vazio fica em `muted-foreground`.
- **Lista.** `Filtering` é `@a`; `Keyboard`, as setas na terceira linha; `No matching agents` é `@b`, que acha uma pessoa e nenhum agent; `No results`, uma busca que não acha ninguém, que no app mostra a mesma linha "No matching agents.".

## Diferenças conhecidas entre o desenho e o app

1. **Avatar de agent.** Na opção, a biblioteca usa o avatar de pessoa; o app usa o de agent (`agent-tint`, iniciais em `primary`). É a [#217](https://github.com/try-agora-ai/agora/issues/217), que vale para todas as peças de agent; mudar `Agents / Mention option` aqui alteraria um componente existente.
2. **Sombra da lista.** O app tem `shadow-md`; o `.pen` não desenha sombra (o mesmo limite da #17).
3. **`State=Refused`.** É de antes da #111: o motivo dentro da linha das ações. No app, a mensagem que a API devolve tem o motivo na linha acima e a borda vermelha, como `Error empty`, com o texto de volta. A tela `Room / Composer / Refused by the API` desenha o que o app faz, com instâncias de `Error empty`; redesenhar a variante existente fica para a decisão do fundador.
4. **`State=Empty`.** É de antes da #17, sem o botão de menção. O compositor vazio do app é `State=With mention button`.
5. **Menção no compositor.** A biblioteca dá ao destaque `spacing/0.5` de cada lado; no app o fundo fica só atrás das letras, porque o texto é o da textarea.

## O que a issue pedia e não entrou

- **`Conversation / Mention chip`.** O chip já está na biblioteca como `Conversation / Mention`, `Place=Composer|Message` (#17); criar outro nome duplicaria o componente.
- **`Agents / Mention picker`.** A lista já está na biblioteca e no código como `Conversation / Mention list` / `MentionList`; renomear mudaria um componente existente.
- **`Agents / Mention option`, `Kind=Outside`.** O app não tem esse caso: a lista só mostra agents e pessoas da Room.

## Como refazer

```console
$ node design/spike-pen/build-lib.mjs                  # a biblioteca
$ node design/93-composer/build.mjs                    # composer.pen e os PNGs
$ node design/spike-pen/check-pen.mjs design/93-composer/composer.pen
```

A saída da sessão do editor fica em `logs/screens.txt` e a do check em `logs/check.txt`.
