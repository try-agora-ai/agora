# Modelos de assinatura no dogfood interno

Decisão e risco: [ADR-0076](adr/0076-assinaturas-internas-pelo-pi.md). Uma conta dedicada por provider; um único Run Worker com uma réplica. Não use essa credencial em outro worker, CLI, máquina ou automação simultânea.

## Login e variáveis

1. Na máquina de confiança, na raiz do checkout, crie uma pasta privada fora do repositório e rode o CLI já instalado, passando o caminho absoluto do checkout:

   ```bash
   umask 077
   mkdir -p /caminho/privado/agora-login
   cd /caminho/privado/agora-login
   node /caminho/do/checkout/packages/domain/node_modules/@earendil-works/pi-ai/dist/cli.js login openai-codex
   node /caminho/do/checkout/packages/domain/node_modules/@earendil-works/pi-ai/dist/cli.js login anthropic
   ```

2. No Codex, escolha **Device code login (headless)** e conclua no navegador. Na Anthropic, use a conta dedicada e escolha **Browser login** ou **Copy code login (headless)**. O pi salva `auth.json` nessa pasta. Não o versione nem imprima o conteúdo em terminais compartilhados.
3. No gerenciador de ambiente, configure **somente o Run Worker** com `CODEX_OAUTH_CREDENTIAL` (o objeto JSON de `auth.json["openai-codex"]`) e/ou `ANTHROPIC_OAUTH_CREDENTIAL` (o objeto de `auth.json.anthropic`). Cada objeto contém `type: "oauth"`, `access`, `refresh` e `expires`, em milissegundos desde Unix epoch. Cada provider é opcional; ausente, seu modelo não aparece. Na API, habilite apenas `SUBSCRIPTION_PROVIDERS=openai-codex,anthropic` (ou um deles), sem transportar os tokens. API e worker precisam da mesma allowlist e dos mesmos providers habilitados.
4. Configure `SUBSCRIPTION_WORKSPACE_IDS` com os UUIDs dos workspaces internos, separados por vírgula, sem o prefixo `workspace_`. Na API e no worker, a allowlist deve coincidir. No worker, configure também `SUBSCRIPTION_CREDENTIALS_DIR` com um diretório privado em volume persistente, gravável pelo processo. O worker recusa a configuração de assinatura sem esse diretório. `OPENAI_API_KEY` continua obrigatória para os modelos de API e o Output Checker opcional.
5. Após transportar as credenciais, encerre o CLI de login. Inicie a API e uma única réplica do worker. Depois da primeira renovação, `<diretório>/openai-codex.json` e/ou `anthropic.json` são a fonte da verdade, com permissão `0600`; o ambiente é apenas semente. O arquivo é sincronizado antes do rename. Se a gravação falhar após o giro, o processo mantém o par em memória e conta erro de renovação: corrija o volume antes de reiniciar. Arquivo salvo corrompido é recusado, sem voltar à semente. Reinício preserva os arquivos. Para reconectar, pare o worker e substitua o arquivo pelo login novo; não restaure a semente antiga sobre um token girado.
6. Na partida, o worker lê cada credencial configurada e deriva a autenticação dela, como um Run faz, sem chamar o provider (#1072). Se não conseguir, ele não sobe: o log mostra `run worker refused to start` com o provider e a etapa (`credential` ou `oauth_auth`). Se conseguir, mostra `subscription auth ready` com os providers. A falha de um Run e a manutenção da memória da Room dizem a etapa em `reason` e em `modelFailure`, respectivamente (#1068).

## Prova manual com as contas reais

1. Como Owner do workspace permitido, crie um agent com **GPT-5.3 Codex (subscription)** e outro com **Claude Sonnet 4.6 (subscription)**. Adicione ambos a uma Room e mencione cada um. Confira as respostas e guarde os dois ids `run_…`.
2. Compare o painel de uso da OpenAI Platform antes/depois: o Run Codex não deve acrescentar cobrança de API. Evite outros pedidos à API durante essa comparação. O span `chat <modelo>` deve ter `agora.run.billing=subscription` e `gen_ai.provider.name` correspondente. O custo equivalente de API continua positivo nos Runs e conta nos tetos.
3. Em outro workspace fora da lista, abra o form: nenhum modelo de assinatura aparece. Os testes de integração cobrem o modelo forçado fora da lista, sem chamada ao provider.
4. Reinicie o worker preservando o volume; depois da validade expirar, confirme uma nova resposta. Monitore `agora.subscription.credentials.refreshes`, por `gen_ai.provider.name` e `agora.credentials.refresh.result` (`ok`/`error`). Nunca capture tokens em logs ou spans.
5. Para desligar, remova `SUBSCRIPTION_PROVIDERS` da API e as variáveis de credencial do worker e reinicie. O catálogo volta aos três modelos de API; agents já configurados com assinatura falham como modelo indisponível. Preserve o volume até decidir reconectar ou descartar a conta.

A prova real e a conferência de cobrança ficam com o fundador; testes falsos não comprovam elegibilidade da conta nem aceitação pelo provider.
