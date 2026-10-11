# Arquitetura do Ágora

Modelo de arquitetura em [LikeC4](https://likec4.dev): arquitetura como código. O sistema é descrito uma vez, em arquivos `.c4`, e cada diagrama é uma vista desse modelo. Quando um elemento muda, todas as vistas que o mostram mudam junto.

Este modelo é a fonte da verdade da estrutura do sistema: que peças existem, quem fala com quem e em que épico cada peça passa a existir. As issues copiam para si o trecho de que precisam, para continuarem autocontidas. O porquê de cada escolha de engenharia fica nos ADRs, em [`docs/adr/`](../docs/adr/README.md).

O modelo descreve o produto planejado, não só o que já foi construído: a vista 8 separa o que está entregue do que ainda é plano.

## Arquivos

| Arquivo | Conteúdo |
| --- | --- |
| `specification.c4` | Vocabulário: tipos de elemento, tags de linguagem, fase e origem do código |
| `model.c4` | Pessoas, sistemas externos, serviços, módulos internos, armazenamentos e relações |
| `views.c4` | Vistas estruturais: visão geral, serviços, detalhe de cada serviço, gate, Rust × TypeScript, origem do código, fases |
| `flows.c4` | Fluxos passo a passo: 1 @menção; 2 adicionar pessoa; 3a conectar e 1º sync; 3b manter atualizado; 3c Collection e grant; 4 background com aprovação; 5 Metis e rascunho; 6 admin da Room altera permissões da Room; 7 membro perde acesso a uma Collection da Room (suspensão); 8 dois agents na mesma mensagem (concorrência) |

## Como validar e gerar o site

Na raiz do repositório, com o Node.js 24 do `.nvmrc`:

```bash
pnpm arch:validate                                  # confere sintaxe e referências; é o que o CI roda
npx -y likec4@1.59.4 start architecture             # site interativo local, recarrega ao salvar
npx -y likec4@1.59.4 build architecture -o architecture/dist --output-single-file --use-hash-history --base ./
```

A versão do LikeC4 é fixada no script `arch:validate` do `package.json`; use a mesma nos outros comandos. `architecture/dist/` é saída gerada e não é versionada (o `.gitignore` já cobre `dist/`).

A extensão LikeC4 do VS Code dá autocomplete e preview ao lado do código. `npx -y likec4@1.59.4 mcp architecture` expõe o modelo a agentes de código via MCP.

## Como se mantém vivo

- **Mudou a arquitetura num pull request, muda o modelo no mesmo pull request.** Peça nova, peça removida, relação nova entre peças ou mudança de quem é dono de um dado: tudo isso altera `model.c4`, e as vistas e os fluxos que mostram a peça.
- **A marca de progresso é atualizada no pull request que entrega a peça.** Quem começa a construir uma peça acrescenta `#construindo` ao elemento; o pull request que a entrega troca por `#entregue`. Sem marca, a peça é só plano.
- **O CI roda `pnpm arch:validate` em todo pull request** (job "Modelo de arquitetura"). Ele confere sintaxe e referências, não se o modelo corresponde ao código: isso é da revisão.
- Hoje nenhum elemento está marcado como `#entregue` nem como `#construindo`: o repositório só tem o esqueleto (web e API de exemplo, sem peça de produto).

## Convenções

- Elementos com tag de linguagem (`#rust`, `#typescript`, `#python`), fase (`#v1`, `#v15`, `#v2`) e origem (`#fork-dust`, `#porte-dust`, `#adotado`, `#proprio`). Elementos do gate de saída (G0–G5 e Output Checker) e os que garantem o acesso da Room levam `#gate`.
- `metadata` registra origem do código e regras de produto aplicadas no elemento.
- Relações `-[async]->` são assíncronas (filas, eventos, workflows); `-[dados]->` são leitura e escrita em armazenamento.
- As descrições e os `metadata` dos elementos citam regras de produto pelo identificador, como "(DEC-050)" ou "ROOM-02". **Esses números se referem ao registro de decisões de produto e às fichas de módulo, mantidos fora deste repositório**, no espaço de planejamento. O resumo abaixo basta para ler o modelo.

## Decisões de produto que este modelo reflete

Os identificadores `DEC-NNN` são do registro de decisões de produto, mantido fora deste repositório. As decisões de engenharia correspondentes (stack, organização do código, Rust só no núcleo) estão em [`docs/adr/`](../docs/adr/README.md).

- **DEC-050**: acesso por Collection, definido no Ágora; não espelha Notion ou Drive. Agents numa Room agem com as permissões da Room. Só entra na Room quem acessa todas as Collections dela, incluindo as de origem do histórico. Esclarecimento de 2026-10-07: as permissões da Room são declaradas por quem administra a Room, com versão própria; entrada e saída de pessoas não as mudam; o cache das Collections permitidas só é invalidado quando o admin muda as permissões da Room; ampliar exige que todos os membros atuais tenham acesso; quem perde acesso a uma Collection da Room fica suspenso (perde a visualização até recuperar o acesso ou ser removido; fluxo 7).
- **DEC-051**: a resposta do agent fica retida até passar pelo gate (G0 a G5), com indicação de digitação. O classificador só segura ou alerta; no v1 é o Jev (TypeSafe AI), atrás de um adaptador próprio, com migração possível para modelo open source.
- **DEC-052**: Rust só no núcleo de dados (Core e OAuth, com fork da Dust; depois sandbox), TypeScript no restante, Temporal Cloud no início, Qdrant desde o início.
- **DEC-053**: páginas novas dentro de itens selecionados entram sozinhas na Collection (recorte por "descendente de", como a Dust); fila de upsert entre connectors e Core.
- **DEC-054**: runs de membro suspenso continuam; Tools na Room são derivadas das Collections e só usam conta compartilhada; rascunho do Metis com fonte de fora da Room pode ser publicado com aprovação explícita e registrada da pessoa; remover uma Collection da Room vale daqui para frente e excluir é bloqueado enquanto houver Room usando; só o admin da Room adiciona pessoas e agents; triggers, email e calendário no Metis e websites ficam para a v1.5.
- **DEC-055**: todo agent recebe o contexto da Room, incluindo o que os outros agents estão fazendo; o mesmo agent atende um pedido por vez e agents diferentes rodam em paralelo; o próprio agent deduz se precisa esperar outro run; uma mensagem pode mencionar vários agents; menção de agent não aciona agent no v1; qualquer membro ativo aprova (24 h, expira como recusa) e pode parar um run, sempre com registro (fluxo 8).
- **DEC-062** (antes registrada como DEC-056): run com até 64 passos, 30 minutos ativos e cerca de US$ 5; quem cria a Room é admin, promove outros membros e a Room nunca fica sem admin; Owner do workspace vê todas as Rooms com acesso registrado; login pelo WorkOS atrás de interface própria; o cofre em Rust chama-se Connection Credentials e não é login; modelos da OpenAI no início.
- **DEC-058**: Node.js 24, Hono, Zod com cliente tipado, Drizzle, um banco por serviço no mesmo servidor, SSE para receber e HTTP para enviar, um repositório com pnpm e Cargo, Vitest com banco real, Biome; hospedagem adiada, com Terraform.
- **DEC-059 e DEC-060**: regras de negócio num pacote de domínio compartilhado pela API e pelo Run Worker; login na página hospedada do WorkOS; o Owner lê todas as Rooms em Manage e pode se adicionar a uma; não há sugestão de pessoas nem de agents por membros na v1.
- **DEC-045 / AGT-11** (possível regra, **não vigente**): proatividade futura controlada pelo grupo. Vale a AGT-04: agents só respondem por @menção.

## Roteiro vivo

As vistas 7.1 a 7.5 mostram a v1 épico a épico: em verde o que o épico constrói, em azul o que já veio antes, em cinza o que ainda não existe. Cada elemento carrega a tag do primeiro épico em que passa a existir (`#e1` a `#e5`). A vista 8 mostra o progresso, a partir das marcas `#construindo` e `#entregue` (veja "Como se mantém vivo"). O planejamento em texto (roteiro, épicos e rascunhos de issue) fica fora deste repositório; aqui, a fonte da verdade do trabalho são as issues do GitHub.

## Em aberto

- Quem conecta fontes e concede acesso a Collections.
- Contrato com a TypeSafe (DPA, cláusulas da ANPD, retenção) e avaliação do Jev em português.
- Confirmar a política de falha ou demora do classificador fora da sombra (recomendação: nova tentativa, depois libera com registro; Rooms sensíveis seguram).
- O que a pessoa vê quando a resposta é segurada e o tempo máximo de espera (DEC-051).
- Congelar a seleção e os limites por arquivo e por conexão (DEC-053).
- Suspensão (fluxo 7): se suspensos contam como membros atuais ao ampliar as permissões (fluxo 6).
- Relação entre o Owner e o admin do workspace; contrato de retenção de dados com a OpenAI (DEC-062).
- Hospedagem e região; Qdrant Cloud em São Paulo; testes do pi numa activity do Temporal e do OpenTelemetry com Hono (DEC-058).
- Desenho da área Manage (DEC-060).
- Busca de nós e títulos: Postgres (`pg_search`) ou índice próprio no Core.
- Tetos de agents por mensagem, de runs por Room e de fila; tempo máximo de espera entre runs (DEC-055).
- Discovery aprofundado de agent acionando agent (DEC-055).
