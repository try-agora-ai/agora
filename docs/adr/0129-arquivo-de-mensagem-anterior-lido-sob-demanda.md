# ADR-0129: O agent lê sob demanda um arquivo enviado numa mensagem anterior da Room, pelo nome, e usa o mais recente dizendo qual

Status: aceita; decisão do fundador em 2026-11-13
Data: 2026-11-13
Origem: QA no staging em 2026-11-13: o agent respondeu "reenvia o CSV" a um pedido sobre o arquivo enviado duas mensagens antes. Revisão da jornada de memória e histórico da Room com o fundador, no mesmo dia.
Emenda: ADR-0081 (o agent lendo, fatia c2b) e ADR-0116 (o detalhe fora da cauda literal é recuperável).

## Contexto

O ADR-0081 fez o Run ler os anexos da mensagem que o chamou e só nomear os das mensagens anteriores (`[Attached: vendas.csv]`), para não gastar o orçamento de tokens com arquivos a cada Run. O ADR-0116 promete que o detalhe fora da cauda literal continua recuperável, mas as tools de histórico devolvem mensagens, e um arquivo antigo não volta por nenhuma delas. Na prática, o arquivo mais importante de uma Room some para o agent na mensagem seguinte: a pessoa precisa reenviá-lo. O fundador pediu que essa jornada funcione muito bem, com qualidade antes de custo.

## Decisão

- **Tool `read_room_file`.** O Run lê, sob demanda, o texto de um arquivo enviado em qualquer mensagem da Room do Run até o `seq` que o chamou, pelo nome. A leitura passa pelos Connectors como a do ADR-0081 (`attachmentContent`, filtrado por workspace e Room).
- **Oferecida sempre que a Room tiver arquivo antes do pedido.** Não depende de a conversa ter sido cortada: mesmo com todas as mensagens no contexto, os arquivos antigos não estão. A descrição da tool lista os arquivos da Room, dos mais recentes, com `seq`, data e quem enviou (até 30 nomes, das últimas 200 mensagens com arquivo), para o agent saber o que existe. A leitura pelo nome não tem esse corte: alcança qualquer arquivo da Room até o pedido.
- **O mais recente do nome, dizendo qual.** Com mais de um arquivo de mesmo nome (sem diferença de maiúsculas), a tool lê o mais recente, informa a data e o `seq` dele e os dos outros, e pede ao agent que diga à pessoa qual leu. Não pergunta antes: perguntar a cada vez cansa (fundador, 2026-11-13).
- **Qualidade antes de custo.** Até 60 mil caracteres por leitura, marcando `cut` quando passa. Arquivo maior que isso vai pela ferramenta de cálculo, em ADR próprio.
- **Mesmos portões das tools de histórico.** G0 reconferido antes de cada chamada (ADR-0056), cada chamada conta um passo (ADR-0036), G1 confere a origem antes de o modelo ler (ADR-0059), o texto vai numa tag `<file>` marcada como dado, e o log leva só a tool, a duração, a contagem e o desfecho, nunca o nome nem o conteúdo (ADR-0014). O portão compartilhado mora em `room-tool-call.ts`.
- **Conversa pessoal fica de fora nesta fatia.** O ramo pessoal do Tool Gateway monta as tools do Metis à parte; ler arquivos lá, e em todas as Rooms que a pessoa lê, é a fatia do Metis (fundador, 2026-11-13: "o Metis lê tudo sob demanda que aquele usuário tem acesso").
- **Imagem fica de fora nesta fatia.** A tool lê texto; uma imagem antiga volta como linha dizendo que é imagem. Mostrar a imagem ao modelo que lê imagens fica para a próxima fatia.
- **Pedido antigo não respondido é contexto.** A instrução fixa de leitura passa a dizer que o agent responde a última mensagem, a que o chamou agora, e que um pedido anterior sem resposta não é respondido de novo, salvo quando a última pede; se importar, é citado em uma linha.

## Alternativas rejeitadas

- **Reler automaticamente os anexos das últimas N mensagens:** gasta orçamento em todo Run, mesmo quando o arquivo não importa, e empurra a conversa literal para fora.
- **Arquivo fixado na Room, sempre no contexto:** é produto novo, maior; a lista de arquivos da Room entra pela aba "O que a Room sabe" (discovery em andamento) e pode evoluir para isso.
- **Perguntar qual versão antes de ler:** cansa quem usa; dizer qual leu dá o mesmo controle sem a pergunta.

## Consequências

O agent deixa de pedir que a pessoa reenvie um arquivo da própria Room. Cada leitura custa um passo e tokens só quando é usada. A lista na descrição da tool cresce com a Room até o teto. A memória da Room (ADR-0116) continua sem guardar o conteúdo dos arquivos; registrar no prontuário um fato sobre um arquivo é trabalho do mantenedor, a decidir.

## Como é conferido

`packages/domain/src/modules/runs/room-file-tool.int.test.ts`: o arquivo de mensagem anterior é lido com a conversa inteira no contexto; de dois arquivos de mesmo nome, lê o mais recente e diz que existe outro; arquivo de outra Room, de outro workspace ou enviado depois do pedido não é lido, e uma Room sem arquivo não oferece a tool. `run-prompt.unit.test.ts` fixa a instrução do pedido antigo.

## Quando rever

Agents que não usam a tool quando deveriam (a medir pelas linhas `run tool called` com `tool=read_room_file`), arquivos cortados com frequência, ou a aba de arquivos da Room pedindo que um arquivo fique sempre no contexto.

## Em linguagem simples

O agent consegue abrir um arquivo que alguém mandou antes na Room, sem pedir para mandar de novo. Se houver dois com o mesmo nome, ele usa o mais novo e avisa qual usou. E ele responde ao que você pediu agora, sem voltar a pedidos antigos que deram erro.
