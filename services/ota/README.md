# Serviço OTA

Servidor OTA em Python (somente stdlib), sem banco de dados. Distribui os binários de firmware por versão via HTTPS. **Não decide nada**: qual versão cada medidor instala e qual SHA-256 ela deve ter vêm do contrato `EnergyRegistry`, consultado pelo ESP32 através do Oracle. Fluxo completo: [`docs/ota-remoto.md`](../../docs/ota-remoto.md).

## Estado de segurança

- A integridade vem do hash on-chain: o ESP32 calcula o SHA-256 durante a gravação e aborta se ele não coincidir com o `firmwareHash` registrado pela distribuidora. Quem controla este servidor não consegue instalar um binário diferente do registrado.
- A imagem `firmware.bin` (env `esp32dev`) não é assinada. Secure Boot V2 está PREPARADO, NÃO ATIVO; nenhum eFuse foi gravado.
- O servidor não autentica o cliente; qualquer versão publicada pode ser baixada (o binário não é segredo).
- A chave de assinatura Secure Boot fica fora do repositório (ver `firmware/esp32/README.md`) e nunca vai para o servidor nem para a ESP32.

## Iniciar

```sh
cd services/ota
CERT_SAN='IP:192.168.0.110,DNS:ota.local' ./scripts/generate-dev-certs.sh   # uma vez; IP da sua LAN
python3 server.py                                                            # HTTPS em 0.0.0.0:3443
```

Variáveis: `OTA_PORT` (3443), `OTA_BIND_HOST`, `OTA_CERT_DIR`, `OTA_FIRMWARE_DIR`. Libere a porta na LAN no firewall local, se houver (ex.: `ufw allow from 192.168.0.0/24 to any port 3443 proto tcp`).

`certs/` e `firmware/` são ignorados pelo Git. Copie somente a CA pública para o firmware:

```sh
cd firmware/esp32
{ echo '#pragma once'; echo; echo 'static constexpr char OTA_CA_CERT[] = R"PEM('; cat ../../services/ota/certs/ca.crt; echo ')PEM";'; } > src/tls_ota_ca.h
```

O firmware valida o servidor pelo nome `ota.local` (SAN DNS; o mbedTLS não confere SAN de IP). `OTA_HOST`, `OTA_PORT` e `OTA_TLS_SERVER_NAME` podem ser sobrescritos em `src/secrets.h`. Nunca use `setInsecure()`.

## Gerar e publicar firmware

A versão embarcada vem de `FIRMWARE_VERSION` (padrão `1.0.0` em `src/config.h`) e o nível anti-rollback de `FIRMWARE_SECURITY_VERSION` (padrão `1`):

```sh
cd firmware/esp32
PLATFORMIO_BUILD_FLAGS='-DFIRMWARE_VERSION=\"1.1.0\"' pio run -e esp32dev
../../services/ota/scripts/publish-firmware.py 1.1.0
```

O script copia `.pio/build/esp32dev/firmware.bin` para `firmware/10100.bin` (versão on-chain = `major*10000 + minor*100 + patch`) e imprime versão, tamanho e `sha256`. Em seguida, no dApp Distributor: **Firmware → Registrar versão** (mesma versão, mesmo hash e mesmo nível de segurança) → **Autorizar** → atribuir ao medidor: direto se ele ainda não tem cliente; senão, como proposta que o cliente aprova no dApp Client (atualização de segurança: aplicável após 7 dias de aviso).

## Endpoint

- `GET /firmware/<versão>.bin` → binário (`Content-Length`); versão só com dígitos, senão `404`.

## Testes

```sh
cd services/ota && python3 test_server.py
cd firmware/esp32 && pio test -e native
```

## Limitações

- Imagem não assinada e sem verificação de assinatura no dispositivo; Secure Boot não ativo; sem Flash Encryption.
- O hash chega ao ESP32 via Oracle: um Oracle comprometido poderia indicar outro hash (ver [`docs/ota-remoto.md`](../../docs/ota-remoto.md#6-limitações-honestidade-acadêmica)).
- Servidor de desenvolvimento (`http.server`): uma thread por conexão, sem limite, e o log não escapa caracteres de controle do caminho requisitado (ver [`docs/seguranca.md`](../../docs/seguranca.md)).
- O caminho TLS não é coberto por `test_server.py` (os testes usam HTTP simples).
