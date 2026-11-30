# ADR-0175: Um time é uma Room marcada pelo modelo de origem, com um agent principal, e o modelo tem identidade estável no workspace

Status: proposta
Data: 2026-11-30
Origem: #1410, fatia 1 do discovery `~/brain/20-agora/agora/raw/2026-11-28-onboarding.md`, opção A do discovery `~/brain/20-agora/agora/raw/2026-11-28-times-de-agents.md` e os critérios da revisão Codex de 2026-11-28 (`~/brain/20-agora/agora/raw/2026-11-28-revisao-codex-discoveries.md`). Estende o ADR-0121 (launch pack) e usa a Company do [ADR-0170](0170-company-explicita-na-versao-de-cada-agent.md) e a união de Collections do ADR-0082.

## Contexto

O fundador decidiu em 2026-11-28 "uma Room por time, e o agent do time dá oi a quem entra". Até aqui, aplicar um modelo de time (ADR-0121) escrevia os agents e os punha na General, e o agent era reencontrado pelo nome: um agent do workspace com o mesmo nome, de outra pessoa e em outro modelo (até GPT-5), virava "do time". Nada marcava uma Room como de time nem dizia qual agent fala pelo time, que é o que a #1411 (o oi) precisa. As decisões do fundador sobre times (entidade, orçamento, coordenação) ainda não vieram; o orquestrador mandou implementar a opção A do discovery, como decisão provisória.

## Decisão

- **Time = Room marcada.** Aplicar um modelo com agents cria uma Room comum, com o nome da área ("Support", "Sales"…), quem aplicou como admin (como `createRoom`) e os agents do modelo, adicionados por `addRoomAgent` (eventos, Collections da Room e permissões continuam deles). A Room guarda o modelo de origem em `room.team_template` e o agent principal em `room.lead_agent_id`. Não há tabela de time, orçamento de time nem coordenador; pôr alguém ou um agent no time é pô-lo na Room. A audiência é a de qualquer Room: os membros, e os Owners, que leem toda Room do workspace; quem não lê recebe 404.
- **Uma Room de time ativa por modelo.** Índice único parcial `(workspace_id, team_template)` onde a Room não está arquivada. A criação usa `INSERT … ON CONFLICT DO NOTHING` e relê a vencedora: dois cliques ao mesmo tempo criam uma Room. Arquivar a Room libera o modelo; ao criar a nova, a marca das arquivadas daquele modelo é apagada, para que restaurar a antiga não colida com a nova (ela volta como Room comum).
- **Identidade estável do agent do modelo.** `agent.template_agent` (`<modelo>.<chave>`, a chave fixa no catálogo), com índice único parcial entre os agents ativos. Aplicar de novo reencontra o agent por ela, qualquer que seja o nome atual; um homônimo que não é do modelo nunca é tomado: o agent do modelo recebe o próximo nome livre (`Guide2`, `Guide3`…, sem limite). Um agent arquivado não segura a identidade: aplicar de novo escreve outro, e restaurar o arquivado depois o devolve como agent comum, sem a identidade, que fica com o substituto. Um agent do modelo que a pessoa não vê (#945, Collections que ela não lê) continua do time, mas não aparece na resposta dela, nem as tarefas dele, e não é posto na Room por ela.
- **Recuperável, não transacional.** Cada passo (agent, Room, entrada de cada agent) confirma sozinho; aplicar de novo completa o que falta: escreve o agent ausente e põe de volta na Room o que saiu. A Room já existente fica como está quanto a quem é admin: quem a administra decide. Quem aplica um modelo cuja Room é de outra pessoa recebe os agents no catálogo e `roomId` nulo, sem entrar nela. Cada agent da resposta diz se está na Room (`inRoom`): um que a Room recusou (ADR-0082) fica de fora e aplicar de novo tenta outra vez.
- **Agent principal.** A Room nasce sem principal; o primeiro agent que entra nela (`addRoomAgent`, na transação da entrada) passa a sê-lo: o primeiro do modelo, ou o seguinte se o primeiro foi recusado. Assim o principal é sempre um agent que entrou. Quando ele sai da Room (`removeRoomAgent`), o agent da Room que entrou primeiro (pela ordem do `agent.added` no log) assume, na mesma transação; sem agents, fica nulo, e o próximo que entrar assume. A troca pelo admin da Room (uma `canX` sobre a de admin) fica para quando houver tela. Quem usa o principal (a #1411) confere que ele ainda está ativo na Room.
- **Nunca GPT-5.** O modelo dos agents do modelo é o padrão do Owner, salvo se for da família GPT-5, e então GPT-6 Luna; sem nenhum dos dois, a aplicação é recusada (`model_not_supported`).
- **Catálogo.** Seis áreas (Support, Sales, Marketing, Operations, Product, Engineering) e "Start from scratch", cada uma com 2 ou 3 agents de nomes únicos no catálogo, Tools sugeridas só pelo nome (nada é ligado) e três primeiras tarefas, cada uma para um agent do time. A resposta da criação devolve as tarefas com o nome atual de cada agent. O contrato muda só por adição.
- **Observabilidade.** `team template applied` com o modelo e as contagens (agents, criados, na Room, Room criada, Tools sugeridas, tarefas); nada de nome nem de texto (ADR-0014).

## Alternativas rejeitadas

- **Time como entidade própria** (tabelas de time, membros, Collections e teto de time): duplicaria o que a Room já dá, reabriria o ADR-0082 (Collections só nos agents) e o ADR-0105 (grupos só para Collections), e somaria uma segunda recusa de créditos à do agent.
- **Coordenador que recebe e delega:** muda a regra "agent não aciona agent" e multiplica Runs; o agentes.chat tentou e tirou.
- **Reencontrar a Room e os agents pelo nome:** um homônimo vira do time, e renomear a Room ou o agent duplica o time.
- **Limpar o principal quando ele sai, em vez de passar ao próximo:** a #1411 ficaria sem quem dar o oi numa Room que ainda tem agents; o orquestrador pediu a passagem.
- **Índice único mesmo entre Rooms arquivadas:** arquivar a Room do time impediria recriá-la.

## Consequências

- Duas colunas na Room e uma no agent, anuláveis, numa migration aditiva (0125). Workspaces que aplicaram um modelo antes desta versão têm agents sem `template_agent`: aplicar de novo escreve agents novos com sufixo (`PM2`) numa Room nova, em vez de tomar os antigos pelo nome.
- O mesmo agent pode estar em duas Rooms de time, por adição manual; o principal é por Room.

## O que reabre

As decisões do fundador sobre times (entidade, orçamento, coordenação); medida de uso das Rooms de time mostrando que a marca não basta; ou a tela de troca do principal.
