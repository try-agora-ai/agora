# `@vibeconferencing/calls`, vendorizada

Origem: <https://github.com/wanderingstan/vibeconf-app/tree/5f03e0e78d3ff5707b60a1a4729790d0ffbfe57f/packages/calls>, versão `0.1.0-alpha.3`, licença MIT (`LICENSE`, de Stan James). É a cópia da POC `meet-talk` (commit `4c62544`), já com a correção da POC (`inCallToolbarPresent` usa `findPeopleButton()`; é o `vendor.patch` do spike #1229).

O que ficou de fora, de propósito (#1243, ADR-0144):

- o SDK de voz do Twilio (`providers/vendor/`, licença própria) e os provedores de telefone, WhatsApp e Telegram (`providers/twilio-*`, `whatsapp-provider.js`, `telegram-*`), que só rodam no host Electron; `providers/whatsapp-call.js` ficou porque `core/call-target.js` o lê para reconhecer links;
- o host Electron (`hosts/electron/`), a gravação (`recording/`, que pede o ffmpeg), os exemplos, a suíte de conformidade, os diagramas e os scripts;
- no `package.json`: as dependências de desenvolvimento e os `exports` do que saiu.

Uma segunda alteração é nossa, em `hosts/playwright/index.js` (#1243, critério "nunca contorna detecção de bot", ADR-0144): saíram o `ignoreDefaultArgs: ['--enable-automation']` e o `--disable-blink-features=AutomationControlled`, que escondiam a marca de automação do Chrome (`navigator.webdriver`). O Chrome do gateway se mostra automatizado; se o Meet o recusar por isso, a recusa vira `denied` e a Room vê o motivo. Para voltar ao comportamento original, só com decisão do fundador, reponha as duas linhas.

Nenhum outro arquivo foi alterado. Só `apps/meeting-gateway/src/adapters/browser/` importa este pacote (regra no `biome.json`). Para atualizar: copie `packages/calls` do commit novo, tire o mesmo conjunto, reaplique a correção se ela ainda não estiver lá e atualize o commit acima.
