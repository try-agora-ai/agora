# #90 · Cabeçalho da área de trabalho

Desenho do `Work / Header` da [issue #90](https://github.com/try-agora-ai/agora/issues/90), no fluxo do pen.dev (ADR-0028): o componente entra em `design/spike-pen/build-lib.mjs`, a biblioteca é gerada pelo script, e `header.pen` é feito pelo editor sem interface (`pen interactive -o`), só com instâncias de `design/spike-pen/agora.lib.pen`. O fluxo e as armadilhas estão em [`docs/research/pen-dev.md`](../../docs/research/pen-dev.md).

É uma **cópia fiel do cabeçalho em produção** (`apps/web/src/components/agora/work-header.tsx`), não um desenho novo. O desenho fica **pendente do aceite do fundador**; se ele mudar o desenho, o código segue.

| Arquivo | O que tem |
| --- | --- |
| `header.pen` | Uma instância de cada variante, na largura da coluna da Room numa janela de 1280 (952) |
| `png/` | O PNG de cada variante do componente da biblioteca, em escala 2 |

## Componente novo

`Work / Header` (`metadata.component`), com `Context=Work|Room`, `Rename=Yes|No` e `Online=Yes|No`. Só acrescenta à biblioteca; nada existente muda.

| Variante | PNG | Quando aparece |
| --- | --- | --- |
| `Context=Work, Rename=No, Online=No` | `png/work-header-context-work-rename-no-online-no.png` | Fora de uma Room ("Work", "Agents") |
| `Context=Room, Rename=Yes, Online=Yes` | `png/work-header-context-room-rename-yes-online-yes.png` | Admin, com mais gente na Room |
| `Context=Room, Rename=Yes, Online=No` | `png/work-header-context-room-rename-yes-online-no.png` | Admin, sozinho |
| `Context=Room, Rename=No, Online=Yes` | `png/work-header-context-room-rename-no-online-yes.png` | Membro, com mais gente na Room |
| `Context=Room, Rename=No, Online=No` | `png/work-header-context-room-rename-no-online-no.png` | Membro, sozinho |

- **Medidas:** 52 de altura, `spacing/3` entre os itens. O título em `Heading / 18 SemiBold` (`foreground`, altura de linha 1,5), ocupando o que sobra e cortado com reticências.
- **Online:** até três `People / Avatar` `Presence=Online`, com `spacing/1` entre eles, e o excedente num círculo de 32 em `secondary` com `12 Regular`. O PNG mostra o caso cheio: três rostos e "+2".
- **Botões:** o `Controls / Button` `Variant=Ghost, Size=Icon` levado a 36 (o `size="icon"` do shadcn em produção), com o ícone de 20 em `primary`: `pencil` ("Rename Room", só para admin) e `users` ("Members").
- **Action:** em `Context=Work`, um `Controls / Button` "New agent", desligado; a tela o liga, como Library → Agents (#178).

## Como refazer

```console
$ node design/spike-pen/build-lib.mjs            # a biblioteca
$ node design/90-header/build.mjs                # header.pen e os PNGs
$ node design/spike-pen/check-pen.mjs design/90-header/header.pen
```

A saída da sessão do editor fica em `logs/header.txt` e a do check em `logs/check.txt`.
