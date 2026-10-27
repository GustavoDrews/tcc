# Atualização remota de firmware controlada on-chain

> Implementado na `v0.20.0` (branch `feat/ota-remoto`, integrado à `main` em 2026-10-20). Muda a interface pública do `EnergyRegistry` em relação à `v0.19.0` (ver §7).

## 1. Objetivo

A distribuidora **propõe**, pelo dApp Distributor, qual firmware cada medidor executa e de quanto em quanto tempo ele envia a leitura consolidada. O **cliente decide** no dApp Client, com a própria carteira, e o contrato impõe a decisão (§2.1). O ESP32 obedece ao valor vigente, instala só o binário cujo SHA-256 coincide com o hash registrado no contrato, volta sozinho para a imagem anterior se a nova não funcionar e informa on-chain a versão em execução.

Isso cobre os objetivos específicos 4 (OTA), 6 (rollback e anti-rollback) e 11 (identidade do software executado), dentro dos limites da §6.

## 2. Fluxo

```text
Operador     pio run (FIRMWARE_VERSION=1.1.0) → publish-firmware.py 1.1.0 → OTA serve /firmware/10100.bin, imprime sha256
Distributor  Firmware > Registrar versão (hash calculado do .bin no navegador) → Autorizar → Configurar medidor (versão alvo, intervalo)
ESP32        no boot: SHA-256 da própria imagem lida da flash (§2.2)
ESP32        a cada 5 min, mTLS: POST /device-config {"runningFirmwareVersion": 10000, "runningFirmwareSha256": "<64 hex>"}
Oracle       lê getMeter + getFirmware + reportIntervalSeconds e responde de imediato
             {targetFirmware: {version, sha256, securityVersion} | null, reportIntervalSeconds};
             depois, se a versão ou o código declarados mudaram → tx reportRunningFirmware(meterId, versão, hash)
ESP32        aplica o intervalo (NVS); se alvo ≠ atual e securityVersion ≥ piso local → GET /firmware/10100.bin no OTA,
             SHA-256 calculado durante a gravação, comparado com o hash on-chain → Update.end → reboot
Novo boot    imagem em PENDING_VERIFY; o primeiro /device-config com 200 marca a imagem como válida;
             sem sucesso em 10 min (ou crash antes) → o bootloader volta para a imagem anterior,
             que marca a versão como falha e não a reinstala
```

**Versão.** No contrato a versão é `uint256`; em firmware, script e dApp ela é `major * 10000 + minor * 100 + patch` (`1.1.0` → `10100`, minor e patch até 99). As três implementações são `encodeVersion` (`firmware/esp32/src/ota_version.cpp`), `encode_version` (`services/ota/scripts/publish-firmware.py`) e `parseFirmwareVersion`/`formatFirmwareVersion` (`apps/distributor/src/meters/firmware.ts`), cada uma com teste.

### 2.1 Governança e consentimento do cliente

Cada medidor pode estar numa versão diferente: o catálogo é global, mas a versão vigente é por medidor. Enquanto o medidor **não tem cliente** (instalação), a distribuidora define versão e intervalo diretamente. Depois que um cliente é associado, qualquer mudança passa por **proposta**:

```text
Distribuidora                 Contrato (EnergyRegistry)                       Cliente (carteira própria)
proposeMeterFirmware ───────▶ proposta pendente (vigente não muda) ─────────▶ approveMeterFirmware  → vigente = proposta
proposeMeterReportInterval    eventos públicos de proposta e decisão          rejectMeterFirmware   → nada muda
cancelMeterProposals                                                          approve/rejectMeterReportInterval
                              segurança (nível maior que o vigente):
                              enforceableAt = proposta + 7 dias ────────────▶ não pode recusar; pode aprovar antes
                              após o prazo: enforceMeterFirmware (qualquer conta)
```

| Regra | Onde é imposta |
|---|---|
| Medidor com cliente não aceita `setMeterFirmware`/`setMeterReportInterval` (`CustomerConsentRequired`) | contrato |
| Só a carteira em `customerForMeter` aprova ou recusa (`NotMeterCustomer`) | contrato |
| A decisão leva a versão (ou o intervalo) que o cliente viu; se a distribuidora substituiu a proposta, reverte com `ProposalChanged` | contrato + dApp Client |
| Trocar um cliente já associado exige `proposeMeterCustomer` e 7 dias de aviso público (ou a anuência do cliente atual); a distribuidora não consegue colocar uma carteira própria como cliente para aprovar a própria proposta sem esse aviso | contrato + dApps |
| Versão comum: só muda com aprovação; nunca fica aplicável por prazo | contrato |
| Versão de segurança (`securityVersion` maior que o vigente) **ou substituta de uma versão vigente suspensa**: não recusável (`SecurityUpdateMandatory`); aplicável por qualquer conta após `SECURITY_UPDATE_NOTICE` = 7 dias (`NoticePeriodNotElapsed` antes) | contrato |
| Intervalo de envio: sempre exige aprovação | contrato |
| Versão revogada entre proposta e aprovação é recusada na aplicação | contrato (`_applyFirmware` revalida) |

**Ressalva (SC-2 da auditoria integral):** o consentimento vale contra terceiros e impede trocas instantâneas, mas não vincula a distribuidora. O owner controla o cadastro de clientes: com 7 dias de aviso público pode trocar o titular sem veto do cliente atual, e o novo titular passa a decidir as propostas. O abuso fica visível (`CustomerChangeProposed`, `CustomerAssigned`), não impedido.
| Cada versão tem notas públicas (`description`, até 160 bytes), exibidas ao cliente antes da decisão | contrato + dApps |
| Oracle e ESP32 só enxergam o valor **vigente** (`Meter.firmwareVersion`, `reportIntervalSeconds`) | Oracle (`getDeviceConfig`), teste de integração |

Todas as propostas e decisões emitem eventos (`FirmwareUpdateProposed/Approved/Rejected/Enforced`, `ReportIntervalProposed/Approved/Rejected`, `MeterProposalsCancelled`). Os dois dApps mostram esse histórico por medidor.

### 2.2 Código do firmware em execução

O ESP32 mede a própria imagem no boot (`runningImageSha256Hex` em `firmware/esp32/src/ota.cpp`):
1. `esp_ota_get_running_partition()` + `esp_image_get_metadata()` dão o tamanho da imagem (`image_len`: cabeçalho, segmentos, checksum e o SHA-256 anexado pelo esptool);
2. ele calcula o SHA-256 desses bytes da flash. São os mesmos bytes do `firmware.bin`, então o resultado coincide com o `firmwareHash` registrado da build publicada (`publish-firmware.py` imprime o mesmo valor). O serial mostra `[OTA] Running image SHA-256: <hex>`.

O valor segue em `runningFirmwareSha256` no `/device-config`. O Oracle valida o formato e encaminha. O contrato grava o hash em `runningFirmwareHash(meterId)` e emite `RunningFirmwareReported(meterId, version, imageHash, matchesRegistered)`.

**Bloqueio.** `isRunningFirmwareDivergent(meterId)` é verdadeiro quando o último hash informado é diferente de zero e diferente do `firmwareHash` da versão informada. Enquanto for verdadeiro, `recordReading` reverte com `RunningFirmwareMismatch`; o Oracle responde 422 e o firmware descarta a leitura. O consumo não se perde: o contador é cumulativo e entra na primeira leitura aceita. Um relato que confere libera o medidor automaticamente, e o histórico fica nos eventos.

Hash ausente (firmware anterior a esta mudança) é gravado como zero, "não informado", e não bloqueia. Assim, dispositivos antigos continuam recebendo a configuração e o OTA.

**Fluxo de bancada.** Uma build gravada por USB e não publicada tem um hash que não está registrado. Como o `secrets.h` é compilado no binário, cada build tem um hash próprio, e as leituras desse medidor passam a ser recusadas. Antes de usar um ESP32 físico:
1. publique a build (`publish-firmware.py <versão>`);
2. registre e libere a versão com esse hash;
3. atribua a versão ao medidor (ou proponha, se houver cliente).

O Seed registra a `1.0.0` com um hash fictício, então um ESP32 de bancada em `1.0.0` aparece como divergente.

**Os dApps.** O Client mostra em "Medidor" se o código confere com o publicado, com aviso quando diverge e os dois hashes nos detalhes técnicos. O Distributor trata a divergência como problema do medidor ("Software divergente"), em Medidores, Dispositivos e no Dashboard. Ele também marca a divergência na tabela de Firmware e mostra o resultado de cada relato no histórico.

## 3. Componentes

| Componente | Mudança |
|---|---|
| Contrato | `reportIntervalSeconds(meterId)` (0 = padrão do firmware, senão 60 s a 7 dias). `runningFirmwareVersion(meterId)`, `runningFirmwareHash(meterId)`, `isRunningFirmwareDivergent(meterId)` + `reportRunningFirmware(meterId, version, imageHash)` (Oracle; versão precisa estar registrada, pode estar revogada; divergência bloqueia leituras, §2.2). `Firmware.description`. Propostas e decisões da §2.1. O struct `Meter` não mudou. |
| Oracle | Rota `POST /device-config` no listener mTLS (`:3001`). A identidade vem só do certificado. Uma tx por mudança de versão, não por consulta. Alvo revogado não é oferecido. |
| OTA | Só distribui bytes: `GET /firmware/<versão>.bin`. Sem manifesto; tamanho via `Content-Length`, integridade via hash on-chain. |
| Firmware | `syncDeviceConfig()` a cada 5 min (serial `o` força). Antes do gate de calibração: um medidor em `REAL` sem calibração ainda pode receber correção. Piso anti-rollback e intervalo na NVS (namespace `ota`). Rollback pelo bootloader (`verifyRollbackLater()` + `esp_ota_mark_app_valid_cancel_rollback`). |
| Distributor | Página **Firmware dos medidores**: guia "Como funciona"; catálogo com notas; registro em dois passos (formulário → revisão antes de assinar; SHA-256 do `.bin` calculado no navegador, nada é enviado); liberar/suspender; por medidor: vigente × em execução × proposta, situação, propor/definir versão e intervalo, aplicar atualização de segurança após o aviso, cancelar propostas e histórico on-chain. |
| Client | Página **Atualizações** (com contador no menu e aviso na Início): versão atual e proposta com notas, selo de segurança com contagem regressiva, aprovar/recusar com confirmação, aplicar após o aviso e histórico de decisões. |

## 4. Regras de instalação no ESP32

`shouldInstallFirmware(running, target, targetSecurity, floor, failed)`:

- instala se `target ≠ running` e `targetSecurity ≥ floor`;
- **downgrade com o mesmo `securityVersion` é permitido**: é o rollback comandado pela distribuidora;
- o piso (`floor`) é `max(NVS, FIRMWARE_SECURITY_VERSION)` e só sobe depois que a imagem é confirmada; ele não depende do Oracle;
- **uma versão com hash divergente não é baixada de novo.** O hash on-chain de uma versão é imutável, então repetir só regravaria 1 MB da partição OTA a cada consulta. A versão fica marcada como falha;
- **falhas transitórias (rede, HTTP diferente de 200, download incompleto, gravação na flash) esperam antes de repetir** (B7). A NVS `ota` guarda a versão (`retryVer`), as falhas seguidas (`retryCnt`) e o horário da próxima tentativa (`retryAt`); a espera é 10 min na primeira falha e dobra a cada nova falha, até 6 h (`otaRetryDelaySeconds`). Uma versão alvo diferente não herda a espera, e uma instalação bem-sucedida limpa o contador. Wi-Fi ou NTP indisponíveis não contam como falha;
- antes de instalar, o contador de energia é gravado na NVS (`checkpointNow`), para o reboot não perder o consumo desde o último checkpoint periódico;
- **uma versão revertida não é reinstalada.** Antes do reboot o ESP32 grava a versão tentada na NVS. Se a imagem anterior volta a rodar, essa versão passa a ser a "falha" e é ignorada mesmo que continue como alvo; para tentar de novo, publique o build com outro número (ex.: novo patch). Isso evita o ciclo instalar → reverter → instalar.

No contrato, `setMeterFirmware` já rejeita versão com `securityVersion` menor que a atual do medidor (`SecurityVersionRegression`); o dApp desabilita essas opções.

## 5. Demonstração

1. Stack local: `./docker/scripts/up.sh`. A seed registra e libera `10000` (= `1.0.0`, o `FIRMWARE_VERSION` padrão) com hash fictício; o dispositivo nessa versão não baixa nada. Para demonstrar o consentimento, a seed também deixa pendentes: `1.1.0` comum + intervalo de 12 h para o medidor 1 (cliente A, conta Anvil #1) e `1.2.0` de segurança para o medidor 2 (cliente B, conta #2). Os hashes delas são fictícios, então um ESP32 real não deve recebê-las.
2. Gravar a `1.0.0` por USB e concluir o enrollment (`firmware/esp32/README.md`). Em ≤ 5 min o log mostra `[ORACLE] HTTPS response: 200` da configuração e o dApp passa a mostrar "Em execução: v1.0.0".
3. Nova versão:
   ```sh
   cd firmware/esp32
   PLATFORMIO_BUILD_FLAGS='-DFIRMWARE_VERSION=\"1.1.0\"' pio run -e esp32dev
   ../../services/ota/scripts/publish-firmware.py 1.1.0
   ```
4. Distributor → Firmware → **Nova versão** `1.1.0` (selecionar `.pio/build/esp32dev/firmware.bin` ou colar o `sha256` impresso, notas da versão) → Revisar → Registrar → **Liberar** → Gerenciar o medidor → **Enviar proposta**. Medidor ainda sem cliente: **Definir versão** aplica direto.
   - Client (carteira do cliente) → **Atualizações** → Aprovar atualização → Confirmar. Só então o Oracle passa a entregar a `1.1.0` ao ESP32.
   - Atualização de segurança: registrar com nível maior; o cliente não vê "Recusar". Para demonstrar o prazo sem esperar 7 dias numa chain local: `cast rpc evm_increaseTime 604800 && cast rpc evm_mine` e então "Aplicar agora" em qualquer dApp.
5. Esperado no serial: `[OTA] Installing version 10100`, `[OTA] SHA-256 matches the on-chain firmware hash`, reboot, `[OTA] New firmware pending verification…`, `[OTA] Firmware verified; rollback cancelled`. No dApp: "Atualizado".
6. Intervalo: Gerenciar → 2 minutos → Enviar proposta → o cliente aprova → `[REPORT] Interval: 120 s (set by distributor)` e leituras on-chain no novo ritmo.
7. Rollback comandado: propor de volta `v1.0.0` (mesmo nível de segurança) e o cliente aprovar.
8. Negativo: registrar uma versão com hash errado → `SHA-256 mismatch with the on-chain firmware hash; update aborted`, e o dispositivo segue na versão atual.
9. Rollback automático: publicar um build que não alcança o Oracle (ex.: `ORACLE_HOST` errado) → após 10 min, `[OTA] Firmware not verified in time; rolling back…`; a imagem anterior registra `Version … was rolled back; it will not be retried…`.

Os testes automatizados estão na §8. O resultado em hardware está na §9.

## 6. Limitações (honestidade acadêmica)

- **O hash chega via Oracle.** O ESP32 confia no Oracle (TLS com CA pinada e mTLS), que lê o contrato. Um Oracle comprometido pode indicar outro hash. Não há assinatura da distribuidora no binário nem verificação de assinatura no dispositivo.
- **Versão e código autodeclarados.** `runningFirmwareVersion` e `runningFirmwareHash` são o que o dispositivo diz executar. O hash é medido da flash pelo próprio firmware, mas é **automedição, não atestação**: sem Secure Boot ativo, um firmware adulterado pode informar o hash da build legítima, e omitir o campo evita o bloqueio (fica "não informado"). O ESP32 clássico não tem atestação remota em hardware. Com o Secure Boot V2 ativo, o bootloader só executaria imagens assinadas, e a medição ganharia base.
- **Secure Boot e hash:** no env `esp32dev_secureboot`, o `.bin` assinado tem um bloco de assinatura fora do `image_len`, então o hash medido não coincidiria com o SHA-256 do arquivo assinado. Ajustar a medição ou o registro é necessário antes de ativar o Secure Boot.
- **Secure Boot V2 segue preparado, não ativo**, e não há Flash Encryption. O rollback do bootloader foi ativado também em `sdkconfig.defaults` (env `esp32dev_secureboot`). No env `esp32dev`, o bootloader pré-compilado do Arduino-ESP32 2.0.17 já tem `CONFIG_BOOTLOADER_APP_ROLLBACK_ENABLE=y`; isso foi confirmado no `sdkconfig` do pacote, não em hardware.
- **O piso anti-rollback fica na NVS**, que não é armazenamento seguro: quem tem acesso físico pode apagá-lo. Anti-rollback em eFuse (`CONFIG_BOOTLOADER_APP_ANTI_ROLLBACK`) exige Secure Boot e não foi ativado.
- O servidor OTA não autentica o cliente e serve qualquer versão publicada a quem a pedir; o binário não é segredo.
- O critério de saúde é alcançar o Oracle: uma imagem correta instalada enquanto o Oracle está fora do ar por mais de 10 min também é revertida e marcada como falha. Para tentar de novo, publique o build com outro número de versão.
- O dApp não mostra que uma versão foi revertida: o medidor fica em "Atualização pendente" com a versão anterior em execução. O motivo aparece só no serial.
- **Descentralização limitada:** o consentimento é imposto pelo contrato e decidido pela carteira do cliente, mas a chain é um Anvil controlado pelo operador, e o owner controla o catálogo (registrar, liberar, suspender). Suspender uma versão vigente bloqueia as leituras do medidor até ele passar para outra versão. Por isso a substituta proposta para um medidor com a versão vigente suspensa é obrigatória: o cliente pode aprovar antes, mas não recusar, e ela pode ser aplicada após o aviso de 7 dias. Sem essa regra, uma recusa deixaria o medidor sem registrar leituras indefinidamente. As leituras ficam bloqueadas durante o aviso; o contador cumulativo preserva a energia do intervalo.
- A exceção de segurança é uma escolha de política: um cliente não pode bloquear indefinidamente uma correção de segurança, mas a vê com 7 dias de antecedência e com notas públicas.
- Os builds OTA devem ser `SIMULATION` ou `REAL`: um build `SENSOR_TEST` nunca consulta o Oracle e seria revertido no boot seguinte.

## 7. Migração da VPS

A interface pública muda (funções, eventos e erro novos). Pela regra de `vps-decide.sh`, um merge para `main` **não** reimplanta o contrato: Oracle e dApps novos passariam a chamar funções inexistentes no contrato antigo. Siga o roteiro de [`leitura-consolidada.md` §7](leitura-consolidada.md#7-migração-deliberada-só-com-autorização-explícita) (`vps-up.sh --fresh`, com autorização) **antes ou junto** do merge. Também é preciso regravar o ESP32 da VPS com um firmware desta versão, porque o firmware antigo consulta `/api/firmware/latest`, que não existe mais.

> **Situação:** a VPS foi migrada com `vps-up.sh --fresh` em 2026-10-21 e de novo em 2026-10-22 (`v0.23.0`), com autorização; registro em [`seguranca.md` §4](seguranca.md#4-estado-da-vps). Depois da migração de 2026-10-22 o ESP32-001 ainda não foi recadastrado.

## 8. Testes

| Camada | Teste |
|---|---|
| Contrato | `test_SetMeterReportInterval*`, `testFuzz_SetMeterReportInterval…`, `test_ReportRunningFirmware*`, `test_DivergentRunningFirmwareBlocksReadingsUntilMatchingReport`, `test_RunningFirmwareHash*`, `test_RegisterFirmwareStoresDescription…`, `test_DirectChangesRequireConsent…`, `test_CustomerApproves/Rejects…`, `test_SecurityUpdateCannotBeRefused…`, `test_ProposalRulesAndRevalidation…`, `test_ReportIntervalProposal…` em `contracts/test/EnergyRegistry.t.sol`; `test_SeedLeavesUpdatesWaitingForCustomers` em `DemoScenario.t.sol` |
| Oracle | `validateDeviceConfigPayload` (unitário, inclusive `runningFirmwareSha256`); integração: hash divergente → leitura 422 e relato que confere libera, hash ausente = não informado, proposta não aprovada nunca chega ao dispositivo, configuração servida, tx só na mudança, build não registrado, alvo revogado, versão acima de 32 bits, certificado desconhecido, resposta antes da confirmação (automine desligado), leitura com chain ociosa |
| OTA | download por versão, versão inexistente, caminhos não numéricos/traversal, `encode_version` |
| Firmware | `encodeVersion`, `shouldInstallFirmware` (inclusive versão com falha), mudança de intervalo sem reboot, limites, checkpoint antes de reboot planejado (`pio test -e native`) |
| Distributor | `meters/firmware.test.ts`, `pages/Firmware.test.tsx` (registro em dois passos, proposta × atribuição direta, aviso de segurança, aplicar após prazo, histórico); integração Anvil: atribuição direta recusada com cliente, proposta, aprovação pela carteira do cliente, cancelamento e histórico |
| Client | `pages/Updates.test.tsx` (aprovar, recusar, segurança sem recusa, aplicar após o aviso); integração Anvil no cenário do Seed: só o cliente decide, segurança não recusável nem aplicável antes do prazo, aprovação aplica e recusa mantém |

## 9. Teste em hardware (2026-10-19)

**Ambiente.** ESP32-WROOM-32 (ESP32-D0WD-V3 rev. 3.1, 4 MB) via USB, `ESP32-001`/medidor 1 já provisionado (NVS preservada). Stack isolada no host: Anvil próprio (`127.0.0.1:18600`, contrato novo, medidor registrado e chave pública provisionada pelo Oracle), Oracle e OTA do branch escutando em `192.168.0.110`. A stack Docker local não foi alterada.

**Segurança da execução.** eFuses lidos com `espefuse summary`: `ABS_DONE_0/1 = False` e `FLASH_CRYPT_CNT = 0`, ou seja, Secure Boot e Flash Encryption inativos e nada gravado. Antes da primeira gravação foi feito backup integral da flash (4 MB, `esptool read_flash`). Uma segunda leitura confirmou que só o setor `0xc000` (NVS em uso) mudou. Só o env `esp32dev` foi gravado; o `esp32dev_secureboot` **não** foi gravado, porque o bootloader dele gravaria eFuses no primeiro boot.

| # | Cenário | Resultado observado |
|---|---|---|
| 1 | `1.0.0` por USB → configuração | `200`; `runningFirmwareVersion = 10000` on-chain |
| 2 | Alvo `1.1.0` (hash correto) | download, `SHA-256 matches the on-chain firmware hash`, reboot, `pending verification`, `Firmware verified`; on-chain `10100` |
| 3 | Intervalo 120 s on-chain | `[REPORT] Interval: 120 s (set by distributor)` sem reboot; leituras on-chain a cada 2 min |
| 4 | Alvo `1.2.0` com hash errado registrado | `SHA-256 mismatch…; update aborted`; continuou em `1.1.0` |
| 5 | `1.1.0 → 1.2.1 → 1.2.2` | instalados e confirmados; contador contínuo (33 → 46 → 53 Wh) |
| 6 | Downgrade comandado `1.2.2 → 1.2.1` (mesmo nível) | instalado e confirmado; contador preservado (54,8 Wh) |
| 7 | `1.3.0` instalada e Oracle derrubado logo após o reboot | ~20 consultas falharam (`-1000`); após 10 min, `Firmware not verified in time; rolling back`; voltou para `1.2.1`, que registrou `Version 10300 was rolled back`. Com o Oracle de volta e a `1.3.0` ainda como alvo: `Target 10300 failed before…`, sem reinstalar |
| 8 | Alvo `1.4.0` com hash errado | `SHA-256 mismatch` e `will not be retried`; na consulta seguinte, `failed before`, sem novo download |
| 9 | Alvo `1.2.3` (código final) | instalado e confirmado; contador preservado (80,3 Wh); intervalo devolvido ao padrão (0 → 86400 s) |
| 10 | Intervalo 600 s com o Anvil sem blocos por 392 s | leitura aceita (`201`) depois da correção 5 abaixo |

**Defeitos encontrados no hardware e corrigidos** (todos com teste automatizado):

1. **Timeout de leitura de 1 s no ESP32** (anterior à `feat/ota-remoto`). No Arduino-ESP32 2.0.17, `WiFiClientSecure::setTimeout()` grava um `_timeout` próprio que esconde o do `Stream`, então `readStringUntil` usava 1 s, não os 5 s de `httpTimeoutMs`. Toda resposta que esperava a confirmação da transação (~1–3 s) virava `-1003`, e a leitura só era confirmada no reenvio idempotente. Correção: `static_cast<Stream &>(client).setTimeout(...)` em `transport.cpp` e `ota.cpp`. Depois dela, `201` na primeira tentativa.
2. **`/device-config` esperava a transação antes de responder.** Isso estourava o timeout e impediria a confirmação de uma imagem nova (rollback indevido). O Oracle agora responde primeiro e registra a versão depois (teste de integração com automine desligado).
3. **Reboot do OTA perdia energia** acumulada desde o último checkpoint (até 5 min). Correção: `checkpointNow()` antes de instalar (teste nativo).
4. **Hash divergente seria baixado e gravado a cada 5 min** para sempre. Agora marca a versão como falha.
5. **Leitura rejeitada com o Anvil ocioso** (anterior à `feat/ota-remoto`, também afeta a VPS). O Anvil não minera blocos sem transações, e `eth_call` em `latest` usa o timestamp do último bloco (medido: igual ao do último bloco, não ao relógio). O Oracle simulava `recordReading` em `latest`, então, com mais de 5 min sem blocos (`MAX_FUTURE_TIMESTAMP_SKEW`), uma leitura atual parecia "no futuro" e era rejeitada com `TimestampInvalid` antes de ser enviada. Com o período padrão de 24 h, isso acontece em praticamente toda leitura. Correção: simular com `blockTag: "pending"`, cujo timestamp é o relógio atual, o mesmo do bloco que será minerado. Teste de integração novo: `accepts a reading after the chain was idle longer than the timestamp skew`.

**Observação de migração.** O firmware antigo (`1.0.1`) não persistia o contador cumulativo. Ao trocar por este firmware, o contador recomeça em 0 e o contrato rejeita (`409 energy counter decreased`) até ele superar o último valor on-chain, o que aqui levou poucos minutos com a carga simulada. Em migração real, isso reforça o roteiro da `leitura-consolidada.md` §7 (contrato novo ou NVS limpa).

**Estado final do dispositivo:** firmware `1.2.3` (da `feat/ota-remoto`) na partição OTA ativa, NVS original preservada (identidades Ed25519/TLS, sequence) mais o namespace `ota` (piso 1, intervalo 0, versão com falha `10400`). Para voltar exatamente ao estado anterior, grave o backup (`esptool write_flash 0x0 <backup>`), que fica fora do repositório porque contém as chaves privadas.

**Não testado em hardware:** anti-rollback acima do piso local (exigiria subir o piso na NVS do dispositivo; coberto por testes nativos e do contrato) e o env `esp32dev_secureboot`.

