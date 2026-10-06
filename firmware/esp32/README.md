# Firmware seguro ESP32

Firmware de identidade e autenticacao de medicoes do TCC. TLS agora protege o canal ESP32 -> Oracle. OTA, Secure Boot e Flash Encryption permanecem fora desta etapa.

## Arquitetura

`main.cpp` coordena boot, Wi-Fi, NTP, sequence, modos de medicao, assinatura e HTTPS.

- `identity.*`: device ID fixo e identidade Ed25519 persistida em NVS/Preferences.
- `sequence_store.*`: reserva monotona persistente de sequence.
- `protocol.*`: serializacao canonica, SHA-256 e JSON HTTPS.
- `crypto.*`: chamada a biblioteca `rweather/Crypto`.
- `measurement.*`: tipos RAW, conversao calibrada e valores simulados do contrato.
- `sensor_math.*`: offset, RMS, potencia, fator de potencia e energia.
- `sensors.*`: aquisicao ADC e relatorio serial isolados do protocolo e Oracle.
- `transport.*`: Wi-Fi, NTP gate, TLS validado e `POST /readings`.

Hardware alvo: ESP32-WROOM-32 / DOIT ESP32 DEVKIT V1. Placa configurada: `doit-devkit-v1`.

## Requisitos e configuracao

Instale PlatformIO CLI ou extensao PlatformIO. Copie configuracao local:

```sh
cp src/secrets.example.h src/secrets.h
```

Edite `src/secrets.h` com SSID, senha Wi-Fi e endereco LAN do Oracle. `secrets.h` e ignorado pelo Git. Nunca coloque chave privada nesse arquivo.

Gere os certificados no Oracle e copie somente a CA publica para o trust anchor local:

```sh
cd services/oracle
CERT_SAN='IP:192.168.0.110,DNS:oracle.local' ./scripts/generate-dev-certs.sh
```

Copie `services/oracle/certs/ca.crt` para `src/tls_ca.h` conforme `src/tls_ca.example.h`. `tls_ca.h` e ignorado pelo Git. O firmware nunca recebe `ca.key`, `server.key` ou qualquer chave privada. O certificado precisa conter SAN para `ORACLE_HOST`; mudar o IP exige gerar certificado novamente.

## Modos de firmware

`Config::firmwareMode`, em `src/config.h`, define `SENSOR_TEST`, `SIMULATION` ou `REAL`. `SENSOR_TEST` e modo padrao durante validacao de hardware.

### SENSOR_TEST

Inicializa sensores e imprime diagnostico serial. Produz `RawMeasurement` com valores ADC, potencia em dominio bruto e energia provisoria em ADC^2 h. Nao cria `Measurement` oficial, nao assina e nao faz POST para Oracle ou blockchain. Fatores `1.0` sao provisorios e nao significam calibracao fisica.

### SIMULATION

Mantem fluxo validado: `Measurement` simulado em unidades fisicas, serializacao canonica, hash SHA-256, assinatura Ed25519, HTTPS para Oracle e processamento posterior da blockchain. Nao depende dos sensores nem da calibracao.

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

Ed25519 e usado por interoperabilidade ESP32/Node. A ESP32 gera chave na primeira inicializacao e grava private/public key em NVS. Boots seguintes carregam os mesmos bytes. O firmware mostra somente device ID, meter ID e public key.

A private key nao e enviada, serializada ou impressa. NVS nao e secure element.

### Enrollment e estado

`EnergyRegistry` e fonte de verdade permanente para `meterId`, `deviceId`, public key Ed25519 e estado ativo. `deviceIdentity` e campo administrativo antigo; nao substitui public key. `publicKey == 0` representa `UNPROVISIONED`; chave registrada representa `PROVISIONED`.

Com Oracle HTTPS em execucao, operador gera token de uso unico com `npm run enrollment:create -- --meter-id 1`. Token tem 256 bits aleatorios, validade configuravel (`ORACLE_ENROLLMENT_TOKEN_TTL_SECONDS`, padrao 900 s) e fica em memoria volatil da ESP32. No Serial Monitor, enviar `e:<token>` e Enter. ESP32 assina transcript `tcc-enrollment-v1` com sua chave ja persistida e envia deviceId, meterId, publicKey, token e prova via HTTPS. Private key nunca entra no payload. Token e removido da RAM e estado `PROVISIONED` gravado em NVS somente apos HTTP 201.

Boots seguintes carregam a mesma private/public key e estado provisionado. Leituras so sao enviadas em `PROVISIONED`; Oracle consulta `EnergyRegistry` a cada leitura e valida assinatura contra a chave oficial. Nao existe mais copia de identidade em arquivo local Oracle.

Reset de desenvolvimento exige redeploy de contrato e apagamento deliberado da NVS/flash do prototipo; faca ambos juntos e gere nova identidade/token. Nao limpar apenas a ESP32 mantendo meter provisionado. Nao existe reset de identidade para producao.

## Sequence

Antes de cada transmissao, firmware incrementa e persiste sequence. Falha HTTPS consome numero; isso evita reutilizacao acidental. Reboot recupera valor salvo. NVS indisponivel interrompe envio.

## TLS e logs

Antes do handshake, firmware exige horario valido via NTP. `WiFiClientSecure` valida cadeia, validade temporal e SAN do Oracle usando CA configurada em `tls_ca.h`. Falha de certificado, timeout ou handshake encerra tentativa sem enviar `POST /readings`.

```text
[TLS] Connecting to Oracle 192.168.x.x:3001
[TLS] Certificate verified
[HTTP] POST /enrollment over HTTPS
[ORACLE] HTTPS response: 201
```

Nunca usar `setInsecure()`. Se CA estiver ausente ou incorreta, conexao deve falhar.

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
activePowerMw=220000000
energyWh=1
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

- integridade da mensagem;
- autenticidade do dispositivo via assinatura Ed25519;
- replay basico atraves de sequence persistente;
- associacao on-chain entre deviceId, meterId e chave publica;
- bootstrap controlado por token expiravel e prova de posse.

### Ainda nao protege

- extracao fisica da chave privada;
- firmware malicioso;
- comprometimento fisico do dispositivo;
- comprometimento do canal sem a CA correta;
- Secure Boot;
- Flash Encryption.

## Firmware Security Roadmap

1. Calibracao dos sensores
2. Sensor fisico de tamper e lacre
3. Protecao avancada da chave
4. Secure Boot
5. Flash Encryption
6. OTA seguro
7. Anti-rollback de firmware
8. Registro de versao e hash do firmware no sistema
