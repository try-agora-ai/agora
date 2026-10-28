# Barra por área — #416

Referência: [PR #3 do protótipo](https://github.com/try-agora-ai/agora-design-system/pull/3), merge `cb5e3cfab3624465714a191cc8868af5190c254e`, aprovado pelo fundador em 2026-10-27. O `AppSidebar` existente reproduz a casca de `Workbench`; `area`, `workspace.role` e `library.page` escolhem a área, o papel e a página reais.

## Medição

Mesmo método de `consist.md`: Chromium, estilos computados e retângulos do DOM, viewport 1440 × 900; repetido a 1100 × 900 e nas bordas 1180/1181, também em build de produção (`production-before.json` e `production-after.json`). As capturas da web usam a API real, `DEV_SIGN_IN=true` e os dados de exemplo. A auditoria antiga dizia 256 px; esta branch já tinha 272 px no desktop.

| Medida | Antes | Depois | Aprovado |
| --- | --- | --- | --- |
| Barra a 1440 px | 272 px | 272 px | 272 px |
| Barra a 1100 px | 272 px | 224 px | 224 px |
| Barra a 1181 / 1180 px | 272 / 272 px | 272 / 224 px | 272 / 224 px |
| Diferença entre segmentos do Owner | 84 px | < 1 px (arredondamento) | segmentos iguais |
| Rooms na Library do Owner de exemplo | 3 | 0 | 0 |
| Divisor Setup na Library do Owner | 0 | 1 | 1 |
| Itens de Setup para member, com ou sem `can_manage_agents` | 0 | 0 | 0 |
| Altura das linhas | 36 px | 36 px | 36 px |

O teste `Work.sidebar.test.tsx` usa respostas reais de contrato com `canCreate=true` e `false` para distinguir os dois members; a captura usa Bruno Costa, member de Acme. Não foi concedido um papel nos dados compartilhados para produzir imagem.

## Estados e capturas

| Estado do protótipo | Captura aprovada da mesma revisão | Web real |
| --- | --- | --- |
| `/screens/agents/sidebar` — Owner | ![Library Owner](prototype-library-owner.png) | ![Library Owner na web](web-library-owner.png) |
| `/screens/agents/sidebar?as=member-no-agents` — member | ![Library member](prototype-library-member.png) | ![Library member na web](web-library-member.png) |
| `/screens/room/sidebar-approval` — Work Owner | ![Work Owner](prototype-work-owner.png) | ![Work Owner na web](web-work-owner.png) |
| `/screens/manage-people/sidebar` — Manage Owner | ![Manage Owner](prototype-manage-owner.png) | ![Manage Owner na web](web-manage-owner.png) |
| `/screens/agents/sidebar` — 1100 × 900 | ![Library estreita](prototype-library-narrow.png) | ![Library estreita na web](web-library-narrow.png) |

Os demais estados de Library (`room-admin`, `room-member`, `owner-reader`, `suspended`) foram lidos no registro `/screens` e no modelo aprovado: a participação e a gestão de agents não concedem Setup. A matriz de testes distingue Owner, member e member com `can_manage_agents`.

## Limites da fatia

A árvore de Collections, as marcas das Rooms e Members → People têm fatias próprias, conforme a issue. As capturas mostram também conteúdos principais de outras issues, com dados diferentes. A web conserva o workspace real da sessão e o menu de perfil real; o seletor de cenários, o menu Settings provisório e a troca simulada Acme/Stoa são do protótipo.

Nenhum schema, contrato, dependência ou regra de policy foi alterado. As páginas restritas continuam com a negação existente (Page not found / 404). Os testes existentes de Connections e Tools verificam isso.

## Testes e mutações

Vermelho antes da implementação: `Work.sidebar.test.tsx`, 3/3 falham por encontrar a lista de Rooms; `app-sidebar.test.tsx`, rótulo Work ausente e All rooms em minúscula; `room-list.test.tsx`, New Room ausente. No Chromium, a igualdade dos segmentos falha com 84 px; depois, a borda de 1180 px falha com 272 em vez de 224; o texto dos segmentos falha com 13 em vez de 11 px.

O registro das retiradas individuais de regra fica em `mutations.json`, com teste, resultado e resumo da asserção. Cada arquivo foi restaurado antes da mutação seguinte. Os testes rodam em no máximo dois workers nessa rodada; não há carga artificial.

## Verificação local

- `bun install --frozen-lockfile`: exit 0, 846 instalações conferidas, sem mudanças.
- `bun audit --prod --audit-level=high`: exit 0, 497 pacotes; nenhuma vulnerabilidade nesse nível (quatro abaixo do nível solicitado).
- `bun run verify`: exit 0; 472 testes de scripts, 648 da API, 493 de Connectors, 103 de contracts, 1.112 do domínio, 246 do run worker, 86 de telemetria e 863 da web: **4.023 testes**, além dos checks, tipos e builds.
- `bun run arch:validate`: exit 0, cinco arquivos válidos.
- `./scripts/smoke-images.sh`: exit 0; API, web, run worker, Core, credentials e Connectors sobem apenas com variáveis de ambiente; recursos próprios removidos pelo script.
- `bun run test:e2e sidebar-by-area.spec.ts`: exit 0, um teste na stack real, repetido depois das mutações.
- Mutações: **26/26 detectadas por asserção**, restauradas; os 12 testes de componente/tela focados passam novamente depois delas.

Os servidores de desenvolvimento, do protótipo e de preview, o navegador de inspeção e o Temporal criado pelo comando de desenvolvimento foram encerrados. Postgres e Valkey compartilhados foram mantidos. `bun run dev` aplicou as migrations existentes 0032–0037 e completou os dados de exemplo no banco de desenvolvimento; essas mudanças locais ficaram, e nenhum arquivo de migration foi alterado. O `.env` foi completado automaticamente por `ensure-env` e continua ignorado pelo Git.
