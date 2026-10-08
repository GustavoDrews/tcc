# Serviço OTA

Servidor OTA em Python (somente stdlib), sem banco de dados. Pode ser executado diretamente para desenvolvimento local ou como serviço Docker na stack local/VPS. Publica manifesto e firmware por HTTPS.

## Estado de seguranca

- Secure Boot V2 esta PREPARADO, NAO ATIVO; nenhum eFuse foi gravado. O hardware atual NAO rejeita firmware nao assinado.
- O OTA usa o env `esp32dev`: imagem `firmware.bin` sem assinatura. A integridade vem de HTTPS (CA pinada no firmware) mais SHA-256 e tamanho do manifesto. Quem controla o servidor controla o firmware instalado.
- O firmware ignora versões iguais ou menores no fluxo normal; isso não é anti-rollback resistente a adulteração nem rollback por falha de boot.
- A chave de assinatura Secure Boot fica fora do repositorio (ver `firmware/esp32/README.md`) e nunca vai para o servidor nem para a ESP32.

## Iniciar

```sh
cd services/ota
CERT_SAN='IP:192.168.0.110,DNS:ota.local' ./scripts/generate-dev-certs.sh   # uma vez; IP da sua LAN
python3 server.py                                                            # HTTPS em 0.0.0.0:3443
```

Variaveis: `OTA_PORT` (3443), `OTA_BIND_HOST`, `OTA_CERT_DIR`, `OTA_FIRMWARE_DIR`. Libere a porta na LAN no firewall local, se houver (ex.: `ufw allow from 192.168.0.0/24 to any port 3443 proto tcp`).

`certs/` e `firmware/` sao ignorados pelo Git. Copie somente a CA publica para o firmware:

```sh
cd firmware/esp32
{ echo '#pragma once'; echo; echo 'static constexpr char OTA_CA_CERT[] = R"PEM('; cat ../../services/ota/certs/ca.crt; echo ')PEM";'; } > src/tls_ota_ca.h
```

O firmware valida o servidor pelo nome `ota.local` (SAN DNS; mbedTLS nao confere SAN de IP). `OTA_HOST`, `OTA_PORT` e `OTA_TLS_SERVER_NAME` podem ser sobrescritos em `src/secrets.h`. Nunca use `setInsecure()`.

## Gerar e publicar firmware

A versao embarcada vem de `FIRMWARE_VERSION` (padrao em `src/config.h`, `1.0.0`). Para gerar uma nova:

```sh
cd firmware/esp32
PLATFORMIO_BUILD_FLAGS='-DFIRMWARE_VERSION=\"1.0.1\"' pio run -e esp32dev
../../services/ota/scripts/publish-firmware.py 1.0.1
```

O script copia `.pio/build/esp32dev/firmware.bin` para `firmware/firmware-1.0.1.bin` e escreve `firmware/manifest.json` (`version`, `file`, `size`, `sha256`). O servidor le o manifesto a cada requisicao.

## Endpoints

- `GET /api/firmware/latest` -> `{version, size, sha256, downloadUrl, signed:false}`
- `GET /api/firmware/download` -> binario (`Content-Length`)

## Atualizar a ESP32

Grave a versao base uma vez por USB (`pio run -e esp32dev -t upload --upload-port /dev/ttyACM0`). No monitor serial envie `o` para verificar agora; o firmware tambem verifica 60 s apos o boot e a cada hora. Fluxo: consulta, compara versao, baixa, calcula SHA-256, `Update.end`, reboot. Se a versao do servidor nao for maior, nada acontece. Erros (servidor fora, 404, SHA incorreto, certificado invalido) abortam sem finalizar a atualizacao; a medicao continua.

Log esperado:

```text
[OTA] Current version: 1.0.0
[OTA] Server certificate verified
[OTA] Available version: 1.0.1
[OTA] SHA-256 verified
[OTA] Update installed; restarting
[BOOT] Firmware version: 1.0.1
```

## Testes

```sh
cd services/ota && python3 test_server.py
cd firmware/esp32 && pio test -e native
```

## Limitacoes

- Imagem nao assinada e sem verificacao de assinatura no dispositivo; Secure Boot nao ativo.
- Sem anti-rollback, sem rollback automatico por falha de boot, sem Flash Encryption.
- Um unico firmware, sem autenticacao de cliente e sem gerenciamento de dispositivos.
- Servidor de desenvolvimento (`http.server`), apenas LAN.
