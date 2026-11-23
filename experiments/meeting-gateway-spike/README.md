# meeting-gateway-spike

Spike da [#1229](https://github.com/try-agora-ai/agora/issues/1229): a POC `meet-talk` (try-agora-ai/meet-talk, commit `4c62544`) num contêiner Linux, com Chrome com janela sob Xvfb, num serviço temporário do Railway de staging. O objetivo é medir e decidir se o Railway serve ao `apps/meeting-gateway` (análise em `~/brain/20-agora/agora/raw/2026-11-23-agent-em-reunioes-externas.md`). Não é código de produto e não vira dependência de nada.

## O que mudou em relação à POC

A POC original não foi alterada. Esta cópia tem o mínimo para o servidor e para as medidas:

- **Biblioteca.** `@vibeconferencing/calls` (MIT) não é copiada para o monorepo: `scripts/fetch-vendor.sh` baixa o commit `5f03e0e` do repositório original, confere o sha256 e aplica a correção da POC (`vendor.patch`, a admissão pelo botão People com `aria-labelledby`).
- **Navegador.** Google Chrome por padrão (canal `chrome`); `AGORA_BROWSER_EXECUTABLE=/usr/bin/chromium` troca pelo Chromium. Os dois estão na imagem.
- **Sandbox do Chrome.** A biblioteca mantém o sandbox ligado e a imagem roda como o usuário `node`. Num contêiner sem user namespaces (o Docker com o seccomp padrão, e talvez o Railway), o Chrome não sobe com sandbox; `AGORA_CHROME_NO_SANDBOX=1` o desliga. O spike registra qual dos dois o Railway aceitou.
- **Sem capturas de tela.** A admissão pode acontecer antes de a biblioteca avisar, então qualquer captura poderia mostrar a sala. O diagnóstico de uma entrada que falhou vem do código de erro da biblioteca (`ui-changed`, recusa), que vai para o log sem conteúdo.
- **Modo servidor** (`AGORA_SPIKE_SERVER=1`, ligado na imagem): `--transcribe` e `AGORA_TRANSCRIBE` são recusados, os links citados pela busca não vão para o log e a janela não é minimizada (no Xvfb ninguém a vê, e minimizada o Chrome atrasa os timers da página).
- **Medidas**, uma linha `metric {json}` por medida, só números, estados e ids:
  - `audible-latency`: do último trecho com voz no áudio da sala que chega ao bot até a primeira amostra audível da voz do agent no microfone virtual, medido no relógio de áudio da página. É a latência percebida menos a ida e a volta pela rede do Meet.
  - `response` e `acknowledgement`: o número que a POC já media (fim de turno detectado pela OpenAI até o começo do áudio).
  - `transport`: a cada 15 s, o par ICE escolhido de cada conexão WebRTC (Meet e OpenAI): `udp` ou `tcp`, e `relay` com o protocolo até o TURN. Sem endereços.
  - `resources`: a cada 10 s, CPU (em núcleos) e RSS por grupo (navegador, node, Xvfb), lidos do `/proc`, e o total do contêiner pelo cgroup (`container`, que não conta duas vezes a memória compartilhada entre os processos do Chrome; no resumo, o campo `rssMb` do `container` é essa memória).
  - `usage`: os contadores de uso da Realtime, da transcrição e da Responses API, que `prices.json` converte em dólares.

## Rodar no Railway (staging)

Todo comando leva `--environment staging`. O serviço não tem domínio; a chave vem da variável `OPENAI_API_KEY=${{api.OPENAI_API_KEY}}` e nunca é impressa. No Railway o Chrome não sobe com sandbox (`sandbox/linux/services/credentials.cc: Permission denied`), então o serviço leva `AGORA_CHROME_NO_SANDBOX=1`.

A reunião começa por uma variável do serviço, não por `railway ssh`, que exigiria cadastrar uma chave SSH na conta do Railway. Cada mudança de variável reimplanta o contêiner (a mesma imagem, sem novo build), o que encerra a reunião anterior com SIGTERM. Quando a reunião acaba, o contêiner fica ocioso e não volta a entrar.

```sh
railway up --service meeting-gateway-spike --environment staging --detach
railway variable set 'AGORA_SPIKE_MEET_URL=https://meet.google.com/abc-defg-hij' --service meeting-gateway-spike --environment staging
railway variable set 'AGORA_SPIKE_BROWSER=chromium' --service meeting-gateway-spike --environment staging   # ou delete para voltar ao Chrome
railway logs --service meeting-gateway-spike --environment staging > .local/reuniao-a.log
node scripts/summarize.mjs .local/reuniao-a.log
railway variable delete AGORA_SPIKE_MEET_URL --service meeting-gateway-spike --environment staging         # sai da reunião
```

O log do Railway só recebe linhas `metric`, estados e códigos de erro (modo servidor); `summarize.mjs` ignora o resto.

## Rodar local

```sh
scripts/fetch-vendor.sh && npm ci --ignore-scripts
node --test
```
