# Prova dos connectors contra o Notion e o Drive de verdade

A #260 confere que os fakes dos Connectors (`apps/connectors/src/testing/`) dizem a verdade. O comando `bun run proof:sources` roda, contra as contas de teste da #239, a carga inicial, a edição, a criação e a exclusão nas duas fontes e a renovação do token do Google, pelo código dos próprios Connectors, e roda os mesmos passos contra os fakes. O relatório diz o que cada passo viu e as diferenças de formato entre as respostas reais e as dos fakes, por rota e por caminho de campo, sem valor nenhum das contas. Ele fica fora do `bun run verify` e do CI.

Este documento tem duas partes: o que o fundador faz uma vez para obter os tokens, e como a prova roda depois.

## O que a prova precisa e por quê

O Ágora só lê: a integração do Notion tem só leitura e o cliente do Google pede `drive.readonly` (#239). A prova precisa criar, editar e apagar conteúdo nas contas de teste, então ela tem um caminho de escrita só para preparar o teste, separado do Ágora e com a menor permissão que dá:

| Variável | O que é | De onde vem |
| --- | --- | --- |
| `CREDENTIALS_GOOGLE_CLIENT_ID` e `_SECRET` | O cliente OAuth "Agora local dev" do Ágora | O `.env` do checkout principal (#239); a prova lê de lá, não copia |
| `PROOF_GOOGLE_REFRESH_TOKEN` | O refresh token do Ágora na conta de teste, com `drive.readonly`: é com ele que a prova lê o Drive e renova o token | Passo 5 |
| `PROOF_GOOGLE_WRITER_CLIENT_ID` e `_SECRET` | Um cliente OAuth só da prova, do tipo Desktop, com o escopo `drive.file`: ele só vê e muda os arquivos que ele mesmo criou | Passo 4 |
| `PROOF_GOOGLE_WRITER_REFRESH_TOKEN` | O refresh token desse cliente na conta de teste | Passo 6 |
| `PROOF_NOTION_ACCESS_TOKEN` | O access token da integração pública "Ágora", só leitura | Passo 3 |
| `PROOF_NOTION_WRITER_TOKEN` | O token de uma integração interna do workspace de teste que lê, insere e atualiza conteúdo, com acesso só à página da prova | Passo 2 |
| `PROOF_NOTION_ROOT_PAGE_ID` | O id da página da prova, compartilhada com as duas integrações | Passo 1 |

Os tokens ficam só na máquina, no arquivo `~/.config/agora/real-sources.env`, fora do git, com permissão `600` (outro caminho: `AGORA_REAL_SOURCES_FILE`). Os clientes do Ágora continuam só no `.env` do checkout principal; o comando os lê de lá quando `AGORA_ENV_FILE` aponta para ele. Nenhum token vai para o repositório, para o relatório ou para a saída do comando: os comandos escrevem só o nome da variável.

## O que o fundador faz, uma vez

Tudo no navegador em que as contas de teste estão: a conta Google tryagora1923@gmail.com e o workspace "Agora's Space" do Notion. Os comandos rodam num checkout com o código da #260 (até o merge, o worktree `agora-wt-260`; depois, qualquer checkout da `development`). `AGORA_ENV_FILE` aponta para o `.env` do checkout principal, onde estão os clientes; no próprio checkout principal ele não é preciso.

0. **O arquivo dos tokens.** Num terminal:

   ```sh
   mkdir -p -m 700 ~/.config/agora
   touch ~/.config/agora/real-sources.env
   chmod 600 ~/.config/agora/real-sources.env
   ```

   Confira também que o `.env` do checkout principal tem os quatro clientes preenchidos: `CREDENTIALS_GOOGLE_CLIENT_ID`, `CREDENTIALS_GOOGLE_CLIENT_SECRET`, `CREDENTIALS_NOTION_CLIENT_ID` e `CREDENTIALS_NOTION_CLIENT_SECRET`. Se o do Notion estiver vazio, copie o "OAuth Client Secret" da integração pública "Ágora" (https://www.notion.so/profile/integrations, "Ágora", aba "Configuration") para ele, no próprio `.env`.

1. **A página da prova, no Notion.** No workspace "Agora's Space", crie uma página no topo da barra lateral (fora de outra página), por exemplo "Ágora: prova dos connectors". Ela fica vazia: cada execução da prova escreve uma página dentro dela e a põe na lixeira no fim. Copie o endereço da página (menu `•••`, "Copy link"); o id são os 32 caracteres do fim do endereço. Acrescente ao arquivo:

   ```
   PROOF_NOTION_ROOT_PAGE_ID=<os 32 caracteres>
   ```

2. **A integração de escrita, no Notion.** Abra https://www.notion.so/profile/integrations, "New integration":
   - Nome: "Ágora prova (escrita)"; workspace: "Agora's Space"; tipo: **Internal**.
   - Em "Capabilities", marque só **Read content**, **Update content** e **Insert content**. Desmarque os comentários e escolha **No user information**.
   - Em "Access", dê acesso só à página da prova (passo 1), e a nada mais.
   - Copie o "Internal Integration Secret" e acrescente ao arquivo:

     ```
     PROOF_NOTION_WRITER_TOKEN=<o secret>
     ```

3. **O token de leitura do Ágora, no Notion.** Com o servidor web do Ágora parado (a porta 5173 precisa estar livre, é o redirect registrado na #239), rode:

   ```sh
   AGORA_ENV_FILE=/home/acer-nitro/work/agora/.env bun run proof:login notion
   ```

   O comando imprime um endereço. Abra-o no navegador logado no Notion de teste. Na tela da integração "Ágora", escolha o workspace "Agora's Space" e, na lista de páginas, marque a página da prova (as que já estavam podem continuar). Aceite. O navegador volta para `localhost:5173`, a página diz "Done", e o comando escreve `Saved PROOF_NOTION_ACCESS_TOKEN to …`.

4. **O cliente de escrita, no Google.** Em https://console.cloud.google.com, na conta ÁGORA COMPANY, projeto `agora-dev-512219`, abra "Google Auth Platform":
   - "Data Access", "Add or remove scopes": acrescente `https://www.googleapis.com/auth/drive.file` ("See, edit, create, and delete only the specific Google Drive files you use with this app") e salve. O `drive.readonly` do Ágora continua lá.
   - "Audience": confira que tryagora1923@gmail.com continua como usuário de teste.
   - "Clients", "Create client": tipo **Desktop app**, nome "Agora proof writer". Copie o Client ID e o Client secret e acrescente ao arquivo:

     ```
     PROOF_GOOGLE_WRITER_CLIENT_ID=<o client id>
     PROOF_GOOGLE_WRITER_CLIENT_SECRET=<o client secret>
     ```

   O cliente Desktop aceita qualquer porta de `127.0.0.1` como redirect, sem cadastro. O cliente "Agora local dev" do Ágora não muda.

5. **O token de leitura do Ágora, no Google.** Com a porta 5173 livre:

   ```sh
   AGORA_ENV_FILE=/home/acer-nitro/work/agora/.env bun run proof:login google
   ```

   Abra o endereço no navegador, entre como **tryagora1923@gmail.com**. O Google avisa que o app não foi verificado (ele está em modo Testing): "Continue". Aceite a leitura do Drive. O comando escreve `Saved PROOF_GOOGLE_REFRESH_TOKEN to …`.

6. **O token de escrita, no Google.**

   ```sh
   AGORA_ENV_FILE=/home/acer-nitro/work/agora/.env bun run proof:login google-writer
   ```

   Abra o endereço, entre de novo como **tryagora1923@gmail.com**, "Continue" no aviso, e aceite o acesso só aos arquivos que o app cria. O comando escreve `Saved PROOF_GOOGLE_WRITER_REFRESH_TOKEN to …`.

7. **Conferir, sem chamar nada.**

   ```sh
   AGORA_ENV_FILE=/home/acer-nitro/work/agora/.env bun run proof:sources -- --check
   ```

   A saída esperada é `Every variable of the proof is set. Nothing was called.` Se faltar algo, o comando lista as variáveis pelo nome e sai com código 2.

8. **Avisar o orquestrador** que os tokens estão no lugar. Os refresh tokens do Google de um app em modo Testing vencem em 7 dias: a prova tem de rodar dentro desse prazo, ou os passos 5 e 6 se repetem.

## Como a prova roda

```sh
AGORA_ENV_FILE=/home/acer-nitro/work/agora/.env bun run proof:sources -- --report "$(mktemp)"
```

O caminho do `--report` é relativo a `apps/connectors`; o `mktemp` dá um absoluto. Saída 0: passou. Saída 1: algum passo falhou ou o serviço real respondeu algo que os fakes nunca responderam. Saída 2: falta uma variável.

- **Notion:** sob a página da prova, a execução cria uma página com título, parágrafo e lista, uma página filha e uma base de dados com uma linha. Lê a raiz e tudo abaixo dela, como a carga inicial do sync; acrescenta um parágrafo na página filha e na linha (edição); cria uma página e uma linha (criação); põe as duas na lixeira (exclusão: a API do Notion não apaga de vez). Depois de cada passo, lê como o sync lê, e, depois da edição e da criação, procura as páginas na busca das editadas por último, que é o que o ciclo da #252 lê. No fim, a página da execução vai para a lixeira.
- **Google Drive:** renova o access token do Ágora no servidor do Google, como o cofre faz, e compara a resposta com a do fake do cofre. No topo do Meu Drive, cria uma pasta com um Doc, uma Sheet, um Slides, um PDF, um DOCX, um PPTX, um CSV, um MD, um TXT, um PNG (que a Library ignora) e uma subpasta com um TXT. Lê a pasta como a carga inicial; edita o MD; cria um Doc; põe o Doc na lixeira e apaga o TXT de vez. Depois de cada passo, lê como o sync lê e confere as mudanças do Drive, que é o que o ciclo da #254 lê. No fim, a pasta é apagada de vez.
- **O que é comparado:** cada resposta passa por um proxy local que guarda só os caminhos dos campos e os tipos, por rota (`GET /v1/pages/:id 200`). Falha o que o serviço real respondeu e os fakes nunca: um campo, um tipo ou uma rota. O que só os fakes têm é informado e não falha, porque o conteúdo gravado nos fakes é mais variado que o da execução. A extração de texto de PDF, DOCX e PPTX usa o Core falso: ela é do Core, conferida nos testes dele, não das fontes.
- **Token recusado:** em cada fonte, a prova chama o serviço com um token que ele recusa e confere que a recusa chega como `unauthorized`, que é o que faz o sync esperar em `needs_reconnecting` (#255) em vez de terminar em erro. Se o Notion recusar o próprio token do Ágora, o relatório diz isso uma vez ("Notion takes the Ágora's token"), nada é escrito no Notion, e o passo 3 acima dá um token novo.
- **O relatório** vai como comentário na #260. Ele não tem token, id, título nem texto das contas: a comparação de formatos leva só nomes de campos que os fakes da prova respondem (a lista sai deles, a cada execução), que passam por um padrão seguro, e tipos de um vocabulário fechado (`string`, `number`, `boolean`, `object`, `array`, `null`, `not json`). Um campo que só o serviço real tem aparece como contagem, sem o nome ("1 field only the real service has, at `$`"), e continua reprovando a prova: o fake precisa ser atualizado. O que foge do padrão aparece como "out of the safe form", e os nomes passam ainda pela limpeza de segredos. O texto livre, como o problema de uma verificação, sai limpo dos segredos da execução.
- **Erro inesperado:** se um dos dois comandos parar num erro que não previa, ele escreve só uma mensagem própria e sai com código 1, sem o texto, a pilha nem a causa do erro, que podem trazer o que o outro lado mandou.

## Para desfazer

- Notion: em https://www.notion.so/profile/integrations, apague a integração "Ágora prova (escrita)"; a página da prova pode ir para a lixeira.
- Google: em https://myaccount.google.com/permissions, na conta de teste, remova o acesso dos dois apps; no console, apague o cliente "Agora proof writer" e tire o `drive.file` de "Data Access".
- Na máquina: `rm ~/.config/agora/real-sources.env`.
