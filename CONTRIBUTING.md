# Guia de desenvolvimento

Padrões e procedimentos para alterar este repositório sem quebrar as integrações entre firmware, Oracle, contrato e dApps. Visão geral e comandos: [`README.md`](README.md). Arquitetura: [`docs/arquitetura.md`](docs/arquitetura.md). Segurança e pendências: [`docs/seguranca.md`](docs/seguranca.md).

## Princípios

- **O contrato é a autoridade final.** Oracle e UI validam, mas não substituem as regras on-chain.
- **Camadas separadas.** Firmware mede e assina; Oracle valida e publica; contrato registra e impõe regras. Nenhum componente assume o papel de outro.
- **Troca de titular com aviso público.** Com cliente associado, trocar a carteira exige proposta da distribuidora e aviso de 7 dias (ou o aceite do cliente atual). O intervalo de envio é fixo no firmware.
- **Sem ponto flutuante em valores on-chain.** Inteiros em mili-unidades (mV, mA, mW, Wh; `powerFactor` × 1000); em TypeScript, `bigint`, nunca `number`.
- **Legibilidade antes de otimização.** Contrato com NatSpec, sem `assembly` nem bit-shifting; validação só com Foundry, com teste positivo e negativo para cada regra.
- **Escopo enxuto.** Sem token, NFT ou funcionalidade alheia ao TCC; nada de firmware (binário, hash ou catálogo) on-chain; histórico relevante não é apagado; mudanças importantes emitem eventos.
- **Honestidade acadêmica.** Limitações ficam explícitas; roadmap não é apresentado como implementado; resultados só com evidência e método.

## Idioma e estilo

- Documentação, comentários, docstrings e mensagens de commit em português brasileiro.
- Identificadores públicos ficam como estão, mesmo em inglês: funções, eventos, erros e structs do contrato (ABI), campos JSON, rotas HTTP, variáveis de ambiente, chaves e namespaces NVS, comandos seriais e tipos exportados. Renomeá-los exige migração.
- Mensagens de erro HTTP do Oracle, logs `Serial` do firmware e mensagens do RPC Gateway ficam em inglês: testes, scripts, o smoke test do deploy e a documentação as citam literalmente.
- Comente o **porquê** (decisão, restrição, segurança, concorrência, persistência, recuperação), não o que o código já diz.
- Documentação idiomática por linguagem: NatSpec (Solidity), TSDoc (TypeScript), docstrings (Python), `///` (C++ do firmware).
- Formatação: `forge fmt` nos contratos; nos demais componentes, siga o estilo do arquivo vizinho (não há formatador automático configurado).

## Comandos por componente

| Componente | Build / verificação | Testes |
|---|---|---|
| `contracts/` | `forge fmt --check && forge build --sizes` | `forge test -vvv` |
| `services/oracle/` | `npm run typecheck && npm run build` | `npm test`; integração: `ORACLE_RPC_URL=http://127.0.0.1:18545 npm run test:integration` |
| `apps/client/`, `apps/distributor/` | `npm run build` | `npm test`; integração com Anvil + Deploy + Seed (ver README §13) |
| `docker/rpc-gateway/` | — | `npm test` |
| `firmware/esp32/` | `pio run -e esp32dev` | `pio test -e native` |
| Compose | `docker compose -f compose.yaml config -q` | — |

- Os testes do Oracle e as suítes de integração dos dApps carregam `contracts/out`: rode `forge build` antes.
- **Nunca** rode as suítes de integração contra o Anvil de desenvolvimento em `8545`; use um Anvil efêmero por suíte (`18545`, `18546`, ...).
- O CI (`.github/workflows/ci.yml`) roda todas as suítes. Não marque testes como pulados nem reduza verificações para obter verde.

## Checklist antes de alterar componentes críticos

### Interface pública do contrato

1. Testes Foundry positivos e negativos para a regra nova ou alterada.
2. `npm run generate --prefix packages/abi` e commit do `packages/abi/EnergyRegistry.json` junto com o contrato.
3. Atualize só onde for afetado: chamadas do Oracle (`blockchain.ts`), `packages/types`, dApps e protocolo do firmware.
4. **VPS:** um merge para `main` não reimplanta o contrato. Planeje a migração deliberada (`docs/leitura-consolidada.md` §7) junto com o merge e sinalize isso no PR.

### Protocolo ESP32 ↔ Oracle

- O texto canônico assinado está pareado em `firmware/esp32/src/protocol.cpp` e `services/oracle/src/canonical.ts` (enrollment: `enrollment_protocol.cpp` e `enrollment.ts`). Ordem dos campos, representação decimal e `tamperDetected` precisam continuar idênticos; qualquer mudança invalida as assinaturas e exige nova versão do protocolo.
- O `dataHash` on-chain (`keccak256(abi.encode(...))`) é outro hash: alinhe `EnergyRegistry.computeDataHash` e `computeReadingHash` do Oracle.
- Mantenha o contrato de status HTTP (201/200 confirmado, 502/504 reenviar, 409/422 descartar), que o firmware classifica em `classifyOracleStatus`.
- Atualize `docs/protocol/esp32-oracle.md`.

### Identidade, TLS e segredos

- Duas chaves distintas: Ed25519 (conteúdo e enrollment) e P-256 (mTLS). Nunca misture, imprima, transmita ou regenere chaves privadas.
- A identidade precisa coincidir em três lugares: URI SAN `urn:tcc:device:<deviceId>`, `deviceId`/`meterId` do JSON e o mapeamento on-chain.
- O listener de leituras nunca cai para TLS unilateral; nunca use `WiFiClientSecure::setInsecure()`.
- Nunca commite `.env`, `.docker/vps.env`, certificados ou chaves, dados de token/CSR, nem `src/secrets.h` e `src/tls_ca.h` do firmware.

### Firmware

- Modos são gates deliberados: `SENSOR_TEST` nunca assina/envia; `REAL` só envia com `calibrationValid = true`. Mantenha valores ADC brutos separados dos campos calibrados.
- Não renomeie namespaces/chaves NVS (`identity`, `tlsidentity`, `energy`): dispositivos gravados perderiam chaves e contadores. O namespace `ota` de dispositivos antigos fica órfão e sem efeito.
- Não há OTA: o firmware é gravado por USB e a versão (`FIRMWARE_VERSION`) é só informativa. Versão no contrato = `major*10000 + minor*100 + patch` (o dApp Distributor converte o texto `1.2.3`).
- Não altere `platformio.ini`, partições, `sdkconfig.defaults` ou o env `esp32dev_secureboot` sem validação em bancada; o bootloader do Secure Boot grava eFuses (irreversível).

### Infraestrutura

- Foundry fixado em `v1.8.5` em `compose.yaml`, `contracts/Dockerfile` e `ci.yml`; altere os três juntos. Mudar a versão na VPS exige recriar a chain.
- **Nunca** rode `docker/scripts/vps-up.sh` ou `deploy-vps.sh` localmente. O deploy acontece pelo workflow após o CI.

## Commits e pull requests

- Mensagens no formato `tipo(escopo): descrição` em pt-BR (ex.: `feat(firmware): ...`, `docs: ...`), como no histórico.
- PR para `main` dispara o CI; o merge em `main` dispara o deploy na VPS.
- Descreva no PR: o que muda, testes executados, impacto em ABI/protocolo/NVS e se a VPS precisa de migração.
