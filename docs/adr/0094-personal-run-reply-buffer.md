# ADR-0094: A resposta pessoal do Metis cruza activities por referência e sai do Valkey após o post ou a exclusão da conversa

Status: aceita (2026-11-05)
Data: 2026-11-04
Origem: #799, revisão independente B5 e N2; aplica a privacidade do ADR-0086 e emenda os ADRs 0035 e 0057 somente para conversas pessoais

## Contexto

O histórico do Temporal guarda o resultado e os argumentos das activities. Usá-lo como buffer, como nas Rooms (ADR-0035), guardaria também o texto privado do Metis. O ADR-0086 exige histórico só com ids. A resposta precisa sobreviver à troca de worker e à repetição do post, sem permanecer guardada depois de usada.

## Decisão

- A activity do modelo guarda o texto pessoal no Valkey e devolve um `replyId`. O workflow passa somente essa referência à activity de post ou de cancelamento; texto, nomes de anexos e conteúdo não entram no histórico, em logs nem em telemetria.
- A chave identifica workspace, pessoa, conversa, run e resposta. Expira em sete dias, inclusive quando uma activity morre antes de entregar a referência. Esse é o limite de recuperação do buffer, não a retenção da conversa no Postgres.
- O post lê sem consumir, passa pelo gate e, após uma conclusão com sucesso, elimina os buffers daquele run. Uma repetição posterior usa o estado final persistido do run; nunca gera uma segunda mensagem nem precisa conservar o buffer.
- Apagar a conversa elimina os buffers dela após o commit. Uma geração em andamento confere novamente o acesso depois de guardar o buffer e elimina o que acabou de guardar se a conversa tiver sido apagada; assim a gravação tardia não desfaz a limpeza. Nenhum I/O do Valkey roda sob lock do banco.
- Se o buffer faltar antes de um post ainda autorizado, a activity falha sem postar texto vazio. Se o acesso tiver sido revogado, termina sem responder. Se o Valkey estiver indisponível na limpeza, a expiração continua sendo o limite; a falha não torna a conversa legível.
- O Output Checker não obtém texto pessoal do histórico (emenda ao ADR-0057). A P2 não oferece busca nem fontes e não o chama. A #800 deve definir a leitura privada da resposta e das fontes para o checker antes de habilitar citações.

## Alternativas rejeitadas

- **Texto no histórico:** contraria o ADR-0086; uma exclusão da conversa não o alcançaria.
- **Consumir antes do gate:** perderia a resposta se o worker morresse antes de gravá-la.
- **Manter sete dias após o post:** conserva conteúdo sem necessidade; o estado final no Postgres já garante a repetição.

## Consequências

O caminho pessoal mantém a privacidade e a repetição segura; depende do Valkey até o post. Uma interrupção maior que sete dias exige nova tentativa do usuário. As Rooms continuam com o transporte existente. A busca pessoal precisa completar o caminho do checker na #800.

## Como é conferido

`metis-personal-chat.wf.test.ts` confere histórico decodificado sem conteúdo, resposta, Stop, retry e exclusão durante geração. Os testes de `personal-run-replies` conferem limpeza após post, repetição e exclusão, inclusive geração tardia, em Postgres e Valkey reais.

## Quando rever

Se uma execução precisar retomar um post depois de sete dias, se o Valkey perder buffers em operação ou antes de entregar busca e citações pessoais (#800).

## Em linguagem simples

A resposta privada fica num armazenamento temporário enquanto é preparada e enviada. O serviço de execução só guarda uma referência. Depois da entrega, ou quando você apaga a conversa, essa cópia é removida; se um trabalho for abandonado, ela expira em até sete dias.
