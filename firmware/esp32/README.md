# Firmware seguro ESP32

Firmware de identidade e autenticacao de medicoes do TCC. TLS protege o canal ESP32 -> Oracle. Secure Boot V2 esta preparado, mas nao ativado em hardware. O OTA e controlado on-chain (versao alvo e SHA-256 definidos pela distribuidora no dApp, entregues pelo Oracle via mTLS), com rollback automatico pelo bootloader e piso anti-rollback na NVS; o binario nao e assinado e Flash Encryption nao esta implementado. Ver [`docs/ota-remoto.md`](../../docs/ota-remoto.md).

## Secure Boot V2 (preparacao)

Env `esp32dev_secureboot` (Arduino como componente do ESP-IDF) gera bootloader e aplicacao assinados com RSA-3072:

```sh
pio run -e esp32dev_secureboot
```

Saidas em `.pio/build/esp32dev_secureboot/`: `bootloader-signed.bin` e `firmware-signed.bin` (blocos de assinatura Secure Boot V2 verificados com `espsecure.py verify_signature --version 2`). `partitions-signed.bin` e `partitions.bin` preenchido ate 4 KB mais um bloco de assinatura V2, anexado pelo script de build do PlatformIO; nao ha evidencia local de que o boot verifique essa assinatura.

- A chave privada RSA-3072 de assinatura deve permanecer fora do repositorio e ser configurada localmente para o build secure boot. Nao publique seu caminho local, conteudo ou fingerprint.
- A ESP32 recebe somente o material publico de verificacao durante provisionamento definitivo; nenhum eFuse e gravado nesta etapa.
- Estado: Secure Boot PREPARADO, NAO ATIVO. ESP32 NAO provisionada, nenhum eFuse gravado (`burn_key_digest`, `ABS_DONE_1`, `JTAG_DISABLE` e `CONSOLE_DEBUG_DISABLE` nao executados). A placa continua com o env `esp32dev`.
- Provisionamento (T2, irreversivel, exige autorizacao): gravar o digest em `BLOCK2` com `espefuse burn_key_digest` e gravar as imagens assinadas; apos ativar, so imagens assinadas com esta chave sao aceitas (nao ha rotacao no ESP32) e `-e esp32dev_secureboot` passa a ser obrigatorio nos uploads.

## Arquitetura

`main.cpp` coordena boot, Wi-Fi, NTP, sequence, modos de medicao, assinatura e HTTPS.

- `identity.*`: device ID fixo, identidade Ed25519 e estado de provisionamento em NVS/Preferences.
- `tls_identity.*`: chave cliente ECDSA P-256, CSR, certificado e fingerprint; TLS identity separada de Ed25519.
- `sequence_store.*`: reserva monotona persistente de sequence.
- `protocol.*`: serializacao canonica, SHA-256 e JSON HTTPS.
- `crypto.*`: chamada a biblioteca `rweather/Crypto`.
- `measurement.*`: tipos RAW, conversao calibrada e valores simulados do contrato.
- `sensor_math.*`: offset, RMS, potencia, fator de potencia e energia.
- `sensors.*`: aquisicao ADC e relatorio serial isolados do protocolo e Oracle.
- `transport.*`: Wi-Fi, NTP gate, HTTPS bootstrap e mTLS obrigatório em `POST /readings`.

Hardware alvo: ESP32-WROOM-32 / DOIT ESP32 DEVKIT V1. Placa configurada: `doit-devkit-v1`.

## Requisitos e configuracao

Instale PlatformIO CLI ou extensao PlatformIO. Copie configuracao local:

```sh
cp src/secrets.example.h.template src/secrets.h
```

Edite `src/secrets.h` com SSID, senha Wi-Fi e enderecos/nomes TLS do Oracle e OTA. `secrets.h` e ignorado pelo Git; o template versionado contem somente placeholders. Nunca coloque chave privada nesse arquivo.

Gere certificado do servidor no Oracle e copie somente Server CA pública para trust anchor local:

```sh
cd services/oracle
CERT_SAN='IP:192.168.0.110,DNS:oracle.local' ./scripts/generate-dev-certs.sh
```

Copie `services/oracle/certs/ca.crt` para `src/tls_ca.h` conforme `src/tls_ca.example.h`. `tls_ca.h` e ignorado pelo Git. Esse certificado valida o Oracle. O firmware nunca recebe Server CA private key, Server private key ou Client CA private key. O certificado de servidor precisa conter SAN para `ORACLE_HOST`; mudar IP exige gerar certificado novamente.

## Modos de firmware

`Config::firmwareMode`, em `src/config.h`, define `SENSOR_TEST`, `SIMULATION` ou `REAL`. `SENSOR_TEST` e modo padrao durante validacao de hardware.

### SENSOR_TEST

Inicializa sensores e imprime diagnostico serial. Produz `RawMeasurement` com valores ADC, potencia em dominio bruto e energia provisoria em ADC^2 h. Nao cria `Measurement` oficial, nao assina e nao faz POST para Oracle ou blockchain. Fatores `1.0` sao provisorios e nao significam calibracao fisica.

### SIMULATION

Mantem fluxo validado: `Measurement` simulado em unidades fisicas, serializacao canonica, hash SHA-256, assinatura Ed25519, HTTPS para Oracle e processamento posterior da blockchain. Nao depende dos sensores nem da calibracao.

A carga simulada e constante (220 V, 1 A, 220 W, FP 1,0). A energia nao e mais fixa: a cada medicao o firmware soma `220 W x tempo real decorrido` ao contador cumulativo, que e persistido na NVS. Dois relatorios consecutivos mostram contadores diferentes e consumo positivo (220 Wh por hora).

### Cadencia de envio

Medicao (10 s), checkpoint do contador na NVS (5 min) e relatorio ao Oracle (24 h) sao independentes. O relatorio periodico e a excecao imediata de tamper sao decididos por `src/report_scheduler.cpp` (sem dependencia de Arduino, testado em `test/test_scheduler`). Para demonstracao:

```sh
PLATFORMIO_BUILD_FLAGS="-D REPORT_INTERVAL_MS=30000" pio run -e esp32dev -t upload
```

Valores abaixo de 1 s (relatorio) ou 1 min (checkpoint) falham na compilacao. Semantica do periodo, tamper pendente e codigos de resposta: [`docs/protocol/esp32-oracle.md`](../../docs/protocol/esp32-oracle.md#cadência-medição-relatório-e-escrita-on-chain).

Logs de boot mostram o estado restaurado:

```text
[ENERGY] Restored counter: 5280.611 Wh
[REPORT] Interval: 86400 s, last report epoch: 1791234567
[TAMPER] Pending notification: no, confirmed on-chain: no
```

### REAL

Coleta sensores em `RawMeasurement`, converte usando `CalibrationConfig`, assina e envia somente quando `calibrationValid` e `true`. Enquanto for `false`, imprime:

```text
[MEASUREMENT] Calibration not validated
[MEASUREMENT] Real measurement transmission disabled
```

Nesse estado nao cria nem envia `Measurement` oficial, nao envia Oracle e nao envia blockchain.

## Tamper simulation

Ainda nao existe sensor fisico de lacre ou violacao. Nesta etapa, `tamperDetected` vem de um
simulador de software, sem GPIO novo e sem alterar a fiação, o ZMPT101B ou o ZMCT103C.

No Serial Monitor:

```text
t -> alterna NORMAL/DETECTED
r -> mostra o estado atual
```

O estado inicial e `false` e aparece como `[TAMPER] State: NORMAL`. O estado atual e copiado para
`Measurement`, incluido na serializacao canonica e protegido pelo mesmo SHA-256 e assinatura
Ed25519 da medicao. A implementacao usa `TamperSource`, portanto um sensor fisico futuro podera
substituir `TamperSimulator` sem alterar `Measurement`, protocolo, assinatura ou Oracle.

Esta simulacao valida o fluxo de integridade, mas nao representa deteccao fisica real. O contrato
mantem tamper detectado como estado latched e rejeita leituras posteriores com `false`.

## RAW e calibrated

Valores ADC nao sao automaticamente mV, mA, W ou Wh. A conversao ocorre somente em `convertRawMeasurement`, usando `voltageFactor` e `currentFactor`. Potencia usa produto dos dois fatores. Energia oficial usa somente potencia calibrada. `Measurement` continua contendo campos esperados pelo Oracle; `RawMeasurement` nunca e serializado como payload oficial.

Mapeamento atual:

```text
GPIO35 (ADC1) -> saida condicionada de tensao ZMPT101B
GPIO34 (ADC1) -> saida condicionada de corrente ZMCT103C
```

Parametros de amostragem:

```text
resolucao ADC: 12 bits (0..4095)
atenuacao: ADC_11db
taxa nominal: 4000 amostras/s
amostras por janela: 4000
duracao nominal: 1 segundo
frequencia esperada: rede de 50/60 Hz
```

A janela contem aproximadamente 50 ciclos a 50 Hz ou 60 ciclos a 60 Hz. Cada par de amostras e coletado consecutivamente, preservando sincronismo suficiente para o primeiro teste. O erro de fase dos sensores e condicionamento ainda precisa ser caracterizado na calibracao.

Em cada janela, o offset e a media ADC de cada canal e e subtraido antes do RMS. Potencia ativa usa as mesmas amostras sincronizadas. Valores min/max aparecem no relatorio; leituras dentro de 50 counts dos limites 0/4095 geram aviso de clipping.

## Estado atual da calibracao

Os sensores ja demonstraram resposta fisica correta a carga, mas os fatores finais de tensao, corrente e potencia ainda nao foram determinados. Por isso, `calibrationValid=false` permanece configurado e modo REAL fica bloqueado.

Futuramente, altere fatores em `src/config.h`, compare contra instrumento de referencia e defina `calibrationValid=true` somente apos validacao. Calibre tensao e corrente separadamente; depois valide potencia ativa com carga conhecida. Nao trate fator `1.0` como resultado fisico.

Nao conecte tensao de rede diretamente ao ESP32. O ESP32 deve receber somente saidas condicionadas e isoladas dos modulos sensores. Nao conecte ZMCT103C diretamente a rede nem altere hardware energizado.

## SENSOR_TEST fisico

Teste executado com luminaria desligada, ligada e desligada novamente. Valores abaixo sao RAW e
nao representam V, A ou W calibrados.

### Luminaria OFF

- Voltage RMS raw: aproximadamente 399-400 ADC
- Current RMS raw: aproximadamente 21-22 ADC
- Active Power raw: aproximadamente -295 a 347 ADC^2, proximo de zero frente ao estado ON
- Apparent Power raw: aproximadamente 8.400-8.800 ADC^2
- Power Factor: aproximadamente -0,034 a 0,040
- clipping: nenhum observado

### Luminaria ON

- Voltage RMS raw: aproximadamente 399-400 ADC
- Current RMS raw: aproximadamente 189-190 ADC
- Active Power raw: aproximadamente 73.000-74.000 ADC^2
- Apparent Power raw: aproximadamente 75.000-76.000 ADC^2
- Power Factor: aproximadamente 0,97
- clipping: nenhum observado

### Luminaria OFF novamente

Corrente RAW e potencia ativa retornaram para perto do comportamento anterior. Tensao RAW
permaneceu presente, como esperado para canal de tensao energizado. Nenhum clipping foi observado.

Calibracao dos sensores nao foi realizada nesta etapa. Sensores demonstraram resposta fisica a
carga, mas valores RAW ainda nao representam unidades fisicas validas.

## Criptografia e identidade

Ed25519 e usado por interoperabilidade ESP32/Node para enrollment, prova de posse e assinatura das medições. A ESP32 gera essa chave na primeira inicializacao e grava private/public key em NVS. Boots seguintes carregam os mesmos bytes. O firmware mostra somente device ID, meter ID e public key.

A private key nao e enviada, serializada ou impressa. NVS nao e secure element.

### Identidade TLS e estados

A ESP32 mantém segunda identidade, sem reutilizar chave Ed25519: chave ECDSA P-256 para mTLS. mbedTLS gera private key no dispositivo, persiste PEM em NVS e cria CSR com `CN=<deviceId>` e URI SAN `urn:tcc:device:<deviceId>`. CSR contém somente chave pública e atributos; não leva private key, senha Wi-Fi ou token.

Estados persistentes: `UNPROVISIONED` (Ed25519 ausente on-chain), `PROVISIONED` (Ed25519 registrada, aguardando emissão/importação TLS) e `TLS_PROVISIONED` (certificado correspondente salvo). Estado antigo `PROVISIONED` continua compatível. A chave TLS não é regenerada quando existe valor em NVS; falha de leitura/integridade interrompe boot, sem sobrescrever.

### Enrollment e estado

`EnergyRegistry` e fonte de verdade permanente para `meterId`, `deviceId`, public key Ed25519 e estado ativo. `deviceIdentity` e campo administrativo antigo; nao substitui public key. `publicKey == 0` representa `UNPROVISIONED`; chave registrada representa `PROVISIONED`.

Operador gera token de uso único com `npm run enrollment:create -- --meter-id 1`. Token de 256 bits tem validade configurável (900 s padrão) e fica apenas em RAM na ESP32. Enviar `e:<token>` inicia bootstrap via HTTPS na porta `ORACLE_ENROLLMENT_PORT`, separada do listener mTLS. Firmware envia CSR junto de `deviceId`, `meterId`, publicKey Ed25519, token e prova Ed25519. Transcript `tcc-enrollment-v2` assina também SHA-256 do CSR. Private keys nunca entram no payload. Depois de HTTP 201, token sai da RAM e estado `PROVISIONED` é salvo.

Oracle valida CSR e identidade on-chain, provisiona Ed25519 uma vez e salva CSR público em storage temporário. Administrador assina fora do Oracle runtime com `npm run tls:sign-client-csr -- <csr> <deviceId> <client-cert.pem>`. Client CA private key permanece na estação administrativa. Operador envia certificado público como `c:<base64-certificado>` no Serial Monitor. Firmware valida parse do certificado, public key correspondente à TLS private key persistida e CN igual ao deviceId antes de salvar certificado e avançar para `TLS_PROVISIONED`.

Se on-chain já estiver `PROVISIONED` mas certificado TLS faltar, usar token novo com `npm run enrollment:create -- --meter-id 1 --tls-only`. Firmware repete CSR/prova usando a mesma chave Ed25519; Oracle não chama `provisionDevice` novamente.

Boots seguintes carregam as mesmas chaves TLS/Ed25519 e certificado. Leituras só saem em `TLS_PROVISIONED`; antes disso não há tentativa mTLS nem fallback TLS unilateral. Oracle obtém deviceId do URI SAN, confirma ativo/provisionado em `EnergyRegistry`, confere IDs do payload e valida assinatura Ed25519 contra chave on-chain.

Reset de desenvolvimento exige redeploy de contrato e apagamento deliberado da NVS/flash do prototipo; faca ambos juntos e gere nova identidade/token. Nao limpar apenas a ESP32 mantendo meter provisionado. Nao existe reset de identidade para producao.

## Sequence

Antes de cada transmissao, firmware incrementa e persiste sequence. Falha HTTPS consome numero; isso evita reutilizacao acidental. Reboot recupera valor salvo. NVS indisponivel interrompe envio.

## TLS e logs

Antes do handshake, firmware exige horário válido via NTP. `WiFiClientSecure` valida Server CA, validade temporal e SAN do Oracle via `tls_ca.h`; para `/readings`, apresenta certificado cliente e TLS private key salvos em NVS. Falha mTLS encerra tentativa sem POST e nunca cai para HTTPS unilateral. Enrollment usa apenas listener bootstrap TLS de servidor.

```text
[TLS] Connecting to Oracle 192.168.x.x:3001
[TLS] Server certificate verified
[TLS] Client certificate accepted
[TLS] Mutual authentication enabled
[HTTP] POST /enrollment over HTTPS
[ORACLE] HTTPS response: 201
```

Nunca usar `setInsecure()`. Nunca imprimir TLS/Ed25519 private key, CA private key, senha Wi-Fi ou token. Logs podem mostrar deviceId, estado e fingerprint do certificado. Private key TLS permanece em NVS sem proteção dedicada; Secure Boot e Flash Encryption são etapas futuras.

## Protocolo

Bytes canonicos sao UTF-8 ASCII, sem JSON, com campos nesta ordem e separados por `\n`:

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

Inteiros usam decimal sem zeros a esquerda; booleanos sao `true` ou `false`; device ID usa UTF-8 e deve caber em 32 bytes. SHA-256 desses bytes e assinado com Ed25519.

## Compilar, testar e gravar

```sh
pio device list
pio run
pio test -e native
pio run -t upload --upload-port /dev/ttyUSB0
pio device monitor --port /dev/ttyUSB0 --baud 115200
```

Use somente porta retornada por `pio device list`.

## Limitacoes

### Protege

- canal cifrado, autenticação do Oracle e do dispositivo via mTLS;
- integridade da mensagem;
- autenticidade do dispositivo via assinatura Ed25519;
- replay basico atraves de sequence persistente;
- associacao on-chain entre deviceId, meterId e chave publica;
- bootstrap controlado por token expiravel e prova de posse.

### Ainda nao protege

- extração física das private keys Ed25519/TLS;
- firmware malicioso;
- comprometimento fisico do dispositivo;
- comprometimento do canal sem a CA correta;
- Secure Boot;
- Flash Encryption.
- OTA com binario assinado, anti-rollback em eFuse, secure element e rotação automatizada de certificados.

## Firmware Security Roadmap

1. Calibracao dos sensores
2. Sensor fisico de tamper e lacre
3. Protecao avancada da chave
4. Secure Boot
5. Flash Encryption
6. OTA com binario assinado (hoje: hash on-chain via Oracle)
7. Anti-rollback em eFuse (hoje: piso de `securityVersion` na NVS e no contrato)
8. Atestacao da versao em execucao (hoje: autodeclarada e registrada on-chain)
