# #180 · Menu de perfil na sidebar

Desenho do menu de perfil da [issue #180](https://github.com/try-agora-ai/agora/issues/180), no fluxo do pen.dev (ADR-0028): `sidebar.pen` feito pelo editor sem interface (`pen interactive -o`), só com instâncias de `design/spike-pen/agora.lib.pen` e variáveis `$agora:`. O fluxo e as armadilhas estão em [`docs/research/pen-dev.md`](../../docs/research/pen-dev.md).

O desenho fica **pendente do aceite do fundador**; se ele mudar o desenho, o código segue. A #89 (`Navigation / AppSidebar`) ainda não desenhou a barra na biblioteca, então a barra destas telas é a desenhada à mão, como em `design/179-skip-link/`; só o rodapé é novo.

| Arquivo | Telas |
| --- | --- |
| `sidebar.pen` | `Work / Sidebar / Profile menu closed`, `Work / Sidebar / Profile menu open` e `Work / Sidebar / Sign out failed`, com uma Room aberta |

Os PNGs das telas ficam em `png/` (escala 1), e os do componente em `png/components/` (escala 2).

## Componente novo (proposta)

`Navigation / Profile button`, `State=Default|Open`, em `build-lib.mjs`. Só acrescenta à biblioteca; nada existente muda.

- **O botão:** o rodapé inteiro da sidebar, 240 de largura: `People / Avatar` da pessoa, o nome em `Label / 13 Medium` (`sidebar-foreground`, cortado com reticências quando não cabe) e o ícone `chevrons-up-down`, que diz que ele abre. Padding `spacing/2`, raio `radius/lg`. Em `State=Open`, o fundo `sidebar-accent`, o mesmo do hover.
- **O menu:** o popover do `DropdownMenu` do shadcn, acima do botão, da largura dele e a 4 px. Em cima, o nome e o email da pessoa (`Label / 13 Medium` e `12 Regular` em `muted-foreground`), porque o botão pode cortar o nome; um separador; e `Overlay / Menu item` `Variant=Default` "Sign out", com o ícone `log-out`. Os itens futuros entram abaixo do separador, antes do "Sign out".
- **Sem troca de workspace** (decisão do fundador na #171, registrada na #180): o menu não tem "Switch workspace" nem "Add workspace".
- **Erro:** o menu fecha ao escolher "Sign out". Se a API recusa, a pessoa continua dentro e o aviso que já existia aparece acima do botão (`Work / Sidebar / Sign out failed`).

## Como refazer

```console
$ node design/spike-pen/build-lib.mjs                 # a biblioteca, se mudou
$ node design/180-profile-menu/build.mjs              # as telas e os PNGs do componente
$ node design/spike-pen/check-pen.mjs design/180-profile-menu/sidebar.pen
```

A saída da sessão do editor fica em `logs/sidebar.txt` e a do check em `logs/check.txt`.
