# Firmware seguro ESP32

Primeira versão do firmware de identidade e autenticação de medições do TCC.
Sensores reais, OTA, TLS, Secure Boot e Flash Encryption permanecem fora desta etapa.

## Arquitetura

`main.cpp` coordena boot, Wi-Fi, NTP, sequence, medição simulada, assinatura e HTTP.

- `identity.*`: device ID fixo e identidade Ed25519 persistida em NVS/Preferences.
- `sequence_store.*`: reserva monotônica persistente de sequence.
- `protocol.*`: serialização canônica, SHA-256 e JSON HTTP.
- `crypto.*`: chamada à biblioteca `rweather/Crypto`.
- `measurement.*`: valores simulados em unidades do contrato.
- `transport.*`: Wi-Fi e `POST /readings`.

Hardware alvo: ESP32-WROOM-32 / DOIT ESP32 DEVKIT V1. A placa configurada é `doit-devkit-v1`; confirme antes do upload.

## Requisitos e configuração

Instale PlatformIO CLI ou a extensão PlatformIO para VS Code. Copie configuração local:

```sh
cp src/secrets.example.h src/secrets.h
```

Edite `src/secrets.h` com SSID, senha Wi-Fi e endereço LAN do computador que executa Oracle.
`secrets.h` é ignorado pelo Git. Nunca coloque chave privada nesse arquivo.

Valores fixos desta versão:

```text
deviceId = ESP32-001
meterId = 1
intervalo = 10 segundos
```

## Criptografia e identidade

Ed25519 é usado por interoperabilidade ESP32/Node e por API madura da biblioteca
`rweather/Crypto`. A ESP32 gera chave na primeira inicialização e grava private/public key em NVS.
Boots seguintes carregam os mesmos bytes. O firmware mostra somente device ID, meter ID e public key.

A private key não é enviada, serializada ou impressa. NVS não é secure element: extração física ainda é possível.

Após primeiro boot, copie a public key hexadecimal para `services/oracle/devices.json`, seguindo
`devices.example.json`. O registro associa `deviceId` a `meterId` e public key.

## Sequence

Antes de cada transmissão, o firmware incrementa e persiste sequence. Falha HTTP consome o número;
isso evita reutilização acidental. Reboot recupera valor salvo. NVS indisponível interrompe envio.

## Protocolo

Bytes canônicos são UTF-8 ASCII, sem JSON, com campos nesta ordem e separados por `\n`:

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

Inteiros usam decimal sem zeros à esquerda; booleanos são `true` ou `false`; device ID usa UTF-8 e deve caber em 32 bytes.
O firmware calcula SHA-256 desses bytes e assina o digest com Ed25519. A assinatura enviada é hex `0x` + 64 bytes.

`dataHash` é diferente: Oracle calcula o hash `keccak256(abi.encode(...))` exigido pelo contrato atual.

## Compilar, testar e gravar

```sh
pio device list
pio run
pio test -e native
pio run -t upload --upload-port /dev/ttyUSB0
pio device monitor --port /dev/ttyUSB0 --baud 115200
```

Use somente a porta retornada por `pio device list`. Esta máquina atualmente não possui `pio` no PATH,
portanto build, upload e monitor físico ainda precisam ser executados após instalar PlatformIO.

Logs esperados não incluem private key:

```text
[BOOT] ESP32 starting
[IDENTITY] Device ID: ESP32-001
[IDENTITY] Meter ID: 1
[IDENTITY] Public key: 0x...
[SEQUENCE] Persistent store ready
[HTTP] POST /readings
```

## Limitações

Protege integridade/autenticidade perante Oracle e replay básico por sequence persistente.
Não protege extração física de chave, firmware malicioso, rede sem TLS, enrollment, Secure Boot,
Flash Encryption, eFuses ou substituição de hardware. Ed25519 não é verificado diretamente pela EVM nesta fase.

Se o monitor mostrar `[HTTP] TCP connection failed`, confirme que `ORACLE_HOST` é o IPv4 da máquina
na mesma LAN e libere a porta configurada no firewall. Em Ubuntu com UFW:

```sh
sudo ufw allow 3001/tcp
```
