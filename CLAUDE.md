# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Academic prototype (TCC): an ESP32 energy meter signs readings with Ed25519, an Oracle validates them and records them in the `EnergyRegistry` Solidity contract on Anvil (chain ID `31337`), and two React dApps (Client, Distributor) read/administer the contract. Repo docs, comments and commit history are in Portuguese (pt-BR); keep new docs in the same language. Preferred response style (from `.github/copilot-instructions.md`): short and direct, drop filler, keep all technical content; code/commands/paths/error messages verbatim.

## Commands

Run from each component directory. `contracts/lib/forge-std` is a git submodule (`git submodule update --init --recursive` if missing).

| Component | Build / check | Full tests | Single test |
|---|---|---|---|
| Contracts | `forge fmt --check && forge build --sizes` | `forge test -vvv` | `forge test --match-test test_RecordReadingAndCanonicalHash -vvv` |
| Oracle (`services/oracle`) | `npm run typecheck` / `npm run build` | `npm test` | `npm test -- test/validation.test.ts` |
| Oracle integration | ephemeral Anvil, e.g. `anvil --port 18545` | `ORACLE_RPC_URL=http://127.0.0.1:18545 npm run test:integration` | `... -- -t "publishes normal reading"` |
| Client / Distributor (`apps/*`) | `npm run build` (runs `tsc --noEmit`) | `npm test` | `npx vitest run src/blockchain/config.test.ts` |
| RPC Gateway (`docker/rpc-gateway`) | — | `npm test` (`node --test`) | `node --test server.test.js` |
| OTA (`services/ota`) | — | `python3 test_server.py` | `python3 -m unittest test_server.OtaServerTest.test_manifest_and_download_match` |
| Firmware (`firmware/esp32`) | `pio run -e esp32dev` (Secure Boot: `-e esp32dev_secureboot`) | `pio test -e native` | `pio test -e native -f test_sensor_math` |
| Compose | `docker compose -f compose.yaml config -q`; VPS: add `-f compose.vps.yaml` | — | — |

- Oracle tests load `contracts/out/EnergyRegistry.sol/EnergyRegistry.json`: run `forge build` in `contracts/` first.
- Integration suites never show as skipped: `npm test` loads unit tests only; `npm run test:integration` (Oracle, Client, Distributor) loads only the Anvil suite and fails without a node. Run them against an ephemeral Anvil on another port, never the dev node on 8545 (the Oracle suite advances time and toggles automine; the Distributor suite creates a bill). Frontends need Deploy + Seed first: `cd contracts && RPC_URL=http://127.0.0.1:18546 OUTPUT_FILE=/tmp/r.env sh ../docker/scripts/deploy-seed.sh`, then `VITE_ANVIL_RPC_URL` + `VITE_ENERGY_REGISTRY_ADDRESS`. CI runs all of them.
- After any change to the contract's public interface: `npm run generate --prefix packages/abi` (regenerates the versioned `packages/abi/EnergyRegistry.json`), then update Oracle calls, `packages/types`, frontends and firmware protocol only where affected.
- Full local stack: `cp .env.example .env` then `./docker/scripts/up.sh` (runs `docker compose down`, recreates Anvil, generates dev certs, deploys + seeds contract, starts services).
- **Never run** `docker/scripts/vps-up.sh` / `deploy-vps.sh` locally (`--fresh` wipes chain state). Deploy happens via `.github/workflows/deploy-vps.yml` on push to `main`, after `ci.yml` passes.
- Foundry is pinned to `v1.8.5` in `compose.yaml` (`FOUNDRY_VERSION` default), `contracts/Dockerfile` and `ci.yml` (`env.FOUNDRY_VERSION`); change all together. The Docker `stable` tag lags behind (`1.5.1`). Anvil state files are not compatible across versions (1.8.5 cannot load 1.5.1's), so changing the version on the persistent VPS chain requires `vps-up.sh --fresh`.
- A merge to `main` never redeploys the contract: `vps-decide.sh` keeps any contract with bytecode and the right `owner()`, without comparing bytecode. A change to the contract's public interface therefore breaks the VPS Oracle/dApps until the deliberate migration in `docs/leitura-consolidada.md` §7 (this happened with `v0.16.0`). Flag it before merging.

## Architecture

- **`contracts/src/EnergyRegistry.sol` is the single source of truth**: meters, device Ed25519 public keys, authorized Oracles, authorized firmware, monotonic sequence/timestamp, tamper state, readings, tariffs, bills and ETH payments. `contracts/test/EnergyRegistry.t.sol` defines expected behavior; `script/Deploy.s.sol` + `Seed.s.sol` build the demo scenario.
- **Oracle** (`services/oracle`, TypeScript + viem) keeps no off-chain device registry — it reads identity from the contract on every enrollment and reading. `server.ts` runs two separate HTTPS listeners (readings = mTLS only, enrollment = server-auth bootstrap with one-time token + Ed25519 proof + CSR) and serializes operations per device. Validation logic lives in `validation.ts`, `authentication.ts`, `enrollment*.ts`, `blockchain.ts`. Client certificates are signed offline (`scripts/sign-client-csr.sh`), not by the Oracle process.
- **Shared packages** (`packages/abi`, `config`, `types`) are consumed as `file:` deps (`@tcc/abi`, etc.) by Oracle and both apps. `packages/types` models contract structs with `bigint` — never convert on-chain values to `number`.
- **Frontends** have no backend: they talk JSON-RPC directly to Anvil (locally) or through the RPC Gateway (VPS), with writes signed by the injected wallet (`eth_sendRawTransaction`). Contract address/RPC come from `VITE_*` build args. UI checks are not authorization — the contract enforces owner rules.
- **OTA** (`services/ota/server.py`) only serves a manifest (version, size, SHA-256) and binary; it is independent of the Oracle and of on-chain firmware state. `scripts/publish-firmware.py` builds the manifest from the ESP32 build.
- **Firmware**: `main.cpp` orchestrates the measurement cycle; `identity.*` (Ed25519) and `tls_identity.*` (P-256) persist separate identities in NVS; `sequence_store.*`, `transport.*`, `enrollment_protocol.*`, `ota.*` enforce send/enrollment/update gates.

## Cross-component invariants

- **Two distinct hashes**: firmware and Oracle sign/verify SHA-256 of canonical text (fields joined by newline) — paired implementations in `firmware/esp32/src/protocol.cpp` and `services/oracle/src/canonical.ts`, spec in `docs/protocol/esp32-oracle.md`. Separately, the on-chain `dataHash` is `keccak256(abi.encode(...))` for `recordReading`. Field order, decimal representation and inclusion of `tamperDetected` must stay identical across layers.
- **Two distinct keys**: Ed25519 authenticates enrollment and reading content; ECDSA P-256 client cert authenticates TLS. Never mix, print, transmit or regenerate private keys.
- Reading identity must match in three places: mTLS URI SAN (`urn:tcc:device:<deviceId>`), `deviceId`/`meterId` in the JSON, and the on-chain meter mapping. The readings listener must never fall back to one-way TLS; never use `WiFiClientSecure::setInsecure()`.
- `publicKey == bytes32(0)` means unprovisioned; provisioning is one-time (dev reset = fresh contract + wiping ESP32 NVS).
- Firmware modes are deliberate gates: `SENSOR_TEST` never signs/sends; `SIMULATION` exercises the full protocol; `REAL` sends only when `calibrationValid` is true (currently disabled). Keep raw ADC values separate from calibrated `Measurement` fields.
- `tamperDetected` latches on-chain (a `false` after `true` is rejected); sequence and timestamp must strictly increase.

## Secrets and generated files

Never commit `.env`, `.docker/vps.env`, cert/key dirs, enrollment token/CSR data, or firmware `src/secrets.h`, `src/tls_ca.h`, `src/tls_ota_ca.h` (use the `*.example*` templates; only public CA certs). CI fails on tracked sensitive files and secret-like values. `ORACLE_PRIVATE_KEY` locally is Anvil dev account #0 only.

## Diretrizes de Arquitetura (Projeto Acadêmico/TCC)
- O código do smart contract deve ser extremamente legível, simples e bem documentado utilizando o padrão NatSpec.
- Priorize a estabilidade e a segurança lógica. **NÃO** aplique otimizações extremas de gas (como blocos `assembly` ou bit-shifting) que prejudiquem a clareza e a explicação do código.
- Para a validação, utilize exclusivamente a infraestrutura do Foundry.
