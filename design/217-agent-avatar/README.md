# Avatar de agent nas peças de agent da biblioteca (#217)

O código desenha todo agent com `People / Avatar`, `Kind=Agent` (`avatar.tsx`, desde a #213): fundo `agent-tint` e iniciais em `primary`. Quatro peças da biblioteca do pen.dev ainda desenhavam o agent com `Kind=Person`; agora usam `Kind=Agent` (`avatar-agent`), e as telas que as usam foram regeradas.

| Peça da biblioteca | Gerador | Código |
| --- | --- | --- |
| `Agents / Mention option`, `Kind=Agent` | `design/spike-pen/lib/agents.mjs` | `mention-option.tsx` |
| `Agents / Agent catalog row` | `design/spike-pen/lib/agents.mjs` | `agent-catalog-row.tsx` |
| `Agents / Agent profile` | `design/spike-pen/lib/agents.mjs` | `agent-profile.tsx` |
| `Room / Agent row`, `Detail=None` | `design/spike-pen/lib/room.mjs` | `agent-row.tsx` |

`Agents / Mention option`, `Kind=Person`, continua com o avatar de pessoa. As iniciais que a lista de menção (`lib/conversation.mjs`) e as telas (`design/17-agents/build.mjs`, `design/178-agents-library/build.mjs`) escrevem em cada instância passaram para `avatar-agent-initials`; um override com o nome antigo some sem erro no pen.dev, e `scripts/check-pen.test.mjs` agora o acusa.

## Capturas do app ao lado do desenho

Capturas em 1440 × 900, com `NODE_ENV=development DEV_SIGN_IN=true bun run dev`, entrando como a Owner Ana Lima; os agents Atlas, Nova e Scout foram criados pela API do app, e Atlas e Nova, postos na Room "Launch plan".

| Captura | PNG do desenho | Peça |
| --- | --- | --- |
| `implemented/library-agents-workspace.png` | `design/178-agents-library/png/library-agents-workspace.png` | `Agents / Agent catalog row` |
| `implemented/library-agents-profile.png` | `design/178-agents-library/png/library-agents-profile.png` | `Agents / Agent profile` |
| `implemented/room-mentions-open.png` | `design/93-composer/png/room-mentions-open.png` | `Agents / Mention option` |
| `implemented/room-add-agent-default.png` | `design/17-agents/png/room-add-agent-default.png` | `Agents / Mention option` (com a descrição) |
| `implemented/room-members-agents-admin-view.png` | `design/17-agents/png/room-members-agents-admin-view.png` | `Room / Agent row` |
