# Glossário do Ágora

> **Status: aprovado pelo fundador em 2026-10-11.** Termo novo, ou mudança de termo, entra como proposta num pull request que altera esta tabela e vale depois da aprovação do fundador.

Um nome por conceito, no código, na interface e nos textos. Quem escreve issue, código, teste ou documentação usa o termo desta tabela.

Como ler as colunas:

- **Nome no código** vem das issues publicadas (tabelas, campos e tipos de evento). O produto ainda não tem código: confira o nome aqui antes de criar o primeiro uso. "A definir" quer dizer que nenhuma issue fixou o nome.
- **Nome na interface** é o texto em inglês que a pessoa vê.
- **Sinônimos a não usar** tem dois níveis, separados em cada linha da tabela:
  - **Conferido por máquina:** os que estão `entre crases`. São termos inequívocos, que neste repositório só aparecem como nome errado do conceito. `bun run check:glossary` procura cada um e falha quando acha.
  - **Só orientação:** os que vêm depois de "só orientação:", sem crases. São palavras comuns da língua ou do código (por exemplo "execução", "integrante" em "parte integrante", `action` como atributo do HTML), que só não podem servir de nome para o conceito. A máquina não os procura: quem escreve evita, e quem revisa confere.

## Termos

| Termo | Definição | Nome no código | Nome na interface | Sinônimos a não usar |
| --- | --- | --- | --- | --- |
| workspace | O espaço de uma organização no Ágora: reúne pessoas, Rooms, agents e conteúdo. Todo dado pertence a um workspace, e nenhuma consulta cruza workspaces. | `workspace`, `workspace_id` | Workspace | `tenant`, `espaço de trabalho`; só orientação: organização (como nome da entidade) |
| Owner | Cargo do workspace acima de todos: convida, promove e remove pessoas, autoriza quem cria agents e lê todas as Rooms sem ser membro, com cada abertura registrada. O workspace nunca fica sem Owner. | `workspace_member.role = 'owner'` | Owner | `admin do workspace`, `workspace admin`, `administrador do workspace` |
| member | Pessoa que faz parte do workspace sem ser Owner. Cria Rooms e participa das Rooms a que for adicionada. Em texto corrido: "pessoa do workspace". | `workspace_member.role = 'member'` | Member | só orientação: integrante, membro (sozinho, para o workspace: "membro" é da Room) |
| convite *(proposta, #10)* | Pedido de um Owner para que um email entre no workspace como member. Vale 7 dias e uma vez; o link leva à tela de entrada e, depois do login, à confirmação em "Join workspace". Estados: `pending`, `accepted`, `revoked`; `expired` é derivado da validade. | `invite`, `invite_id`; id `invite_…` | Invite | `convocação`; só orientação: invitation (é o nome do modelo no plugin do Better Auth, não o nosso) |
| link por email *(proposta, #10)* | Terceira forma de entrar no Ágora, ao lado de Google e Microsoft: a pessoa informa o email e recebe um link que entra uma vez e vence em minutos. Confirma que a pessoa é dona do endereço. | `sign_in_link` (tipo de email); `email_link` (forma de login nos logs) | Email link | só orientação: magic link (vale como nome técnico da biblioteca) |
| Room | Conversa compartilhada entre pessoas e agents de um workspace, com um log de eventos ordenado que todos leem na mesma ordem. | `room`, `room_id`; id `room_…` | Room | `sala`; só orientação: canal, grupo |
| admin da Room | Membro da Room com o papel de admin: adiciona e remove pessoas e agents, promove e rebaixa membros e declara as Collections que a Room pede. Quem cria a Room vira admin, e a Room nunca fica sem admin. | `room_member.role = 'admin'` | Admin | `dono da Room`, `moderador`, `owner da Room` |
| Room padrão *(proposta, #115)* | A Room que todo workspace tem desde a criação, com o Owner como admin. Toda pessoa que entra no workspace entra nela como membro; cada uma pode sair, e ela não pode ser apagada. Fora isso, é uma Room como as outras. Nome inicial "General". | `room.is_default` | General (o nome da Room; a interface não mostra o conceito) | só orientação: Room geral, canal geral, lobby, sala principal |
| membro da Room | Pessoa adicionada a uma Room por um admin, ou que entrou na Room padrão ao entrar no workspace. Só o membro ativo lê e escreve nela. | `room_member` (`role = 'member'`, `status = 'active'`) | Member | `participante` |
| agent | Colaborador de IA do workspace, criado no catálogo e adicionado a Rooms. Só age quando uma pessoa o menciona numa Room em que ele está. | `agent`, `agent_id`, `room_agent`; id `agent_…` | Agent | `agente de IA`, `assistente virtual`; só orientação: bot (para o agent do produto; vale para contas de automação, como dependabot[bot]), agente (em português, é o agente de código que desenvolve o Ágora) |
| agent version | Versão da configuração de um agent (nome, descrição, instruções e modelo). Cada edição salva cria uma nova, e o run guarda a versão que usou. | `agent_version`, `agent_version_id`, `agent.current_version_id` | não aparece | `revisão do agent` |
| agent arquivado *(proposta, #16)* | Agent tirado de uso por quem o criou ou por um Owner. Sai da aba Workspace do catálogo, para de responder a menções e não pode mais ser mencionado, mas continua nas Rooms em que está, marcado como "Archived". Restaurar o devolve às mesmas Rooms. Nada é apagado (ADR-0024). | `agent.status = 'archived'`, `agent.archived_at` | Archived | só orientação: excluído, apagado, desativado |
| modelo *(proposta, #16)* | Modelo de linguagem que escreve as respostas de um agent, escolhido numa lista que vem dos provedores de modelos configurados no backend (hoje, a OpenAI). | `agent_version.model`; porta `ModelProvider` | Model | só orientação: LLM (como nome na interface), engine |
| run | Um pedido a um agent, do começo ao fim: nasce de uma menção, roda de forma durável e termina com uma resposta postada, uma falha ou uma parada. Tem limites de passos, tempo e custo. | `run`, `run_id`, evento `run.state_changed`; id `run_…` | Run (tela "Runs", em Manage) | só orientação: invocação, execução (como nome da entidade), tarefa, job |
| menção | Referência a um agent ou a uma pessoa dentro de uma mensagem, gravada pelo id. A menção de uma pessoa a um agent da Room cria um run; a menção escrita por um agent não aciona ninguém. | `mentions: [{ type, id }]` no payload de `message.posted`, com o lugar de cada uma no texto em `mentionSpans` | `@name` | só orientação: marcação, tag, citação |
| log da Room | Sequência dos eventos de uma Room, na ordem do `seq`. Só recebe acréscimos, por um único caminho de escrita. "Log de eventos" vale como explicação, não como nome. | tabela `room_event` | a conversa | só orientação: log de eventos (como nome), timeline, feed |
| evento da Room | Registro gravado no log da Room: uma mensagem ou uma mudança de estado (membro adicionado, agent removido, run mudou de estado). Não é alterado nem apagado. | `room_event`, `event_id`, `type` (`message.posted`, `member.added`, …); escrito só por `appendEvent` | mensagem ou linha de sistema na conversa | `histórico de eventos`; só orientação: timeline |
| presença | Proposta (#15), aguardando o fundador. Estado efêmero de uma pessoa que tem ao menos uma conexão viva na Room. Só pessoas têm presença; agents nunca. Não vai para o log da Room nem para o Postgres. | `presence`, evento `room.presence` (sem `seq`), `streamId` da conexão | ponto no avatar (cabeçalho da Room e painel Members, #139); "Online" para leitor de tela; "+N" além de três rostos no cabeçalho | só orientação: status, visto por último |
| digitando | Proposta (#15), aguardando o fundador. Estado efêmero de quem está escrevendo no compositor da Room, sem o texto, que expira sem novo sinal. O formato aceita autor pessoa ou agent. | `typing`, evento `room.typing` (sem `seq`) | "Ana is typing…", "Ana and Bruno are typing…", "Ana, Bruno and 2 others are typing…" | só orientação: escrevendo (para o agent em run, que é a linha "working") |
| seq | Número de sequência de um evento dentro da Room: inteiro crescente e sem buracos. É a ordem que todos veem e o ponto de retomada depois de uma queda de conexão. | `seq`; `room.last_seq` é o contador na linha da Room, de onde sai o próximo `seq`; `last_seen_seq` é a posição do cliente (o valor que ele manda em `Last-Event-ID`); outros derivados: `trigger_seq`, `last_read_seq`, `reply_to_seq` | não aparece | `número de ordem`; só orientação: sequence number, posição, offset |
| Collection | Conjunto de conteúdo escolhido nas fontes do workspace. É a unidade de permissão: pessoas recebem acesso a Collections, e cada Room pede um conjunto delas. | `collection`, `collection_id` | Collection | `coleção`, `data source view`; só orientação: pasta |
| Connection | Ligação do workspace a um serviço externo (Notion, Google Drive, o serviço de uma Tool), com conta compartilhada ou pessoal. As credenciais ficam no cofre (Connection Credentials). | `connection` (a confirmar no épico 2) | Connection | `fonte conectada`; só orientação: conexão (como nome da entidade; "conexão" continua valendo para rede) |
| Tool | Capacidade que um agent chama para buscar ou agir: as internas buscam na Library, as externas agem em outro sistema. Numa Room só vale Tool com Connection de conta compartilhada e público igual ao Workspace ou a uma Collection da Room. | `tool` (a confirmar no épico 4) | Tool | só orientação: action (como nome da entidade; é atributo do HTML e nome comum de campo), plugin, ferramenta (como nome da entidade) |
| Skill | Pacote reutilizável de instruções (nome, descrição, quando usar, instruções e recursos) que um agent usa. Não confundir com as skills de desenvolvimento em `.agents/skills/`. | `skill` (a definir no épico de Skills) | Skill | só orientação: habilidade |
| Library | Área da interface com o que o workspace tem para os agents usarem: agents, Skills, Collections, Connections e Tools. | `library` | Library | só orientação: biblioteca (como nome da área) |
| Manage | Área de administração do workspace, visível só para Owners: pessoas e convites, "All rooms", "Access log" e "Runs". | `manage` | Manage | `painel de administração`; só orientação: Settings, Setup |
| Work | Área em que a pessoa trabalha: a lista das Rooms de que é membro e os chats pessoais. | `work` | Work | só orientação: Inbox, Home |
| Metis | Agent pessoal de cada pessoa: conversa em privado, usa tudo a que ela tem acesso e prepara rascunhos. Nunca publica sozinho numa Room. | `metis` (a definir no épico do Metis) | Metis | `assistente pessoal`; só orientação: Copilot (como nome do Metis) |
| gate | Conferência obrigatória entre o run e a Room. A resposta do agent fica retida e só entra na conversa, inteira e uma única vez, depois de passar por ele. | módulo `gate` ("Room Output Gate" é só o nome desse módulo no modelo de arquitetura); etapas G0 a G5 | não aparece (a pessoa vê "… is writing…") | `gate de saída`; só orientação: guardrail, moderação, filtro, Output Checker (como nome do gate: é uma etapa dele) |
| citação | Referência, numa resposta de agent, ao documento de onde veio uma informação. Mostra o título e abre o documento na origem. | a definir no épico 2 | título do documento, com link | `fonte citada`, `citação curta` |
| referência ao pedido | Linha, acima da resposta de um agent, que mostra o pedido a que ela responde. Não é citação. | `reply_to_seq` | trecho do pedido, acima da resposta | `citação do pedido`; só orientação: citação |
| grant | Registro de que uma pessoa tem acesso a uma Collection, criado por um Owner, pessoa por pessoa. O verbo, no texto, é "conceder acesso". | `grant`; eventos `access.granted` e `access.revoked` (a confirmar no épico 3) | a definir | `liberação de acesso`; só orientação: compartilhamento, permissão (permissão é o que a Room pede), concessão (como nome da entidade) |
| suspensão | Estado do membro que perdeu acesso a uma Collection da Room: deixa de ver e de receber o conteúdo da Room até recuperar o acesso ou ser removido. Os runs que ele pediu continuam. | a definir quando o épico correspondente for planejado (as issues só fixaram `room_member.status = 'active'`) | a definir | `banimento`; só orientação: bloqueio |
| aprovação | Consentimento de um membro ativo da Room para um agent executar uma ação numa Tool externa. Vale 24 horas, expira como recusa e registra quem aprovou e quando. Um agent nunca aprova. | a definir quando o épico correspondente for planejado | a definir | só orientação: confirmação (é o diálogo de ações destrutivas), autorização (é a permissão de criar agents) |
| log de auditoria | Lista, que só recebe acréscimos, de quem fez o quê no workspace: convidou, adicionou, concedeu, aprovou, parou um run, abriu uma Room como Owner. Não guarda texto de mensagens. Guardado por 12 meses por padrão. | tabela `audit_entry` *(proposta, #21)*; tipo `owner.room_opened` | "Access log" (aba de "All rooms", em Manage) | `trilha de auditoria`, `registro de auditoria`, `histórico de auditoria`; só orientação: audit trail |
| registro de acesso | Conta, data, hora e IP de cada login e sessão. Guardado por seis meses, separado e com acesso restrito, pendente de parecer jurídico. Não aparece na interface. A abertura de uma Room por um Owner não é registro de acesso: é uma entrada do log de auditoria. | a definir | não aparece | `log de login`, `histórico de acessos`; só orientação: registro de acessos (para as aberturas de Room) |
| mensagem | Evento da Room do tipo `message.posted`: o texto escrito por uma pessoa ou a resposta de um agent. O texto nunca vai para logs nem para a telemetria. | `message.posted` (payload `text`, `mentions`) | mensagem na conversa | só orientação: recado, post, comentário |
| fonte | Serviço ou arquivo de onde o conteúdo vem (Notion, Google Drive, arquivo enviado). A fonte é ligada por uma Connection e recortada em Collections. | a definir no épico 2 | a definir | `origem de dados`; só orientação: data source (vale só como termo técnico do núcleo de dados) |
| chat pessoal | Conversa privada de uma pessoa com o Metis e com agents, fora de qualquer Room. | a definir no épico do Metis | a definir | `chat privado`; só orientação: DM |

## Como a checagem funciona

`bun run check:glossary` (script `scripts/check-glossary.mjs --strict`) procura os sinônimos conferidos por máquina em `AGENTS.md`, `README.md`, `.agents/`, `.github/`, `docs/`, `architecture/` e no código de `apps/`, `packages/` e `rust/`, sem diferenciar maiúsculas. Uma ocorrência faz o comando falhar, e com ele o `bun run verify` e o CI. Este arquivo fica fora da busca.

A busca é por palavra inteira. O sinônimo não conta dentro de outra palavra (`salada`), de um identificador (`sala_id`, `salaId`) nem de um composto com hífen (`multi-tenant`).

Um sinônimo só entra entre crases se for inequívoco. Palavra que também é comum em código ou em texto fica como "só orientação", para a checagem não travar um pull request por um `<form action=…>` ou por "use com moderação".

Quando a checagem apontar uma palavra usada em outro sentido, reescreva a frase. Se não der para reescrever (nome imposto por uma biblioteca, citação literal de um sistema externo), acrescente na mesma linha um comentário `glossary-ignore: <motivo>`. O motivo é obrigatório: sem ele, a ocorrência continua contando. É um escape raro, e cada uso aparece no diff para quem revisa.

## Decisões de vocabulário

Aprovadas pelo fundador em 2026-10-11. A tabela de termos já segue todas.

| # | Adotado | Não usar |
| --- | --- | --- |
| 1 | **run** é a entidade. | "execução" como nome da entidade; continua valendo como palavra comum. |
| 2 | No workspace, o papel é **member** e o texto diz "pessoa do workspace". | "membro" para o workspace: é reservado para a Room. "Integrante". |
| 3 | **Owner** é o nome definitivo do cargo mais alto do workspace. | "admin do workspace" e variações. |
| 4 | **Citação** é só a referência a um documento de origem. A linha que liga a resposta do agent ao pedido é a **referência ao pedido** (`reply_to_seq`). | "citação" ou "citação curta" para o trecho do pedido. |
| 5 | **Registro de acesso** é só login e sessão. A abertura de uma Room por um Owner é uma entrada do log de auditoria, mostrada na aba "Access log". | "registro de acessos" ou "histórico de acessos" para as aberturas de Room. |
| 6 | **Log de auditoria.** | "registro de auditoria", "histórico de auditoria", "trilha de auditoria". |
| 7 | **Gate** no texto. "Room Output Gate" só como nome do módulo. | "gate de saída"; "Output Checker" como nome do gate (é uma etapa dele). |
| 8 | **grant** é a entidade; "conceder acesso" é o verbo. | "concessão", "liberação de acesso" ou "compartilhamento" como nome da entidade. |
| 9 | **agent** (em inglês) é o do produto. **Agente** (em português) é o agente de código que desenvolve o Ágora. | "agente" para o agent do produto; "agent" para o agente de código. |
| 10 | **Connection** é a ligação a um serviço externo. **Fonte** é de onde o conteúdo vem. | um termo pelo outro; "fonte conectada", "conexão" como nome da entidade. |
| 11 | **Chat pessoal.** | "chat privado", "DM". |
| 12 | **Log da Room.** | "log de eventos" como nome (vale como explicação); "histórico de eventos". |
| 13 | Os nomes dos estados de suspensão e de aprovação ficam a definir quando o épico correspondente for planejado. | fixar esses nomes no código antes disso. |
