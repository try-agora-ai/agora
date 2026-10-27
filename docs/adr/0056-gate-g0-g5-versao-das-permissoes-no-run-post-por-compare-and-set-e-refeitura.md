# ADR-0056: O run grava a versão das permissões a cada geração (G0), o post só entra com ela, por compare-and-set sob a trava da Room (G5), e a geração é refeita até 2 vezes

Status: proposta; emendada pelo ADR-0060 (o G4 refaz no mesmo orçamento, o esgotamento por citação termina `held_by_gate`, e o post dos runs novos é `postGatedReplyV3`) e pelo ADR-0069 (o pedido de aprovação passa pelo mesmo compare-and-set, e a geração retomada recomeça da Room quando a versão mudou desde a pausa)
Data: 2026-10-23
Origem: #305. Aplica o épico #3 ("Decisões já tomadas (2026-10-23)": P2, E1 e E7) e o ADR-0053 (versão das permissões na Room, sem cache). Emenda o ADR-0035 e o ADR-0040.

## Contexto

Pelo ADR-0035, a resposta do run fica retida no workflow e entra na Room pelo `postRunReply`, o único escritor de mensagem de agent, que pergunta antes ao `checkBeforePost`, e no épico 1 o gate libera tudo. A busca do agent relê as Collections da Room a cada chamada da tool (ADR-0048), mas o que já entrou no contexto do modelo fica lá: se o admin tira uma Collection da Room enquanto o agent escreve, a resposta, gerada com trechos dela, é postada para pessoas que talvez não a leiam. O ADR-0053 deu à Room um contador, `room.permissions_version`, que sobe a cada vínculo e desvínculo de Collection, sob a trava da Room. O passo 5 da Demonstração do épico #3 pede que a resposta antiga não seja postada e que o run seja refeito, com a Room vendo "is writing…" o tempo todo (P2).

## Decisão

- **G0: a versão no começo de cada geração.** Antes de cada geração, o workflow chama a activity curta `beginGeneration`, que lê `room.permissions_version` do Postgres (sem cache no Valkey, ADR-0053), a grava em `run.permissions_version` e a devolve ao workflow. A coluna é anulável: os runs começados antes da #305 não a têm, e o gate os libera como antes. Postgres fora derruba a activity, que segue as tentativas do Temporal dentro do tempo total do run: nenhuma geração começa sem a versão (falha fechada).
- **Conferência antes de cada tool.** O Tool Gateway (`runTools`) compara, antes de cada chamada, a versão do run com a da Room, lida do Postgres. Diferente, a tool não roda: devolve um aviso fixo, sem nada da Room, e o `mayCallModelAgain` responde não, de modo que o modelo não é chamado de novo. A geração termina com `permissions_changed`, sem nada a postar.
- **G5: compare-and-set no post, com a versão da geração.** A versão que o G0 devolveu viaja com o texto da geração até o post: o workflow a passa à activity `postGatedReplyV2` junto com o texto e as fontes. `checkBeforePost(run, { texto, versão da geração }, { permissionsVersion })` passa a devolver `release`, `hold` ou `redo`, e o `postRunReply` o chama dentro do `authorize` do `appendEvent`, depois de `runMayAnswer`, com a versão da Room lida sob a trava. A versão gravada no run não serve para essa comparação: o G0 de uma geração refeita a troca, e uma tentativa antiga do post, que o Temporal já deu por perdida por tempo e que termina atrasada, encontraria o run e a Room na mesma versão e postaria a resposta antiga (1ª rodada da revisão do #356). Como a versão da Room só muda sob a mesma trava (ADR-0053), a resposta entra com a versão com que foi gerada ou não entra. O texto parcial do run cancelado segue a mesma regra: leva a versão da geração que o escreveu, e não a do run, que uma tentativa antiga do G0, dada por perdida pelo Temporal e terminada atrasada, ainda pode trocar (2ª rodada da revisão do #356). Nenhum outro caminho posta texto: o fim por limite, falha ou acesso perdido não posta nada (ADR-0036), e `postReply` só serve aos runs anteriores à #305, que não têm versão. Em `redo`, nada é gravado, o run continua `working`, e o post responde `permissions_changed`. A decisão de segurar (`hold`) passa para o mesmo lugar, sob a trava.
- **Refeitura no workflow.** Em `permissions_changed`, vindo da tool ou do post, o workflow começa outra geração, com outro G0, até `RUN_PERMISSIONS_MAX_REDOS` vezes (2 por padrão, P2). Os passos, o tempo ativo e o custo continuam contando: uma geração refeita é uma activity nova, sem o heartbeat das anteriores, e começa do que o run já gravou (`runSpentSoFar`, o maior entre ele e o heartbeat). A rede de segurança do tempo total (ADR-0036) passa a ser um temporizador só para o run inteiro, e não um por geração. A indicação de escrita não é desligada entre as gerações: só o fim do run a desliga.
- **Esgotamento.** Passadas as refeituras, o run termina `failed` com o outcome novo `permissions_changed` (constraint `run_outcome_check` e o enum de `packages/contracts`), e a Room mostra a linha que já existe, "<agent> couldn't respond", com Try again e Dismiss, sem o motivo (ADR-0040). Nenhuma resposta foi postada.
- **Run cancelado.** O texto parcial de um run cancelado (ADR-0037) passa pelo mesmo gate. Se a versão mudou, ele não pode ser refeito: nada é postado, e o run termina `cancelled` com `nothing_posted`.
- **Só o vínculo e o desvínculo refazem.** Entradas, saídas, retirada de grant e suspensões não mudam a versão (ADR-0053) e não refazem o run; quem perdeu o acesso continua coberto pelo `runMayAnswer` (ADR-0035).
- **Workflow com `patched("permissions-gate-305")`.** O Run Worker está no staging desde a #189; um run aberto no deploy repete os passos da #37 (`runBefore305`), e os novos seguem estes. Os históricos da #37 ficam em `histories/before-305/` e continuam repetindo; os novos, inclusive uma refeitura e um esgotamento, são gravados por `bun run histories:record`. O post dos runs novos é a activity `postGatedReplyV2`, que pode responder "refazer"; `postReply` fica como era, para os runs antigos. A versão da geração levada ao post e ao parcial do cancelamento entrou por `patched("post-generation-version-305")`; os históricos gravados antes dele ficam em `histories/before-post-version/` e continuam repetindo. Esses runs, e uma activity já agendada por eles antes do deploy, chamam `postGatedReply(request, texto, fontes, refeituras)`, que fica no worker com esse formato e compara a versão do run, como fazia, até não haver run aberto de antes do deploy. Por isso a versão nova é outra activity, de outro nome, e não um formato novo da mesma: um worker que lesse os dois formatos pela mesma activity dependeria de adivinhar qual chegou.
- **Observabilidade (ADR-0014).** O span do post leva `agora.gate.decision` (`released`, `redone`) e `agora.gate.redo_count`, as refeituras feitas antes dele; o contador `agora.gate.decision.count` conta por decisão. A linha de log "run redone after permissions changed" leva os ids do run, da Room e do agent, as duas versões e onde a mudança foi vista (`tool` ou `post`). Nunca o texto.

## Alternativas rejeitadas

- **Comparar no post a versão gravada no run:** o G0 da geração refeita a troca, e uma tentativa antiga do post publicaria a resposta antiga com a versão nova.
- **Conferir a versão antes da trava, como o `checkBeforePost` do épico 1:** um desvínculo que entra entre a conferência e o insert deixaria a resposta passar.
- **Cache do conjunto permitido no Valkey:** o ADR-0053 já recusou; o G0 é uma consulta curta pela chave da Room.
- **Segurar a resposta (`held`) em vez de refazer:** a pessoa ficaria sem resposta por uma mudança que não tem a ver com ela; P2 pede refazer.
- **Lançar um run novo em vez de refazer dentro do mesmo:** os limites do run se multiplicariam, e a Room veria o run acabar e outro começar.
- **Refazer sem limite:** um admin mudando as Collections em sequência deixaria o run gastando para sempre.
- **Sem `patched()`, como o ADR-0035 dizia:** o Run Worker já está no staging (ADR-0037), e um run aberto no deploy falharia no replay.
- **Postar o texto parcial do run cancelado mesmo com a versão mudada:** ele pode ter trechos da Collection que saiu, e não há como refazê-lo.

## Consequências

- Mais fácil: o G4 (#308) acrescenta a conferência das citações no mesmo `checkBeforePost`, sob a mesma trava, e reaproveita a refeitura.
- Mais difícil: o workflow do run tem três versões vivas (`runBefore37`, `runBefore305` e a atual) até não haver run aberto das antigas; cada geração custa duas leituras a mais no Postgres, e cada tool, uma.
- Uma mudança das Collections no meio da última geração faz o run terminar `failed`, mesmo que a resposta não usasse a Collection: o gate compara versões, não conteúdo.
- Proibido: postar resposta de agent fora do `postRunReply`, comparar a versão fora da trava da Room, e começar uma geração do workflow novo sem o G0.

## Como é conferido

- `packages/domain/src/modules/runs/check-before-post.unit.test.ts`: a decisão do G5 por tabela, com o run de antes da #305 e a resposta de uma geração anterior à última.
- `packages/domain/src/modules/runs/permissions-gate.int.test.ts`: G0 e o post depois de um desvínculo e de um vínculo; entrada, saída e retirada de grant não refazem; o compare-and-set com barreira na trava da Room; o post repetido depois da resposta; o run cancelado; o post atrasado de uma geração anterior, recusado depois do G0 da seguinte; a conferência antes da tool sem chamar o modelo de novo; outra Room e outro workspace; a linha de log.
- `apps/run-worker/src/workflows/permissions-gate.wf.test.ts`: o desvínculo entre a geração e o post refaz e posta a resposta nova; três mudanças esgotam as refeituras com `permissions_changed` e a linha da Room; a mudança antes da tool refaz; os passos e o custo da geração refeita continuam contando (duas gerações de US$ 0,30 com teto de US$ 0,50 terminam em `cost_limit`); e uma tentativa do post segurada além do tempo limite, liberada depois do desvínculo, da refeitura e do novo G0, não publica; o parcial de um run cancelado, escrito antes do desvínculo, não é postado mesmo depois que uma tentativa antiga do G0 grava a versão nova no run; e o `postGatedReply` agendado com o formato antigo, executado no worker novo, posta.
- `apps/run-worker/src/workflows/replay.wf.test.ts`: os históricos de antes da #305, os de antes de `post-generation-version-305` e os novos repetem, com e sem os interceptadores.
- `packages/telemetry/src/gate-metrics.unit.test.ts` e `safe-span-exporter.unit.test.ts`: o contador por decisão, os atributos do span e o filtro que só deixa sair código e contagem.

## Quando rever

Quando o G4 (#308) entrar no mesmo ponto; se o número de runs que terminam `permissions_changed` aparecer no painel (#311); ou quando a leitura da versão antes de cada tool aparecer no tempo dos runs.

## Em linguagem simples

Quando um agent começa a escrever, ele anota em que "versão" estavam as permissões da Room. Se o admin tirar ou puser uma Collection enquanto ele escreve, a resposta não entra: o agent escreve de novo, com as permissões novas, e a Room continua vendo "Atlas is writing…". Ele tenta até duas vezes a mais; se as permissões continuarem mudando, desiste, e a Room mostra "Atlas couldn't respond", com o botão de tentar de novo. Pôr ou tirar pessoas da Room não faz o agent recomeçar.
