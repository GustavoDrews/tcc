# Segurança: postura atual, achados e pendências

Revisão estática e documental feita em 2026-10-20 sobre a `v0.20.0`. Este documento **não** declara o sistema seguro ou pronto para produção: ele registra o que está protegido, o que não está e os defeitos encontrados, com a correção proposta. Nenhum dos defeitos abaixo foi corrigido na revisão inicial. Cada correção muda comportamento, e algumas mudam a interface ou exigem reimplantar o contrato, então dependem de aprovação explícita. Depois da revisão foram corrigidos B1, B2, B4, B5, B6, B7, B8 e B9, um defeito novo (B10) foi achado e corrigido durante o reprovisionamento do ESP32 (§4), e outro (B11) foi achado e corrigido na revisão de segurança da entrada pública, em 2026-10-22. O B3 foi aceito como está. Nenhum achado da auditoria segue aberto; as limitações estruturais continuam na tabela abaixo e na §3.

## 1. Postura atual

| Protegido hoje | Pendente (roadmap) |
|---|---|
| mTLS (P-256) + assinatura Ed25519 por leitura | Calibração metrológica (hoje só de bancada) |
| Anti-replay (`sequence` persistente e estritamente crescente, imposta on-chain) | Sensor físico de tamper |
| Vínculo on-chain `deviceId` ↔ `meterId` ↔ chave pública; o URI SAN do certificado precisa coincidir | Secure Boot ativo (hoje só preparado) e Flash Encryption |
| Enrollment com token de uso único (só o hash é gravado) + prova de posse + CSR | OTA assinado (binário sem assinatura; hash entregue via Oracle) e anti-rollback em eFuse |
| OTA só instala binário com SHA-256 igual ao hash on-chain; rollback automático; piso de `securityVersion` | Atestação da versão em execução (hoje autodeclarada) |
| Código em execução (SHA-256 medido da flash) on-chain; leituras recusadas se divergir do publicado | Atestação do código: a medição é feita pelo próprio firmware (sem Secure Boot, pode mentir; omitir o hash não bloqueia) |
| Regras, consentimento do cliente (com ressalva abaixo) e latch de tamper impostos pelo contrato | Proteção contra extração física das chaves (NVS não é secure element) |
| Reenvio idempotente (timeout não duplica transação) | RPC Gateway sem autenticação (há limite por IP desde 2026-10-22) |

**Ressalva (SC-2 da auditoria integral):** o consentimento vale contra terceiros e impede trocas instantâneas, mas não vincula a distribuidora. O owner controla o cadastro de clientes: com 7 dias de aviso público pode trocar o titular sem veto do cliente atual, e o novo titular passa a decidir as propostas. O abuso fica visível (`CustomerChangeProposed`, `CustomerAssigned`), não impedido.

Pontos verificados no código e considerados adequados:

- **Firmware:** nenhum uso de `setInsecure()`; CAs fixadas para Oracle e OTA; exemplos de CA vazios fazem a conexão falhar em vez de cair para modo inseguro. Nenhuma chave privada é impressa.
- **Oracle:**
  - O listener de leituras usa `requestCert: true` e `rejectUnauthorized: true` (`services/oracle/src/server.ts`).
  - Tokens são comparados com `timingSafeEqual` e gravados com permissão `0600`.
  - O corpo das requisições é limitado a 32 KiB, e a chave privada do Oracle nunca é logada.
- **OTA:** o caminho é restrito a `/firmware/<dígitos>.bin` (sem path traversal; há teste) e o mínimo é TLS 1.2.
- **Contrato:** `payBill` segue checks-effects-interactions, e um revert na transferência desfaz o estado "pago". Não há `assembly`.
- **RPC Gateway:** a allowlist exclui métodos de conta desbloqueada e administrativos; há limites de corpo, lote e timeout, e um limite por IP de 1200 chamadas/min (429). Na VPS o IP vem do `X-Forwarded-For` definido pelo Caddy, que descarta o valor enviado pelo cliente. Em produção, 6 de 6 tentativas com cabeçalho forjado foram bloqueadas.
- **Entrada pública (Caddy, desde 2026-10-22):** só TLS 1.2/1.3 e certificados Let's Encrypt. Nas respostas: HSTS (sem `includeSubDomains`, por causa da CA própria de `oracle`/`ota`), `nosniff` e `Referrer-Policy`, sem `Server`/`Via`. Nos dApps também `X-Frame-Options: DENY`, `Permissions-Policy` e CSP com `script-src 'self'` e o hash do script de tema inline. O CI confere o hash. No Chromium, os dApps carregaram sem violação de CSP, e uma página de controle com CSP quebrada registrou a violação, o que mostra que o teste detecta bloqueios.
- **Repositório:** o CI verifica arquivos sensíveis versionados e valores com cara de segredo; `.gitignore` cobre `.env`, chaves, certificados e `secrets.h`.

## 2. Achados da auditoria

Gravidade: **Alta** = afeta dinheiro ou dados registrados; **Média** = perda de dados ou disponibilidade em condição realista; **Baixa** = defesa em profundidade ou cenário improvável; **Info** = observação.

### B1 — Cobranças sobrepostas (Alta) — corrigido e implantado na VPS (2026-10-21)

- **Onde:** `contracts/src/EnergyRegistry.sol`, `_createBill`.
- **Problema (original):** a deduplicação usava só a chave `keccak256(meterId, início, fim)`. Intervalos diferentes que se sobrepõem, por exemplo `(0, 2)` e `(1, 3)` ou `(0, 1)` e `(0, 2)`, eram aceitos, e o mesmo consumo podia ser cobrado duas vezes.
- **Correção aplicada:** a nova função privada `_revertIfPeriodOverlaps` percorre `billIdsForMeter[meterId]` antes de qualquer escrita e reverte com o erro já existente `BillAlreadyExists` quando `start < existente.end && existente.start < end`. Uma cobrança cobre os segmentos de consumo entre as leituras de início e fim, ou seja, o intervalo semiaberto `[início, fim)`. Por isso continuam aceitos os intervalos adjacentes, como `(0, 2)` seguido de `(2, 4)`, e o faturamento fora de ordem. O escopo é por medidor; troca de cliente ou de tarifa não libera consumo já cobrado. A deduplicação exata (`billedReadingPeriods`) foi mantida.
- **Testes:** 10 testes e 1 fuzz em `contracts/test/EnergyRegistry.t.sol` (seção "Não sobreposição de cobranças"), cobrindo duplicado, sobreposição parcial, pelo início, pelo fim, abrangente e contido, adjacência e fora de ordem, medidores distintos, troca de tarifa/cliente e estado inalterado após o revert. Os casos de sobreposição falhavam na implementação anterior ("next call did not revert").
- **Compatibilidade:** ABI inalterada (sem erro novo). Uma variável privada nova no fim do armazenamento, `billedUntilReadingIndex` (slot 20); os 20 slots anteriores não mudam. O bytecode muda e, como o contrato não é atualizável, a correção só vale num contrato novo.
- **Custo:** `billedUntilReadingIndex[meterId]` guarda o maior índice já cobrado. Uma cobrança que começa nele ou depois (o faturamento normal e em lote) não pode sobrepor nada e dispensa a varredura: custo constante de ~403 mil de gás de execução, medido em Foundry (solc 0.8.35, otimizador 200 runs, armazenamento frio) com 1, 10, 50, 100 e 500 cobranças anteriores (403.229 a 403.283), contra ~398 mil antes da correção. Só o preenchimento de uma lacuna anterior e a rejeição de uma sobreposição dentro do trecho já cobrado ainda percorrem as cobranças do medidor (~6,7 mil por cobrança; 1.054.871 com 100 e 3.726.084 com 500). Pagas ou não, todas as cobranças contam: ignorar as pagas permitiria cobrar de novo consumo já pago.
- **Se lacunas antigas ficarem frequentes:** a próxima etapa seria uma lista ordenada por início com dica do chamador (custo constante também nas lacunas; exige parâmetro novo em `createBill`, ou seja, mudança de ABI).
- **Implantação:** o contrato não é atualizável. O ambiente local recebe a correção no próximo `./docker/scripts/up.sh`. A VPS recebeu a correção na reimplantação autorizada de 2026-10-21 (`vps-up.sh --fresh`; ver §4).

### B2 — Falha transitória de RPC tratada como rejeição definitiva (Baixa) — corrigido

- **Onde:** `services/oracle/src/blockchain.ts`, `getDeviceIdentity` e `getDeviceIdentityByDeviceId`.
- **Problema (original):** qualquer erro de RPC ao ler o medidor virava `BlockchainError(..., 422)`. Pelo contrato HTTP com o dispositivo, 422 significa "descartar o payload". A ESP32 descarta o payload e só tenta de novo após 5 min (`reportRejectedRetryIntervalMs`), com nova `sequence`, em vez de reenviar o mesmo payload a cada 10 s. Nada se perde: o período só avança com 2xx e a notificação de tamper continua pendente. O efeito é a classificação errada da falha, atraso e uma `sequence` consumida a cada tentativa enquanto o nó estiver fora.
- **Correção aplicada:** a função `identityFailureStatus` classifica a falha: revert do contrato (por exemplo `InvalidMeter` em medidor inexistente) continua 422, e qualquer outra falha (RPC, rede) passa a 502. Dispositivo não registrado (`meterForDeviceId == 0`) continua 422.
- **Onde aparecia:** em `/readings` só numa falha entre chamadas, porque `assertOracleAuthorized` roda antes e já respondia 502 com o nó fora; em `/device-config` e `/enrollment`, sempre que o nó estava fora, porque a leitura do medidor é a primeira chamada ao RPC.
- **Testes:** dois casos novos em `test/reconciliation.test.ts`: falha de RPC em `getMeter`/`meterForDeviceId` → 502 sem simular transação; revert `InvalidMeter` e dispositivo não registrado → 422. O primeiro falhava no código anterior (422 em vez de 502). A integração com Anvil confirma 422 para medidor inexistente com o revert real.
- **Compatibilidade:** muda só o código HTTP nesse caso de falha. O firmware trata 502 como transitório nas leituras (reenvia o mesmo payload) e, em `/device-config` e `/enrollment`, trata qualquer código diferente do sucesso como nova tentativa; o protocolo (`docs/protocol/esp32-oracle.md`, onde 502 já significa "RPC indisponível") não muda. Contrato, ABI e firmware não mudam.

### B3 — Lock do dispositivo retido enquanto aguarda recibo em `/device-config` (Baixa) — aceito, sem correção planejada

- **Onde:** `services/oracle/src/server.ts`, `serveDeviceConfig`.
- **Problema:** a resposta é enviada antes, mas `syncRunningFirmware` (que espera o recibo por até `ORACLE_TRANSACTION_TIMEOUT_MS`, 30 s por padrão) roda dentro de `withDeviceLock`. Uma leitura do mesmo dispositivo que chegue nesse intervalo espera o lock além do timeout HTTP de 5 s da ESP32. A requisição enfileirada ainda é processada e registra a leitura; a ESP32 trata o timeout como transitório e o reenvio recebe `already-recorded`. Nada se perde, mas há atraso, reenvio e consumo de rede.
- **Correção proposta:** liberar o lock antes de aguardar o recibo (enviar a transação sob lock e esperar fora), ou usar uma chave de lock separada para o relato de firmware.
- **Testes necessários:** integração com automine desligado: `/device-config` seguido de `/readings` do mesmo dispositivo deve responder dentro do timeout.
- **Compatibilidade:** só comportamento interno do Oracle.

### B4 — Propostas pendentes sobrevivem à troca de cliente (Baixa) — corrigido e implantado na VPS (2026-10-21)

- **Onde:** `EnergyRegistry.setMeterCustomer`.
- **Problema (original):** ao trocar o cliente de um medidor, as propostas de firmware e de período pendentes continuavam valendo, e o novo cliente podia aprovar uma proposta feita no contexto do anterior.
- **Correção aplicada:** trocar para um cliente **diferente** apaga as duas propostas pendentes, inclusive uma atualização de segurança, e emite o evento já existente `MeterProposalsCancelled` uma vez, só se havia alguma proposta. A primeira associação e a reatribuição ao mesmo cliente não cancelam nada. O firmware ativo e o período vigente não mudam.
- **Atualização de segurança:** o cliente novo não herda o aviso dado ao anterior. A distribuidora precisa propor de novo, e o prazo de 7 dias recomeça. Trocas sucessivas de cliente podem adiar a aplicação, mas só o owner troca o cliente (`onlyOwner`), e o owner já pode cancelar qualquer proposta com `cancelMeterProposals` ou simplesmente não propor. A correção não cria poder novo. Risco residual aceito: a distribuidora controla a cadência das próprias atualizações de segurança.
- **Testes:** 7 testes Foundry na seção "Troca de cliente cancela propostas pendentes (B4)" de `contracts/test/EnergyRegistry.t.sol`. Cobrem as duas propostas, só uma delas, evento único (contado com `vm.recordLogs`), cliente novo e antigo sem poder aprovar, proposta de segurança cancelada inaplicável mesmo após o prazo original, nova proposta com novo prazo, reatribuição ao mesmo cliente sem mudança e firmware/período preservados. Os 4 casos de cancelamento falhavam no código anterior.
- **Compatibilidade:** ABI e layout de armazenamento inalterados. Isso **não** preserva o estado de um contrato implantado: a correção só vale num contrato novo, que começa vazio. Foi para a VPS junto com o B1, na reimplantação de 2026-10-21 (§4).

### B5 — Mensagens internas devolvidas ao cliente HTTP (Baixa) — corrigido e implantado na VPS (2026-10-21)

- **Onde:** `services/oracle/src/server.ts` (bloco `catch` de `createOracleHandler`).
- **Problema (original):** `error.message` voltava no corpo da resposta, inclusive o texto do viem, que pode conter a URL do RPC (e uma chave de API embutida nela), e mensagens de erros inesperados, que podem conter caminhos de arquivo.
- **Correção aplicada:** a função `publicErrorMessage` decide o texto do corpo. `ValidationError`, `EnrollmentError` e `BlockchainError` 4xx têm texto fixo escrito pelo Oracle e voltam como estão; o 504 de confirmação também (só traz o hash público e "retry the same reading"). `BlockchainError` 502 vira `blockchain unavailable, retry later`, 500 vira `internal Oracle error`, e qualquer outro erro vira `unexpected request error`. O log do servidor continua com a mensagem completa.
- **Testes:** `test/error-response.test.ts` cobre as mensagens preservadas e a ocultação de URL de RPC, chave de API e caminho de arquivo. As asserções existentes de texto (`sequence conflict`, `behind`, `energy counter decreased`, `retry the same reading`, motivos de revert) continuam passando na integração com Anvil (27/27).
- **Compatibilidade:** códigos HTTP inalterados; o ESP32 decide pelo status, não pelo texto. Um erro inesperado continua respondendo 400.

### B6 — `deviceId` aceito no enrollment, mas recusado nas leituras (Baixa) — corrigido e implantado na VPS (2026-10-21)

- **Onde:** `validation.ts` (`encodeDeviceId`) e `server.ts` (`getAuthenticatedDeviceId`), no Oracle; `registration.ts`, no Distributor.
- **Problema (original):** o enrollment aceitava qualquer `deviceId` UTF-8 de até 32 bytes, mas o listener de leituras só aceita `[A-Za-z0-9._-]`, começando por letra ou dígito. Reproduzido com o Anvil: um medidor registrado como `-ESP-001` concluía o enrollment com 201, provisionando a chave, e nunca conseguiria enviar leituras.
- **Correção aplicada:** `DEVICE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/`, exportado de `validation.ts`, vale para enrollment, corpo das leituras e URI SAN (a expressão duplicada em `server.ts` foi removida). O Distributor aplica o mesmo formato no cadastro, com mensagem em pt-BR, depois das verificações existentes de vazio e de tamanho.
- **Testes:**
  - Unitários no Oracle e no Distributor com a mesma lista de IDs válidos (`ESP32-001`, `a.b_c-1`, 32 caracteres) e inválidos (vazio, 33 caracteres, espaço, acento, `-`/`.`/`_` iniciais).
  - Integração com rotas reais: enrollment de `-ESP-001` → 422, chave on-chain continua zero, nonce do Oracle inalterado e token ainda válido; vazio e 33 caracteres → 422; leitura com `deviceId` fora do formato → 422, sem transação e sem leitura nova.
  - Os casos de formato e o enrollment de `-ESP-001` falhavam no código anterior.
- **Compatibilidade:** contrato, ABI e firmware não mudam; todos os IDs em uso (`DEMO-00x`, `ESP-00x`, `ESP32-001`) seguem o formato.
- **Alinhamento futuro:** `validDeviceId` no firmware (`tls_identity.cpp`) aceita `.`, `_` ou `-` no primeiro caractere, mais que o Oracle. Sem risco hoje, porque o ID compilado é `ESP32-001`.

### B7 — Novo download a cada consulta após falha de rede ou de gravação (Baixa) — corrigido e validado em bancada (firmware gravado no ESP32-001)

- **Onde:** `firmware/esp32/src/ota.cpp` (`installFirmware`) e `src/main.cpp` (`syncDeviceConfig`).
- **Problema (original):** só o hash divergente e o rollback marcavam a versão como falha. Uma falha de rede, de HTTP, de download incompleto ou de `Update.write`/`Update.end` não marcava nada, e o firmware baixava e regravava a partição OTA a cada consulta de 5 min enquanto a falha persistisse.
- **Correção aplicada:** a NVS `ota` guarda a versão com falha transitória (`retryVer`), as falhas seguidas (`retryCnt`) e o horário da próxima tentativa (`retryAt`). A espera é 10 min na primeira falha, dobra a cada nova falha e para em 6 h (`otaRetryDelaySeconds` em `ota_version.cpp`); `otaRetryDue` decide se a versão pode ser tentada. Enquanto espera, `syncDeviceConfig` nem grava o checkpoint de energia que precede a instalação. Uma versão alvo diferente não herda a espera, e uma instalação bem-sucedida limpa o contador. Hash divergente e rollback continuam como falha definitiva; Wi-Fi ou NTP indisponíveis não contam.
- **Testes:** 2 testes nativos em `test/test_ota_version` (progressão da espera e teto; espera só para a versão que falhou). `pio test -e native`: 49/49.
- **Bancada (2026-10-21):** ESP32-001 (medidor 4, VPS), firmware 1.0.0 com a correção gravado sem apagar a NVS, alvo on-chain trocado para 1.1.0, cujo binário não existe no OTA (404). Serial: 41 s `Download failed: HTTP 404` e `Failure 1 in a row for version 10100; next attempt in 600 s`; 343 s `retry postponed`, sem download; 645 s nova tentativa e `Failure 2 … next attempt in 1200 s`; 949 s `retry postponed`.
- **Limitação mantida:** só uma versão com falha definitiva (`failed`) é lembrada; se o alvo alternar entre duas versões ruins, a mais antiga volta a ser tentada uma vez.
- **Compatibilidade:** só chaves NVS novas; protocolo, Oracle e contrato não mudam.

### B8 — Caminho local da chave de Secure Boot versionado (Baixa) — corrigido e validado em build local (o CI não compila o env de Secure Boot)

- **Onde:** `firmware/esp32/sdkconfig.defaults` (`CONFIG_SECURE_BOOT_SIGNING_KEY`).
- **Problema (original):** o arquivo versionado continha o caminho absoluto da chave na máquina do autor, expondo o nome de usuário e a estrutura de diretórios. A chave em si nunca esteve no repositório.
- **Correção aplicada:** caminho relativo `secure_boot_signing_key.pem`, que o ESP-IDF e o builder do PlatformIO resolvem a partir do diretório do projeto. Cada máquina cria um link simbólico (ou copia a chave) para esse nome; `*.pem` já é ignorado pelo Git e coberto pela verificação de segredos do CI.
- **Validação:** `pio run -e esp32dev_secureboot` com o `sdkconfig` gerado apagado antes; `bootloader-signed.bin` e `firmware-signed.bin` gerados, e `espsecure.py verify_signature --version 2` confirma o bloco de assinatura 0 com a chave. O `sdkconfig` regenerado não contém mais o caminho absoluto. O CI continua sem compilar esse env (exige a chave).
- **Limitação:** o caminho antigo continua no histórico do Git; reescrever o histórico não foi feito (exigiria force-push na `main`).

### B9 — Log do OTA sem escape de caracteres de controle (Info) — corrigido e implantado na VPS (2026-10-21)

- **Onde:** `services/ota/server.py`, `log_message`.
- **Problema (original):** a sobrescrita substituía o `log_message` da biblioteca padrão, que escapa caracteres de controle. Um cliente podia injetar sequências de terminal (ou uma linha falsa, com CR/LF) no log pelo caminho requisitado.
- **Correção aplicada:** tabela própria `_CONTROL_ESCAPES` (`str.maketrans`) com as faixas C0, DEL e C1, aplicada a `fmt % args` antes da gravação. Os caracteres viram `\xNN`, o mesmo formato da biblioteca padrão, sem depender do atributo privado dela. O prefixo `[OTA]`, o formato da linha e o `\n` final continuam iguais.
- **Testes:** em `test_server.py`, socket cru com ESC, NUL, DEL, `\x80` e `\x9f` no caminho (404 preservado, nenhum caractere literal no log) e chamada direta de `log_message` com CR/LF (uma única linha, CR/LF escapados). Os 3 casos falhavam no código anterior; os 4 testes existentes continuam passando.
- **Compatibilidade:** rotas, códigos HTTP e protocolo não mudam.

### B10 — Enrollment sempre recusado no Oracle em container (Média) — corrigido e implantado na VPS (2026-10-21)

- **Onde:** `services/oracle/Dockerfile` (imagem `node:24-alpine`) e `src/enrollment-csr.ts`.
- **Problema (original):** `verifyEnrollmentCsr` chama o binário `openssl req -verify`, que não existe na imagem. O `ENOENT` caía no mesmo `catch` de CSR inválido, e todo enrollment respondia 422 `tlsCsr signature or format is invalid`, sem consumir o token. Achado ao provisionar o ESP32-001 na VPS; o teste de bancada anterior (`docs/ota-remoto.md`) usou um Oracle rodando no host, que tem `openssl`.
- **Correção aplicada:** `apk add --no-cache openssl` no estágio de runtime da imagem (PR #8). O `docker/README.md` passou a indicar `node dist/src/enrollment-cli.js` para gerar o token no container, já que a imagem não tem `tsx`.
- **Validação:** `openssl version` dentro da imagem; na VPS, enrollment 201, certificado emitido, leitura 201 e `/device-config` 200.
- **Pendente:** nenhum teste automatizado exercita o enrollment dentro da imagem Docker; o CI só constrói a imagem.

### B11 — Cabeçalhos de segurança do nginx dos dApps nunca enviados (Baixa) — corrigido e implantado na VPS (2026-10-22)

- **Onde:** `docker/nginx/default.conf`.
- **Defeito:** `X-Content-Type-Options` e `X-Frame-Options DENY` estavam no bloco `server`, mas os dois `location` têm `add_header Cache-Control`. No nginx, um `add_header` no `location` anula os herdados do `server`, então nenhuma resposta levava os dois cabeçalhos. Sem `X-Frame-Options`, outro site podia abrir o dApp num `iframe` e induzir o usuário a assinar uma transação (clickjacking).
- **Correção:** os dois cabeçalhos repetidos em cada `location` e `server_tokens off`. Na VPS, o Caddy também aplica os cabeçalhos (§1).
- **Verificação:** `nginx -t` e cabeçalhos conferidos em produção, na página e nos assets.

## 3. Outras observações (sem defeito funcional confirmado)

- **Oracle:**
  - `provisionDevice` aguarda o recibo sem timeout explícito (usa o padrão do viem) e com o lock do medidor retido.
  - `execFileSync("openssl")` bloqueia o event loop durante a verificação do CSR; só ocorre após token válido.
  - A verificação do SAN do CSR usa expressão regular sobre a saída `-text` do OpenSSL. O certificado final é emitido por `sign-client-csr.sh`, que fixa o SAN.
  - Escritas concorrentes do arquivo de tokens pela CLI e pelo servidor não são coordenadas (a última vence).
  - O lock por dispositivo vale dentro de um processo; o desenho pressupõe uma única instância do Oracle.
  - Não há revogação (CRL) de certificados de cliente.
- **OTA:** `ThreadingHTTPServer` cria uma thread por conexão, sem limite (servidor de desenvolvimento), e o caminho TLS não é coberto pelos testes.
- **Contrato:** `revokeOracle` emite evento mesmo para endereço não autorizado; `getReading` com índice inválido reverte com panic `0x32`; `getLatestReading` sem leituras reverte com `InvalidMeter`; `deactivateMeter` não bloqueia `enforceMeterFirmware`.
- **Tipos:** `powerFactor` é `number` em `@tcc/types`, contrariando a regra de `bigint` para valores on-chain (o valor cabe com folga em `number`, de 0 a 1000).
- **Lint do Foundry:** `forge build` emite avisos `block-timestamp` e `missing-events-access-control`. Os de timestamp são esperados (prazos e tolerância de relógio dependem do bloco). Os de controle de acesso são falso-positivos: as funções emitem `OracleAuthorized`/`OracleRevoked`/`CustomerAssigned`.

## 4. Estado da VPS

Em 2026-10-21, com autorização do autor, a chain da VPS foi recriada com `./docker/scripts/vps-up.sh --fresh` sobre o commit `3036935` (B1, B2, B4, B6 e B9). O histórico de demonstração anterior foi descartado sem arquivamento, e o Seed recriou o cenário de demonstração (medidores 1 a 3). O contrato ficou no mesmo endereço `0x934355951De44913941732BE0fA27a29edc9f749` (mesmo deployer, nonce 0 numa chain nova). O B10 entrou no deploy seguinte (`dcba441`), que manteve a chain.

O ESP32-001 foi cadastrado pela primeira vez na VPS como **medidor 4** (o Seed ocupa 1 a 3), pelo dApp Distributor, com firmware 1.0.0 e sem cliente. O dispositivo teve a flash apagada e foi regravado com `METER_ID 4` e hosts/CAs da VPS em `secrets.h`, `tls_ca.h` e `tls_ota_ca.h` (ignorados pelo Git), e refez o enrollment completo. Verificado: chave pública on-chain, leitura `sequence = 1` aceita e `/device-config` com versão em execução e alvo 10000.

Em 2026-10-22 a VPS foi migrada para a `v0.23.0` (correções SC-1 a SC-4 da auditoria integral, que mudam a interface do contrato) com `vps-up.sh --fresh`, autorizado pelo autor.
- **Backup:** a chain anterior foi guardada antes da migração em `~/backups/tcc-v0.22-20261022-231428/` na VPS (`anvil.json` e `vps.env`, permissões 700/600).
- **Seed:** recriou os medidores 1 a 3 no mesmo endereço `0x934355951De44913941732BE0fA27a29edc9f749`.
- **ESP32-001:** era o medidor 4 e **não** foi recriado. Ele precisa ser cadastrado de novo pelo Distributor e refazer o enrollment (apagar a NVS, token novo).
- **Verificação das correções:** num fork descartável da chain da VPS, 19 de 19 verificações passaram.

No mesmo dia, Client, Distributor e RPC passaram a sair pelo Caddy com registros DNS-only, por causa do incidente de rede descrito em `docker/README.md` §9.

Em 2026-10-23 (verificado por SSH e RPC público):
- **Deploy:** os deploys de #22 e #23 falharam porque o túnel Cloudflare foi apagado no dashboard (`Unauthorized: Tunnel not found`) e o `cloudflared` unhealthy fazia o `up --wait` abortar antes da recarga do Caddyfile e dos smoke tests. Os contêineres novos tinham subido. O #24 tornou o `cloudflared` opcional (profile `tunnel`), e o `Deploy VPS` de `1a4c6c4` passou.
- **Chain:** contrato `0x9343…f749` com o bytecode atual (17.186 bytes), só os medidores 1 a 3 do Seed (`nextMeterId = 4`). **O ESP32-001 continua sem recadastro**, então nenhum dispositivo real envia leituras à VPS.

Em 2026-10-27 (verificado por SSH e RPC público), com autorização do autor:
- **Chain:** contrato `0x9343…f749`, só os medidores 1 a 3 do Seed. A chain não foi recriada.
- **ESP32-001:** flash apagada e regravada com o firmware `1.3.0` em `REAL` (calibração de bancada). Na chain, com a conta owner (#0) do Anvil via `cast send --unlocked` dentro do contêiner: `registerFirmware(10300, 0x415b…4dd8, 1, …)`, `authorizeFirmware`, `registerMeter` (`ESP32-001` → medidor 4) e `setMeterFirmware(4, 10300)`. Binário copiado para `services/ota/firmware/10300.bin`. Enrollment com token novo; CSR assinado com uma cópia temporária da Client CA (volume `tcc_client-ca` montado só leitura). Verificado: leituras `sequence` 1 a 4 aceitas (~221 V, 0,180 A, ~39 W), `isRunningFirmwareDivergent(4) = false`. O intervalo de envio ficou em 60 s durante o teste e voltou ao padrão (24 h).
- **Caso de demonstração (mesmo dia):** firmware `1.4.0` (`10400`, aquisição a cada 5 s, SHA-256 `0x4243…8703`) registrado, liberado e entregue por OTA ao medidor 4 (instalado, verificado no Oracle, rollback cancelado). Intervalo de envio de 300 s. Cliente novo `0x5848…088C` (carteira criada para a demonstração, com 100 ETH de teste via `anvil_setBalance`) associado ao medidor 4 com `setMeterCustomer`. Daqui em diante, firmware e intervalo do medidor 4 só mudam com aprovação desse cliente.

**Pendente de implantação:** o cancelamento de cobrança (`cancelBill`, SC-5 parcial da auditoria integral) muda a ABI (função, evento, erros e o campo `Bill.cancelled`). Pela regra do `vps-decide.sh`, um merge não reimplanta o contrato: até uma migração deliberada com `vps-up.sh --fresh` (autorizada pelo autor, com backup como em 2026-10-22), os dApps novos na VPS não decodificam o `getBill` do contrato antigo e a página de cobranças falha. Oracle e firmware não usam as funções de cobrança.

## 5. Situação dos achados

- **Corrigidos e implantados na VPS:** B1, B2, B4, B5, B6, B9, B10 e B11.
- **Corrigidos no firmware:** B7 (gravado no ESP32-001 e validado em bancada) e B8 (só afeta o build com Secure Boot).
- **Aceito:** B3 (atraso e reenvio, sem perda de dados), por decisão do autor.
- **Sem correção planejada nesta etapa:** as observações da §3 e o roadmap da §1 (calibração, Secure Boot ativo, Flash Encryption, OTA assinado, atestação, sensor físico de tamper, RPC Gateway sem autenticação).
