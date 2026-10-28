# Firmware seguro ESP32

Firmware de medição, identidade e autenticação de leituras do TCC. TLS protege o canal ESP32 → Oracle. Secure Boot V2 está preparado, mas não ativado em hardware. O OTA é controlado on-chain (versão alvo e SHA-256 definidos pela distribuidora no dApp, entregues pelo Oracle via mTLS), com rollback automático pelo bootloader e piso anti-rollback na NVS; o binário não é assinado e Flash Encryption não está implementado. Ver [`docs/ota-remoto.md`](../../docs/ota-remoto.md).

## Secure Boot V2 (preparação)

O env `esp32dev_secureboot` (Arduino como componente do ESP-IDF) gera bootloader e aplicação assinados com RSA-3072:

```sh
pio run -e esp32dev_secureboot
```

Saídas em `.pio/build/esp32dev_secureboot/`: `bootloader-signed.bin` e `firmware-signed.bin` (blocos de assinatura Secure Boot V2 verificados com `espsecure.py verify_signature --version 2`). `partitions-signed.bin` é o `partitions.bin` preenchido até 4 KB mais um bloco de assinatura V2, anexado pelo script de build do PlatformIO; não há evidência local de que o boot verifique essa assinatura.

- A chave privada RSA-3072 de assinatura fica fora do repositório. `sdkconfig.defaults` aponta para o caminho relativo `secure_boot_signing_key.pem` (resolvido a partir de `firmware/esp32/`, ignorado pelo Git via `*.pem`); crie um link simbólico para a chave local antes do build:

  ```bash
  ln -s ~/.local/share/tcc-security/secure-boot/secure_boot_signing_key.pem secure_boot_signing_key.pem
  ```

  Não publique o conteúdo nem o fingerprint da chave. Se o `sdkconfig.esp32dev_secureboot` gerado ainda tiver o caminho antigo, apague-o para que seja regenerado a partir de `sdkconfig.defaults`.
- A ESP32 recebe somente o material público de verificação durante o provisionamento definitivo; nenhum eFuse é gravado nesta etapa.
- Estado: Secure Boot PREPARADO, NÃO ATIVO. ESP32 NÃO provisionada, nenhum eFuse gravado (`burn_key_digest`, `ABS_DONE_1`, `JTAG_DISABLE` e `CONSOLE_DEBUG_DISABLE` não executados). A placa continua com o env `esp32dev`.
- Provisionamento (irreversível, exige autorização): gravar o digest em `BLOCK2` com `espefuse burn_key_digest` e gravar as imagens assinadas; após ativar, só imagens assinadas com esta chave são aceitas (não há rotação no ESP32) e `-e esp32dev_secureboot` passa a ser obrigatório nos uploads.
- O CI compila apenas `esp32dev` e roda `native`; o env `esp32dev_secureboot` exige a chave local e não é compilado no CI.

## Arquitetura

`main.cpp` coordena boot, Wi-Fi, NTP, modos de medição, comandos seriais, o ciclo de medição (a cada 5 s), o envio periódico e a consulta de configuração remota (a cada 5 min).

| Módulo | Responsabilidade |
|---|---|
| `config.h` | Constantes do protótipo e valores sobrescrevíveis por `secrets.h` ou `-D` (versão, hosts, portas, períodos, modo) |
| `calibration.h` | `CalibrationConfig` e o gate `calibrationValid` que libera o modo `REAL` |
| `identity.*` | Device ID fixo, identidade Ed25519 e estado de provisionamento na NVS (namespace `identity`) |
| `provisioning_state.*` | Máquina de estados `UNPROVISIONED` → `PROVISIONED` → `TLS_PROVISIONED` |
| `tls_identity.*` | Chave cliente ECDSA P-256, CSR, certificado e fingerprint; identidade TLS separada da Ed25519 |
| `enrollment_protocol.*` | Texto canônico (`tcc-enrollment-v2`) e JSON do enrollment |
| `sequence_store.*` | Sequence monotônica persistente e estado do agendador (namespace `energy`) |
| `report_scheduler.*` | Quando enviar (período, tamper, reenvio), contador cumulativo e checkpoints; sem dependência do Arduino |
| `protocol.*` | Serialização canônica da leitura, SHA-256, assinatura e JSON |
| `crypto.*` | Chamada à biblioteca `rweather/Crypto` (Ed25519) |
| `measurement.*` | Tipos RAW e calibrado, conversão calibrada e valores simulados |
| `sensor_math.*` | Offset, RMS, potência, fator de potência e energia |
| `sensors.*` | Aquisição ADC e relatório serial, isolados do protocolo e do Oracle |
| `tamper.h`, `tamper_simulator.*` | Fonte de tamper (hoje só o simulador por serial) |
| `transport.*` | Wi-Fi, gate de NTP, HTTPS de bootstrap e mTLS obrigatório em `POST /readings` e `POST /device-config` |
| `ota.*`, `ota_version.*` | Download, verificação de SHA-256, instalação, rollback, piso anti-rollback e espera crescente após falha de download (namespace `ota`) |

Hardware alvo: ESP32-WROOM-32 / DOIT ESP32 DEVKIT V1. Placa configurada no PlatformIO: `esp32dev` (compatível com a DOIT DevKit V1).

## Requisitos e configuração

Instale o PlatformIO CLI (o CI usa `platformio==6.2.0`) ou a extensão PlatformIO. Copie a configuração local:

```sh
cp src/secrets.example.h.template src/secrets.h
```

Edite `src/secrets.h` com SSID, senha do Wi-Fi e endereços/nomes TLS do Oracle e do OTA. `secrets.h` é ignorado pelo Git; o template versionado contém somente placeholders. Nunca coloque chave privada nesse arquivo. `METER_ID` (padrão 1) também pode ser definido ali; na VPS, o ESP32-001 usa o medidor 4, porque o Seed ocupa 1 a 3.

Gere o certificado do servidor no Oracle e copie somente a Server CA pública para a trust anchor local:

```sh
cd services/oracle
CERT_SAN='IP:192.168.0.110,DNS:oracle.local' ./scripts/generate-dev-certs.sh
```

Copie `services/oracle/certs/ca.crt` para `src/tls_ca.h` conforme `src/tls_ca.example.h`, e a CA do OTA (`services/ota/certs/ca.crt`) para `src/tls_ota_ca.h` conforme `src/tls_ota_ca.example.h` (comando em [`services/ota/README.md`](../../services/ota/README.md)). Os dois arquivos são ignorados pelo Git. Sem eles, o build usa os exemplos vazios e a conexão TLS falha (nunca cai para modo inseguro). O firmware nunca recebe a chave privada da Server CA, do servidor ou da Client CA. O certificado de servidor precisa conter SAN para `ORACLE_HOST`; mudar o IP exige gerar o certificado novamente.

## Modos de firmware

`Config::firmwareMode`, em `src/config.h`, define `SENSOR_TEST`, `SIMULATION` ou `REAL`. O valor versionado é `SIMULATION`; use `SENSOR_TEST` durante a validação de hardware.

### SENSOR_TEST

Inicializa os sensores e imprime diagnóstico serial. Produz `RawMeasurement` com valores ADC, potência em domínio bruto e energia provisória em ADC²·h. Não cria `Measurement` oficial, não assina e não faz POST para o Oracle nem para a blockchain. Fatores `1.0` são provisórios e não significam calibração física.

### SIMULATION

Mantém o fluxo validado: `Measurement` simulado em unidades físicas, serialização canônica, hash SHA-256, assinatura Ed25519, HTTPS para o Oracle e processamento posterior na blockchain. Não depende dos sensores nem da calibração.

A carga simulada é constante (220 V, 1 A, 220 W, FP 1,0). A energia não é fixa: a cada medição o firmware soma `220 W × tempo real decorrido` ao contador cumulativo, que é persistido na NVS. Dois relatórios consecutivos mostram contadores diferentes e consumo positivo (220 Wh por hora).

### Cadência de envio

Medição (10 s), checkpoint do contador na NVS (5 min), relatório ao Oracle (24 h) e consulta de configuração remota (5 min) são independentes. O relatório periódico e a exceção imediata de tamper são decididos por `src/report_scheduler.cpp` (sem dependência do Arduino, testado em `test/test_scheduler`). O período pode ser alterado on-chain pela distribuidora (com aprovação do cliente) e chega via `/device-config`. Para demonstração com período compilado curto:

```sh
PLATFORMIO_BUILD_FLAGS="-D REPORT_INTERVAL_MS=30000" pio run -e esp32dev -t upload
```

Valores abaixo de 1 s (relatório) ou 1 min (checkpoint) falham na compilação. Semântica do período, tamper pendente e códigos de resposta: [`docs/protocol/esp32-oracle.md`](../../docs/protocol/esp32-oracle.md#cadência-medição-relatório-e-escrita-on-chain).

Logs de boot mostram o estado restaurado:

```text
[ENERGY] Restored counter: 5280.611 Wh
[REPORT] Interval: 86400 s, last report epoch: 1791234567
[TAMPER] Pending notification: no, confirmed on-chain: no
```

### REAL

Modo atual do protótipo (calibração de bancada). Coleta os sensores em `RawMeasurement`, converte usando `CalibrationConfig`, assina e envia somente quando `calibrationValid` é `true`. Com `false`, imprime:

```text
[MEASUREMENT] Calibration not validated
[MEASUREMENT] Real measurement transmission disabled
```

Nesse estado não cria nem envia `Measurement` oficial ao Oracle nem à blockchain. A consulta de configuração remota continua ativa, para que um dispositivo em modo `REAL` ainda possa receber um firmware corrigido.

## Comandos seriais

No Serial Monitor (115200 baud), cada comando seguido de Enter:

| Comando | Efeito |
|---|---|
| `e:<token>` | Inicia o enrollment com o token de uso único (64 caracteres hex) gerado no Oracle |
| `c:<certificado-base64>` | Importa o certificado de cliente assinado offline (só após o enrollment Ed25519) |
| `o` | Força a consulta de configuração remota (`/device-config`) imediatamente |
| `t` | Alterna o simulador de tamper entre NORMAL e DETECTED |
| `r` | Mostra o estado atual do simulador de tamper |

## Simulação de tamper

Ainda não existe sensor físico de lacre ou violação. Nesta etapa, `tamperDetected` vem de um simulador de software, sem GPIO novo e sem alterar a fiação, o ZMPT101B ou o ZMCT103C.

O estado inicial é `false` e aparece como `[TAMPER] State: NORMAL`. O estado atual é copiado para `Measurement`, incluído na serialização canônica e protegido pelo mesmo SHA-256 e assinatura Ed25519 da medição. A implementação usa `TamperSource`, portanto um sensor físico futuro poderá substituir `TamperSimulator` sem alterar `Measurement`, protocolo, assinatura ou Oracle.

A primeira transição para detectado gera uma leitura extra imediata; a notificação fica persistida na NVS até ser confirmada on-chain, e as leituras seguintes continuam com `tamperDetected = true` mesmo que o simulador volte a NORMAL (latch). Esta simulação valida o fluxo de integridade, mas não representa detecção física real. O contrato mantém o tamper como estado travado e rejeita leituras posteriores com `false` até a distribuidora regularizar o medidor no dApp (`clearTamper`). Na consulta de configuração seguinte (até 5 min; reiniciar antecipa), `/device-config` responde `tamperDetected: false`, o firmware limpa o latch da NVS e loga `[TAMPER] Cleared on-chain by the distributor`. Se o simulador ainda estiver em DETECTED, uma nova leitura de tamper trava o medidor de novo.

## RAW e calibrado

Valores ADC não são automaticamente mV, mA, W ou Wh. A conversão ocorre somente em `convertRawMeasurement`, usando `voltageFactor` e `currentFactor`. A potência usa o produto dos dois fatores. A energia oficial usa somente potência calibrada. `Measurement` contém os campos esperados pelo Oracle; `RawMeasurement` nunca é serializado como payload oficial.

Mapeamento atual:

```text
GPIO35 (ADC1) -> saída condicionada de tensão ZMPT101B
GPIO34 (ADC1) -> saída condicionada de corrente ZMCT103C
```

Parâmetros de amostragem:

```text
resolução ADC: 12 bits (0..4095)
atenuação: ADC_11db
taxa nominal: 4000 amostras/s
amostras por janela: 4000
duração nominal: 1 segundo
frequência esperada: rede de 50/60 Hz
```

A janela contém aproximadamente 50 ciclos a 50 Hz ou 60 ciclos a 60 Hz. Cada par de amostras é coletado consecutivamente, preservando sincronismo suficiente para o primeiro teste. O erro de fase dos sensores e do condicionamento ainda precisa ser caracterizado na calibração.

Em cada janela, o offset é a média ADC de cada canal e é subtraído antes do RMS. A potência ativa usa as mesmas amostras sincronizadas. Valores mín./máx. aparecem no relatório; leituras dentro de 50 counts dos limites 0/4095 geram aviso de clipping.

## Estado atual da calibração

**Calibração de bancada concluída em 2026-10-27, não metrológica.** `src/config.h` tem `voltageCalibrationFactor = 0.551036`, `currentCalibrationFactor = 0.00063108`, `calibrationValid = true` e `firmwareMode = REAL`. O medidor 4 (`ESP32-001`) foi calibrado e validado com o firmware `1.3.0` (`10300`, SHA-256 `0x415bab0989b57a67aaea5fd8861812c6bda4f6b60982ee75b591fedc2f3e4dd8`) e roda hoje na VPS a `1.4.0` (`10400`, mesmos fatores, aquisição a cada 5 s), com leituras reais gravadas on-chain. Resultados na seção "Resultado da calibração de bancada" abaixo.

O `SENSOR_TEST` imprime também `V`/`A`/`W [CALIBRATED]` com os fatores vigentes, para conferir contra a referência.

### Procedimento de calibração de bancada

Calibração de bancada, **não metrológica**: multímetro classe hobby (Exbom MD-180L, 3½ dígitos, sem corrente AC) e uma lâmpada incandescente de 220 V / 40 W (carga resistiva, FP ≈ 1).

1. **Segurança.** Montar e mexer em fios só com a tomada desligada. Multímetro em ACV 750 V para a rede; nunca Ω ou A com a rede ligada. Depois de calibrar, não mexer no trimpot do ZMPT101B.
2. **Coleta** em `SENSOR_TEST`, cerca de 1 min por cenário: `pio device monitor -e esp32dev | tee calib-<cenario>.log`.
   - `off`: lâmpada desligada.
   - `on1`: lâmpada ligada, fio passando 1× pelo ZMCT103C.
   - `onN`: lâmpada ligada, fio enrolado N× (ex.: 5) pelo ZMCT103C. A corrente vista é N× maior: um segundo ponto com a mesma lâmpada, que testa a linearidade.
   - Anotar a tensão da tomada (`V_ref`, ACV) no início e no fim de cada cenário e usar a média.
   - `Active Power` negativo com a lâmpada ligada: inverter o sentido do fio no ZMCT (senão a potência vira 0 e a energia não acumula).
3. **Referência de corrente** (o MD-180L não mede corrente AC):
   - **Shunt (±3 %, recomendado):** resistor de 10 Ω / ≥ 2 W em série com a lâmpada. Medir `R` com tudo desligado (escala 200 Ω, descontando as pontas em curto); com a lâmpada ligada, medir a queda em ACV 2 V/20 V. `I_ref = V_shunt / R`.
   - **Nominal da lâmpada (±8 %):** `I_ref = 40·(V_ref/220)^1,6 / V_ref` (`--lamp-watts 40`).
4. **Fatores:** `scripts/calibrate.py --off calib-off.log --on calib-on1.log --vref <V> --iref <A>` (ou `--lamp-watts 40`; `--turns N` para o log `onN`). Imprime `voltageCalibrationFactor` (`V_ref / V_adc`), `currentCalibrationFactor` (`I_ref / √(I_on² − I_off²)`, para 1 volta), o erro da potência contra `V_ref·I_ref` e a potência sem carga. `--self-test` confere as contas.
5. **Validação:** gravar os fatores em `src/config.h`, regravar em `SENSOR_TEST` e repetir `on1`/`onN`. Aceite: tensão ±2 %, corrente ±5 %, potência ±5 % nos dois pontos, potência sem carga < 1 W.
6. **Liberar `REAL`:** `firmwareMode = FirmwareMode::REAL`, `calibrationValid = true`. A imagem muda, então publique uma versão nova (`docs/ota-remoto.md`); sem isso o contrato marca o código como divergente e bloqueia as leituras. O contador `energyWh` da NVS já traz energia simulada e não pode diminuir on-chain: a primeira leitura `REAL` é o marco de corte do faturamento.

Limitações: referência sem rastreabilidade metrológica; um só tipo de carga (resistiva), estendido por voltas no TC; FP ≈ 0,97 numa carga resistiva indica ~3 % de defasagem entre os canais, sem correção de fase; ruído de corrente ≈ 20 mA sem carga (a potência ativa não é afetada, porque o ruído não se correlaciona com a tensão).

### Resultado da calibração de bancada (2026-10-27)

Logs seriais brutos em [`calibracao/`](calibracao/): `off.log` (lâmpada desligada), `on1.log` (ligada, 1 volta no TC), `validacao-on1.log` (já com os fatores). Referências: tensão de 222 V no multímetro (ACV 750 V, três leituras iguais, antes da coleta); corrente pela lâmpada incandescente Taschibra 220 V / 40 W, `I_ref = 40·(V/220)^1,6 / V`.

| Coleta | V (ADC) | I (ADC) | P (ADC²) |
|---|---|---|---|
| `off` (57 janelas) | 402,88 | 16,80 | 261,5 |
| `on1` (56 janelas) | 400,32 | 289,06 | 113.222 |

Fatores (`scripts/calibrate.py --off calibracao/off.log --on calibracao/on1.log --vref 220.59 --lamp-watts 40`): a tensão de 220,59 V durante o `on1` vem do canal de tensão escalado pela coleta `off` (222 V ↔ 402,88 ADC).

| Validação | Medido | Referência | Erro | Aceite |
|---|---|---|---|---|
| Corrente (`validacao-on1.log`) | 0,1810 A | 0,1824 A | −0,8 % | ±5 % ✅ |
| Potência (`validacao-on1.log`) | 39,15 W | 40,34 W | −2,9 % | ±5 % ✅ |
| Potência sem carga (`off`) | 0,09 W | 0 W | — | < 1 W ✅ |
| Leituras on-chain na VPS (seq. 2–4, intervalo de 60 s) | 220,8–221,0 V; 0,180 A; 38,93–39,03 W; FP 0,979 | 40 W | −2,6 % | ±5 % ✅ |

A tensão **não tem validação independente**: o fator vem dos 222 V, e o multímetro foi danificado por um curto acidental durante o ensaio (o disjuntor desarmou), antes de uma segunda medição. A incerteza da tensão fica dominada pela do multímetro (≈ ±1–2 % na escala 750 V). O teste de linearidade com N voltas no TC não foi feito: 5 voltas saturariam o ADC, e o máximo seguro com a carga de 40 W é 2. Ficam valendo as limitações acima: um único ponto de carga resistiva, referência de corrente nominal (±8 %) e FP de 0,978 numa carga resistiva (~2 % de defasagem entre canais, sem correção de fase).

Corte de faturamento: a NVS foi apagada antes do `REAL`, então o contador `energyWh` do medidor 4 começou em 0 Wh e só contém energia medida.

Não conecte tensão de rede diretamente ao ESP32. O ESP32 deve receber somente saídas condicionadas e isoladas dos módulos sensores. Não conecte o ZMCT103C diretamente à rede nem altere hardware energizado.

## SENSOR_TEST físico (ensaio anterior, sem calibração)

Teste executado com a luminária desligada, ligada e desligada novamente. Os valores abaixo são RAW e não representam V, A ou W calibrados.

### Luminária OFF

- Voltage RMS raw: aproximadamente 399–400 ADC
- Current RMS raw: aproximadamente 21–22 ADC
- Active Power raw: aproximadamente −295 a 347 ADC², próximo de zero frente ao estado ON
- Apparent Power raw: aproximadamente 8.400–8.800 ADC²
- Power Factor: aproximadamente −0,034 a 0,040
- clipping: nenhum observado

### Luminária ON

- Voltage RMS raw: aproximadamente 399–400 ADC
- Current RMS raw: aproximadamente 189–190 ADC
- Active Power raw: aproximadamente 73.000–74.000 ADC²
- Apparent Power raw: aproximadamente 75.000–76.000 ADC²
- Power Factor: aproximadamente 0,97
- clipping: nenhum observado

### Luminária OFF novamente

A corrente RAW e a potência ativa retornaram para perto do comportamento anterior. A tensão RAW permaneceu presente, como esperado para um canal de tensão energizado. Nenhum clipping foi observado.

Nesta etapa os sensores só demonstraram resposta física à carga; a calibração veio depois (seção anterior). A corrente com a lâmpada ligada subiu de ~190 para ~289 ADC entre este ensaio e a calibração, com a mesma lâmpada: provavelmente outra montagem do fio no TC. Os fatores valem para a montagem da calibração.

## Criptografia e identidade

Ed25519 é usado por interoperabilidade ESP32/Node para enrollment, prova de posse e assinatura das medições. A ESP32 gera essa chave na primeira inicialização e grava a chave privada/pública na NVS. Os boots seguintes carregam os mesmos bytes. O firmware mostra somente device ID, meter ID e chave pública.

A chave privada não é enviada, serializada ou impressa. A NVS não é secure element.

### Identidade TLS e estados

A ESP32 mantém uma segunda identidade, sem reutilizar a chave Ed25519: chave ECDSA P-256 para mTLS. O mbedTLS gera a chave privada no dispositivo, persiste o PEM na NVS e cria o CSR com `CN=<deviceId>` e URI SAN `urn:tcc:device:<deviceId>`. O CSR contém somente a chave pública e atributos; não leva chave privada, senha do Wi-Fi ou token.

Estados persistentes: `UNPROVISIONED` (Ed25519 ausente on-chain), `PROVISIONED` (Ed25519 registrada, aguardando emissão/importação TLS) e `TLS_PROVISIONED` (certificado correspondente salvo). O estado antigo `PROVISIONED` continua compatível. A chave TLS não é regenerada quando existe valor na NVS; falha de leitura/integridade interrompe o boot, sem sobrescrever.

### Enrollment e estado

`EnergyRegistry` é a fonte de verdade permanente para `meterId`, `deviceId`, chave pública Ed25519 e estado ativo. `deviceIdentity` é um campo administrativo antigo; não substitui a chave pública. `publicKey == 0` representa `UNPROVISIONED`; chave registrada representa `PROVISIONED`.

O operador gera um token de uso único com `npm run enrollment:create -- --meter-id 1`. O token de 256 bits tem validade configurável (900 s por padrão) e fica apenas em RAM na ESP32. Enviar `e:<token>` inicia o bootstrap via HTTPS na porta `ORACLE_ENROLLMENT_PORT`, separada do listener mTLS. O firmware envia o CSR junto de `deviceId`, `meterId`, chave pública Ed25519, token e prova Ed25519. O transcript `tcc-enrollment-v2` assina também o SHA-256 do CSR. Chaves privadas nunca entram no payload. Depois do HTTP 201, o token sai da RAM e o estado `PROVISIONED` é salvo.

O Oracle valida o CSR e a identidade on-chain, provisiona a Ed25519 uma vez e salva o CSR público em armazenamento temporário. O administrador assina fora do runtime do Oracle com `npm run tls:sign-client-csr -- <csr> <deviceId> <client-cert.pem>`. A chave privada da Client CA permanece na estação administrativa. O operador envia o certificado público como `c:<base64-certificado>` no Serial Monitor. O firmware valida o parse do certificado, a correspondência da chave pública com a chave privada TLS persistida e o CN igual ao deviceId antes de salvar o certificado e avançar para `TLS_PROVISIONED`.

Se on-chain já estiver `PROVISIONED` mas o certificado TLS faltar, use um token novo com `npm run enrollment:create -- --meter-id 1 --tls-only`. O firmware repete CSR/prova usando a mesma chave Ed25519; o Oracle não chama `provisionDevice` novamente.

Os boots seguintes carregam as mesmas chaves TLS/Ed25519 e o certificado. Leituras só saem em `TLS_PROVISIONED`; antes disso não há tentativa mTLS nem fallback para TLS unilateral. O Oracle obtém o deviceId do URI SAN, confirma ativo/provisionado em `EnergyRegistry`, confere os IDs do payload e valida a assinatura Ed25519 contra a chave on-chain.

O reset de desenvolvimento exige redeploy do contrato e apagamento deliberado da NVS/flash do protótipo; faça ambos juntos e gere nova identidade/token. Não limpe apenas a ESP32 mantendo o medidor provisionado. Não existe reset de identidade para produção.

## Sequence

A sequence é reservada e persistida na NVS antes do envio, então um reinício nunca reutiliza um número. O mesmo payload (mesma sequence) é reenviado enquanto o resultado for desconhecido (timeout, 5xx, falha de rede); só uma rejeição definitiva (4xx) descarta o payload, e o próximo usa uma sequence nova. O reboot recupera o valor salvo. NVS indisponível interrompe o envio.

## TLS e logs

Antes do handshake, o firmware exige horário válido via NTP. `WiFiClientSecure` valida a Server CA, a validade temporal e o SAN do Oracle via `tls_ca.h`; para `/readings` e `/device-config`, apresenta o certificado de cliente e a chave privada TLS salvos na NVS. Falha de mTLS encerra a tentativa sem POST e nunca cai para HTTPS unilateral. O enrollment usa apenas o listener de bootstrap com TLS de servidor.

Envio de uma leitura (mTLS):

```text
[TLS] Client identity: ESP32-001
[TLS] Mutual authentication enabled
[TLS] Connecting to Oracle 192.168.x.x:3001
[TLS] Server certificate verified
[TLS] Client certificate accepted
[HTTP] POST /readings over HTTPS
[ORACLE] HTTPS response: 201
```

No enrollment (porta 3002) não aparecem as linhas de identidade de cliente: só `Connecting`, `Server certificate verified`, `POST /enrollment` e a resposta.

Nunca use `setInsecure()`. Nunca imprima chave privada TLS/Ed25519, chave privada de CA, senha do Wi-Fi ou token. Os logs podem mostrar deviceId, estado e fingerprint do certificado. A chave privada TLS permanece na NVS sem proteção dedicada; Secure Boot e Flash Encryption são etapas futuras.

## Protocolo

Os bytes canônicos são UTF-8 ASCII, sem JSON, com os campos nesta ordem e separados por `\n`:

```text
version=1
meterId=1
deviceId=ESP32-001
sequence=15
timestamp=1791234567
voltageMv=220000
currentMa=1000
activePowerMw=220000
energyWh=5280
powerFactor=1000
tamperDetected=false
```

Inteiros usam decimal sem zeros à esquerda; booleanos são `true` ou `false`; o device ID tem de 1 a 32 caracteres ASCII entre letras, dígitos, `.`, `_` e `-`, começando por letra ou dígito (o Oracle recusa outros formatos; `validDeviceId` em `tls_identity.cpp` ainda aceita `.`, `_` ou `-` no primeiro caractere, divergência a alinhar no futuro; o ID compilado, `ESP32-001`, segue o formato). O SHA-256 desses bytes é assinado com Ed25519. Implementação pareada com `services/oracle/src/canonical.ts`; especificação completa em [`docs/protocol/esp32-oracle.md`](../../docs/protocol/esp32-oracle.md).

## Compilar, testar e gravar

```sh
pio device list
pio run -e esp32dev
pio test -e native
pio run -e esp32dev -t upload --upload-port /dev/ttyUSB0
pio device monitor --port /dev/ttyUSB0 --baud 115200
```

Use somente a porta retornada por `pio device list`. `pio run` sem `-e` compila todos os envs, inclusive `esp32dev_secureboot`, que exige a chave de assinatura local.

**Código em execução.** No boot, o firmware calcula o SHA-256 da própria imagem lida da flash e o imprime (`[OTA] Running image SHA-256: …`). O valor bate com o `sha256sum .pio/build/esp32dev/firmware.bin` e com a saída do `publish-firmware.py`, e segue no `/device-config`. Se ele não for o registrado para a versão, o contrato recusa as leituras do medidor. Por isso, uma build gravada por USB precisa ser publicada, registrada, liberada e atribuída ao medidor antes de enviar leituras ([`docs/ota-remoto.md` §2.2](../../docs/ota-remoto.md#22-código-do-firmware-em-execução)).

Os testes nativos (`test/`) cobrem agendamento e cadência (`test_scheduler`), cálculo RMS/potência/energia (`test_sensor_math`), protocolo de enrollment (`test_enrollment`), decisão de instalação OTA e anti-rollback (`test_ota_version`) e tamper (`test_tamper`). TLS, NVS, Wi-Fi e o download OTA dependem do hardware e não são exercitados por eles.

## Limitações

### Protege

- canal cifrado, autenticação do Oracle e do dispositivo via mTLS;
- integridade da mensagem;
- autenticidade do dispositivo via assinatura Ed25519;
- replay básico através de sequence persistente;
- associação on-chain entre deviceId, meterId e chave pública;
- bootstrap controlado por token expirável e prova de posse;
- instalação OTA apenas de binário com SHA-256 igual ao hash on-chain, com rollback automático;
- leituras recusadas on-chain quando o código em execução informado (SHA-256 da imagem) diverge do publicado. É automedição, não atestação.

### Ainda não protege

- extração física das chaves privadas Ed25519/TLS;
- firmware malicioso;
- comprometimento físico do dispositivo;
- comprometimento do canal sem a CA correta;
- Secure Boot (preparado, não ativo);
- Flash Encryption;
- OTA com binário assinado, anti-rollback em eFuse, secure element e rotação automatizada de certificados.

Comportamentos conhecidos do OTA: falha de rede ou de `Update.end` não marca a versão como falha (nova tentativa a cada consulta de 5 min), e só uma versão com falha é lembrada. Detalhes em [`docs/seguranca.md`](../../docs/seguranca.md).

## Roadmap de segurança do firmware

1. Calibração metrológica (hoje: calibração de bancada com multímetro e carga nominal)
2. Sensor físico de tamper e lacre
3. Proteção avançada da chave
4. Secure Boot
5. Flash Encryption
6. OTA com binário assinado (hoje: hash on-chain via Oracle)
7. Anti-rollback em eFuse (hoje: piso de `securityVersion` na NVS e no contrato)
8. Atestação da versão e do código em execução (hoje: o próprio firmware mede o SHA-256 da imagem e o informa; registrado on-chain, sem atestação)
