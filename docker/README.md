# Infraestrutura Docker (ambiente local)

Sobe Anvil, deploy/seed do `EnergyRegistry`, Oracle, OTA, Client e Distributor. ESP32 e MetaMask continuam fora dos containers.

## Pré-requisitos
- Docker + Docker Compose v2, Git (clone com submódulos: `git clone --recurse-submodules` ou `git submodule update --init`; `contracts/lib/forge-std` é necessário).
- Nenhum Node/Python/Foundry no host.

## Início rápido
```sh
cp .env.example .env        # preencha ORACLE_PRIVATE_KEY
./docker/scripts/up.sh
```
`up.sh` faz, nesta ordem: `docker compose down` → Anvil (healthy) → `certs-init` → `contracts-init` (Deploy.s.sol + Seed.s.sol, grava `.docker/local.env`) → lê o endereço → exporta `ENERGY_REGISTRY_ADDRESS` → build dos frontends/Oracle/OTA → `docker compose up -d --wait`.

`ORACLE_PRIVATE_KEY`: chave da conta #0 do Anvil (a mesma que o `Seed.s.sol` autoriza como Oracle). Os containers sobem o Anvil com contas padrão; a chave é pública e só serve para teste local. Obtenha-a em `docker compose logs anvil` (ou na documentação do Anvil). Ela fica só no `.env` (ignorado pelo Git).

## Serviços e portas (publicadas em `127.0.0.1` por padrão)
| Serviço | Host | Container | Observação |
|---|---|---|---|
| anvil | 8545 | 8545 | RPC, chain ID 31337 |
| client | 5173 | 8080 | nginx estático |
| distributor | 5174 | 8080 | nginx estático |
| oracle | 3001 / 3002 | 3001 / 3002 | 3001 readings (mTLS), 3002 enrollment |
| ota | 3443 | 3443 | HTTPS, `/api/firmware/latest` |

Para o ESP32 acessar Oracle/OTA pela LAN: `PUBLISH_HOST=0.0.0.0` no `.env` (e regenere certs com SAN do seu IP, ver abaixo).

## Rede: navegador vs. containers
- Navegador/MetaMask → `http://127.0.0.1:8545` (valor de `VITE_ANVIL_RPC_URL`, embutido no build).
- Containers (Oracle etc.) → `http://anvil:8545` (rede Docker `tcc`). Nunca use `127.0.0.1` dentro de containers.

## Endereço do EnergyRegistry
Vem do deploy daquele ambiente; nunca é fixo. Fica em `.docker/local.env` (ignorado pelo Git, sem chaves). `VITE_*` é embutido no build (não é segredo e não é lido em runtime): se o contrato for reimplantado, reconstrua os frontends (`./docker/scripts/up.sh` já faz isso). Para ver: `cat .docker/local.env`.

## MetaMask
Rede personalizada: RPC `http://127.0.0.1:8545`, Chain ID `31337`, moeda ETH. Importe contas de teste do Anvil (Client A/B/C = contas #1, #2, #3; Distributor = #0). Se reiniciar o Anvil, redefina a conta no MetaMask (Configurações → Avançado → Limpar dados da aba de atividade) para zerar nonces.

## Acesso
- Client: http://127.0.0.1:5173
- Distributor: http://127.0.0.1:5174

## Certificados (somente desenvolvimento)
`certs-init` gera, em volumes nomeados, CA/servidor do Oracle e OTA (SAN: `localhost`, `oracle`, `ota`, `127.0.0.1`) e a Client CA (chave privada em volume `tcc_client-ca`, nunca montada no Oracle). Para outro SAN (ex.: IP da LAN): ajuste `CERT_SAN` em `docker/scripts/gen-certs.sh` e `docker compose down -v`. Copie a CA pública para o firmware:
```sh
docker compose run --rm --no-deps -v "$PWD:/out" --entrypoint cp oracle /certs/ca.crt /out/oracle-ca.crt
```
Enrollment/CSR: `docker compose exec oracle npm run enrollment:create -- --meter-id 1` (o script de assinatura da Client CA continua offline, fora do runtime do Oracle).

## OTA
Firmware vem de `services/ota/firmware/` (gerado por `services/ota/scripts/publish-firmware.py`, montado somente leitura). Sem `manifest.json` o endpoint retorna 404.

## Operação
```sh
docker compose ps
docker compose logs -f [serviço]
docker compose down            # para tudo (certs preservados)
docker compose down -v         # também apaga volumes (certs, dados do Oracle)
./docker/scripts/up.sh         # reconstrói do zero (Anvil limpo, novo deploy)
docker compose build --no-cache
```
`docker compose up` direto, sem `up.sh`, falha por falta de `ENERGY_REGISTRY_ADDRESS`.

## Troubleshooting
- `permission denied ... docker.sock`: adicione seu usuário ao grupo `docker`.
- `forge-std` ausente no build do contracts-init: `git submodule update --init`.
- Frontend mostra "Configure VITE_ENERGY_REGISTRY_ADDRESS": rebuild via `up.sh`.
- Oracle reinicia com "no bytecode": Anvil foi reiniciado sem novo deploy; rode `up.sh`.
- Oracle sem `ORACLE_PRIVATE_KEY`: preencha `.env`.
- MetaMask com nonce/saldo incoerente após reiniciar Anvil: limpe dados da aba de atividade.
