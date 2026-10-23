# ADR-0052: A prova dos connectors contra o Notion e o Drive reais é um comando fora do `verify`, que compara o formato das respostas com o dos fakes e prepara o conteúdo com credenciais de escrita só suas

Status: proposta
Data: 2026-10-22
Origem: #260. Aplica o ADR-0007 (só se simula o que é de terceiros) e o ADR-0043 (o cofre renova o token), e confere os fakes do ADR-0049 e do ADR-0050.

## Contexto

Os connectors e o OAuth foram feitos contra fakes com respostas gravadas (#2). A #260 pede que um comando, fora do CI, rode as quatro operações (carga, edição, criação, exclusão) nas duas fontes reais e a renovação do token do Google, e compare com os fakes, sem segredo no repositório. O Ágora só lê (`drive.readonly`, integração do Notion só leitura), mas a prova precisa escrever nas contas de teste. E o relatório vai para a issue, então não pode levar conteúdo.

## Decisão

- **Um comando à parte:** `bun run proof:sources` (`apps/connectors/src/proof/`), fora do `bun run verify` e do CI. Sem uma variável, sai com código 2 e lista as que faltam, pelo nome; `--check` só confere as variáveis e não chama nada. Os tokens vêm do ambiente, de `~/.config/agora/real-sources.env` (fora do git, `600`) e do `.env` do checkout, nessa ordem; o roteiro de como obtê-los está em `docs/real-sources-proof.md`, e `bun run proof:login` faz o consentimento de cada token sem o Ágora rodando.
- **Os dois lados pelo mesmo código:** os mesmos passos rodam contra os serviços reais e contra os fakes dos testes, no mesmo processo, pelos adapters e pela leitura dos próprios Connectors (`notion/read.ts`, `drive/read.ts`): o que os passos conferem é o que o sync usa, inclusive o que os ciclos da #252 e da #254 leem (a busca das páginas editadas e as mudanças do Drive). A renovação do token é a do cofre (formulário com o cliente e o refresh token), e o lado dos fakes é um Google OAuth falso com a resposta do fake do cofre (`testing/oauth/google-token.json`).
- **Comparação por formato:** cada chamada passa por um proxy local que guarda, por rota e status (`GET /v1/pages/:id 200`), só os caminhos dos campos e os tipos; os nomes das colunas de uma base do Notion (`properties`) viram `*`. A prova falha no que o serviço real respondeu e os fakes nunca (campo, tipo ou rota). O que só os fakes têm é informado e não falha: o conteúdo gravado neles é mais variado que o de uma execução. O relatório só nomeia campos que os fakes respondem; um campo só do serviço real aparece como contagem no último caminho conhecido, porque o nome é texto do provedor e pode ser qualquer coisa, até um segredo devolvido como chave.
- **Token recusado é pausa, não erro (ADR-0051):** cada fonte confere que uma chamada com um token que o serviço recusa chega ao adapter como `unauthorized`, o único código que põe o connector em `needs_reconnecting` e faz o sync esperar sem tirar nada do Core; e, antes de escrever qualquer conteúdo, que o Notion aceita o token do Ágora. Recusado, a prova diz uma vez que um connector com esse token esperaria a reconexão, e não lê nem escreve mais nada naquela fonte.
- **Escrita separada, com a menor permissão:** no Notion, uma integração interna do workspace de teste, só com ler, inserir e atualizar conteúdo, sem dados de usuário, com acesso só à página da prova. No Google, um cliente OAuth Desktop só da prova, no mesmo projeto, com o escopo `drive.file`, que só vê e muda o que ele mesmo criou. Cada execução escreve só marcadores da execução, numa página ou pasta própria, e as tira no fim.
- **Relatório sem conteúdo:** Markdown com os passos, as rotas, os caminhos e os tipos, e os problemas pelo código do adapter ou pela mensagem com o que parece id trocado por `:id`. Vai como comentário na #260.
- **Fora da prova:** a extração de texto de PDF, DOCX e PPTX usa o Core falso, porque é do Core e tem os testes dele; o fluxo de autorização com retorno pelo navegador fica na demonstração (#262).

## Alternativas rejeitadas

- **A prova no CI, com segredos no GitHub:** a issue a põe fora do CI; os refresh tokens de um app em modo Testing vencem em 7 dias e o CI falharia sozinho, e um segredo de escrita nas contas ficaria no repositório remoto.
- **Comparar valores, ou respostas inteiras gravadas:** as contas reais têm outro conteúdo que os fakes, e o relatório levaria texto das contas para a issue.
- **Escrever com as credenciais do Ágora:** a integração e o escopo do Ágora são só leitura (#239), e alargá-los para a prova daria escrita ao produto.
- **`drive` ou `drive.readonly` mais `drive.file` num cliente só, para a escrita:** `drive` muda qualquer arquivo da conta; um cliente só misturaria o token de leitura do Ágora com o de escrita.
- **Obter os tokens pelo Ágora rodando, conectando as fontes na tela:** o refresh token fica cifrado no cofre, que não o entrega (ADR-0043), e a prova precisa renová-lo ela mesma.
- **Rotas de escrita nos fakes, para testar os writers reais:** seria uma API de escrita falsa que nada confere; os writers são provados na execução real, onde qualquer recusa falha a verificação com a rota e o status.

## Consequências

- Mais fácil: quando o Notion ou o Google mudarem uma resposta, a próxima prova diz a rota e o campo; o fake é regravado com o caminho certo.
- Mais difícil: a prova depende dos tokens na máquina de quem roda, e os do Google vencem a cada 7 dias enquanto o app estiver em modo Testing.
- Proibido: token, id, título ou texto das contas no repositório, no relatório ou na saída dos comandos; escrever nas contas de teste com as credenciais do Ágora.

## Como é conferido

- `apps/connectors/src/proof/*.test.ts`, no `bun run verify`: a prova roda com fakes dos dois lados e passa (`run.int.test.ts`); um campo só do lado real falha, por rota e caminho; uma exclusão que o lado real não mostra falha a verificação, no Notion e no Drive; uma resposta cortada depois dos cabeçalhos falha a verificação e os writers ainda limpam o conteúdo; uma recusa de token contada como outra coisa que não `unauthorized` falha a prova, no Notion e no Drive; um token do Ágora que o Notion recusa vira uma única verificação, com a pausa, e nada é escrito; um token de writer com quebra de linha não chega ao relatório; um refresh token recusado falha a renovação e o Drive não é lido; o relatório não leva token, id nem texto, nem o nome de um campo que os fakes não respondem (`report.unit.test.ts`, e o segredo devolvido como nome de campo em `main.int.test.ts`); o comando sem segredos sai com 2 e nomeia as variáveis, lê o arquivo fora do git e o `.env` do checkout, e `--check` não chama nada (`main.int.test.ts`); o formato não leva valores e a rota não leva ids (`shape.unit.test.ts`); o problema de uma verificação não leva segredo que o comando conhece, inteiro ou por linha, de qualquer comprimento, nem cabeçalho `Authorization`, `Bearer` ou parâmetro `access_token`, `refresh_token` e `client_secret` (`checklist.unit.test.ts`); o proxy não muda o que o adapter recebe, e uma resposta cortada chega ao adapter como falha de rede (`recording-proxy.int.test.ts`); a renovação é a do cofre (`google-token.int.test.ts`); os endereços de consentimento pedem os escopos certos (`oauth-login.unit.test.ts`).
- A execução contra as contas reais é à mão, pelo roteiro de `docs/real-sources-proof.md`; o relatório vai na #260.

## Quando rever

Quando o app do Google sair do modo Testing (os tokens deixam de vencer em 7 dias e a prova pode ganhar agenda), quando o épico pedir a prova no CI, ou quando uma fonte nova entrar.

## Em linguagem simples

Os testes do Ágora conversam com imitações do Notion e do Google Drive. Este comando confere, de vez em quando e à mão, que as imitações respondem como os serviços de verdade: ele faz as mesmas operações nos dois e compara só o formato das respostas, nunca o conteúdo. Para criar e apagar coisas nas contas de teste, ele usa chaves próprias, que só mexem no que a própria prova cria, e não as do Ágora, que só leem. O custo é o fundador entrar uma vez nas contas de teste para gerar as chaves, e de novo a cada 7 dias enquanto o app do Google estiver em teste.
