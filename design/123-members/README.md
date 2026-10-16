# #123 · Members, convites e aceite

Telas da [issue #123](https://github.com/try-agora-ai/agora/issues/123), desenhadas no piloto do pen.dev: arquivos `.pen` feitos pelo CLI sem interface (`pen interactive -o`), só com instâncias de `design/spike-pen/agora.lib.pen` e variáveis `$agora:`, e revisados pelos PNG no pull request. O fluxo e as armadilhas estão em [`docs/research/pen-dev.md`](../../docs/research/pen-dev.md).

| Arquivo | Telas |
| --- | --- |
| `members.pen` | Manage → Members (visão do Owner), os menus de ação de cada linha, a recusa de deixar o workspace sem Owner e os diálogos de confirmação |
| `invite-dialog.pen` | Diálogo "Invite people": vazio, com emails, com erros, enviando e falha no envio |
| `sign-in.pen` | Tela de entrada com Google, Microsoft e link por email: padrão, vinda de um convite, email inválido, enviando, "Check your email" e link vencido |
| `accept-invite.pen` | Tela de aceite: padrão, entrando, falha, e os casos inválido, vencido, revogado, já usado, email diferente e email não confirmado |
| `emails.pen` | Os emails do convite e do link de entrada, só conteúdo e layout |

Os PNG ficam em `png/<tela>.png` (escala 1), e os dos componentes novos da biblioteca em `png/components/`.

As telas implementadas na #127 estão em `implemented/<tela>.png`: o PNG do design à esquerda e a captura do app à direita, na mesma largura, reduzidos a 75%. As capturas do app foram feitas com o Vite apontado para uma API falsa que responde os dados destas telas.

## Como refazer

```console
$ node design/spike-pen/build-lib.mjs          # a biblioteca, se mudou
$ node design/123-members/build.mjs            # todas as telas, os PNG e os componentes
$ node design/123-members/build.mjs members    # um arquivo só
$ node design/spike-pen/check-pen.mjs design/123-members/*.pen
```

`build.mjs` escreve cada `.pen` do zero (só com o import `agora`) e manda os comandos `execute` ao editor sem interface; cada execução gera ids novos. A saída de cada sessão fica em `logs/<arquivo>.txt` e a do check em `logs/check.txt`. Os avisos de layout que o editor dá sobre nós desligados (`enabled: false`) e sobre o corpo do diálogo antes do `Replace` não aparecem no desenho.

## Componentes novos (proposta)

Entraram em `build-lib.mjs`, com o nome pelo que são e não pela tela (decisão do fundador na #123): `Controls / Button` ganhou `Variant=Destructive`, o eixo `State=Default|Loading`, o ícone à esquerda (desligado por padrão) e `Variant=Ghost, Size=Icon`; e há `Controls / Badge`, `Controls / Email chip`, `Controls / Form field`, `People / Avatar`, `People / Person row`, `People / Invite row`, `Overlay / Menu item`, `Overlay / Dialog` e `Feedback / Notice`. A área `People` entrou em `docs/DESIGN.md` e no check.

O `Overlay / Dialog` segue o do Figma (`380:23027`): Kind=Form|Alert, Size=Small|Medium, State=Default|Submitting|Submit error; o corpo é trocado pela tela. A nota do rodapé fica numa linha própria, acima dos botões.

## Limites conhecidos

- Sem sombra: não há token de sombra no CSS. O fundo escurecido dos diálogos é `color/foreground` com opacidade 0,5.
- Tipografia e larguras são literais, como na biblioteca (o check não as cobre).
- "Agora", sem acento, em toda a interface; a fonte do wordmark (Instrument Serif) é literal, como no código.
