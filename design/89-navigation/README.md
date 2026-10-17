# #89 · Barra lateral na biblioteca

Desenho da [issue #89](https://github.com/try-agora-ai/agora/issues/89), no fluxo do pen.dev (ADR-0028): `Navigation / AppSidebar` e `Navigation / Item` entram em `design/spike-pen/build-lib.mjs`, a biblioteca é gerada pelo script, e `navigation.pen` é feito pelo editor sem interface (`pen interactive -o`), só com instâncias de `design/spike-pen/agora.lib.pen`. O fluxo e as armadilhas estão em [`docs/research/pen-dev.md`](../../docs/research/pen-dev.md).

**Não é desenho novo:** é a cópia da barra que está em produção (`apps/web/src/components/agora/app-sidebar.tsx`), medida no app rodando (Chrome, 1280 × 900). O menu de perfil é o `Navigation / Profile button` da #180, que continua com o aceite do fundador pendente; a barra o usa como instância.

| Arquivo | O que tem |
| --- | --- |
| `navigation.pen` | `Work / Sidebar / Every area`: as cinco variantes de `Navigation / AppSidebar` lado a lado, como a Owner Ana Lima as vê, e a barra de um member (Davi Rocha, de Globex), sem Manage |
| `png/work-sidebar-every-area.png` | A tela, em escala 1 |
| `png/components/` | O PNG de cada variante dos dois componentes, em escala 1, a das capturas do app |

![As cinco variantes e a barra de um member](png/work-sidebar-every-area.png)

## Componentes

Os dois só acrescentam à biblioteca; nada existente muda.

| Componente (`metadata.component`) | Variantes | PNG | No código |
| --- | --- | --- | --- |
| `Navigation / AppSidebar` | `Area=Work\|Library\|Manage`, `Rooms=Some\|Empty` | `png/components/navigation-appsidebar-area-<area>-rooms-<rooms>.png` | `app-sidebar.tsx`, `AppSidebar`: `area` (`work\|library\|manage`) e `rooms` (a lista; vazia é `Rooms=Empty`) |
| `Navigation / Item` | `State=Default\|Active` | `png/components/navigation-item-state-<state>.png` | `item.tsx`, `Item`: `state` (`default\|active`), `icon` e `label` |

- **AppSidebar:** 272 de largura, `sidebar`, com a borda direita em `sidebar-border`; `spacing/4` de padding e entre os blocos. Em cima, o `Brand / Wordmark` `Color=Ivory` numa linha de 44 (a barra não usa o 1,02 das páginas de entrada), os botões das áreas e o workspace. A área aberta é o único botão com o nome (`secondary`, 124 de largura em Work e Library; Manage cresce com o padding); as outras são ícones de 40. No meio, em Work e Library, "Rooms" com o "+" de New room e um `Navigation / Item` por Room, ou "No Rooms yet" em `sidebar-foreground-64`; em Manage, "Manage" e as páginas Members, All rooms e Runs. Embaixo, o `Navigation / Profile button`.
- **Variantes:** cinco, porque Manage mostra as páginas em vez das Rooms e por isso só tem `Rooms=Some`. Work tem uma Room aberta; em Library nenhuma Room está ativa; em Manage, Members está aberta.
- **Member:** quem não é Owner não tem Manage; a tela desliga o botão (`-area-manage`, `enabled: false`).
- **Item:** 36 de altura, `spacing/2` de padding e de espaço, `radius/lg`; o ícone de 20 e o rótulo em `13 Medium`. `State=Active` é a página ou a Room aberta, em `sidebar-primary` com o texto em `sidebar-primary-foreground`. Na lista de Rooms do app, o "@" de uma menção vem depois do rótulo, como em `Navigation / Room item`.
- **Token novo:** `color/sidebar-foreground-64`, derivado de `sidebar-foreground` (o `sidebar-foreground/64` do Tailwind), pela regra de `docs/DESIGN.md`; sem variável CSS própria.

## Diferenças do app

- O conteúdo tem 240 de largura no desenho e 239 no app: no CSS a borda direita ocupa 1 px do layout, e no pen.dev o traço por dentro não ocupa.
- O app usa a DM Sans Variable e o pen.dev a DM Sans: o desenho das letras é o mesmo, a renderização difere um pouco.
- `Navigation / Room item` (#17, #176) desenha a Room selecionada em `sidebar-accent`, com ícone de 18 e rótulo `Regular`; o app, e por isso esta barra, usam o `Navigation / Item` em `sidebar-primary`, com ícone de 20 e rótulo `Medium`. Acertar o `Room item` é da lista de Rooms (#91).

## Como refazer

```console
$ node design/spike-pen/build-lib.mjs                    # a biblioteca
$ node design/89-navigation/build.mjs                    # navigation.pen e os PNGs
$ node design/spike-pen/check-pen.mjs design/89-navigation/navigation.pen
```

A saída da sessão do editor fica em `logs/screen.txt` e a do check em `logs/check.txt`.
