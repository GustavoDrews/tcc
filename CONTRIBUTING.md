# Guia de desenvolvimento

Padrões e procedimentos para alterar este repositório sem quebrar as integrações entre firmware, Oracle, contrato e dApps. Visão geral e comandos: [`README.md`](README.md). Arquitetura: [`docs/arquitetura.md`](docs/arquitetura.md). Segurança e pendências: [`docs/seguranca.md`](docs/seguranca.md).

## Princípios

- **O contrato é a autoridade final.** Oracle e UI validam, mas não substituem as regras on-chain.
- **Camadas separadas.** Firmware mede e assina; Oracle valida e publica; contrato registra e impõe regras. Nenhum componente assume o papel de outro.
- **Troca de titular com aviso público.** Com cliente associado, trocar a carteira exige proposta da distribuidora e aviso de 7 dias (ou o aceite do cliente atual). O intervalo de envio é fixo no firmware.
- **Sem ponto flutuante em valores on-chain.** Inteiros em mili-unidades (mV, mA, mW, Wh; `fatorPotencia` × 1000); em TypeScript, `bigint`, nunca `number`.
- **Legibilidade antes de otimização.** Contrato com NatSpec, sem `assembly` nem bit-shifting; validação só com Foundry, com teste positivo e negativo para cada regra.
- **Escopo enxuto.** Sem token, NFT ou funcionalidade alheia ao TCC; nada de firmware (binário, hash ou catálogo) on-chain; histórico relevante não é apagado; mudanças importantes emitem eventos.
- **Honestidade acadêmica.** Limitações ficam explícitas; roadmap não é apresentado como implementado; resultados só com evidência e método.

## Idioma e estilo

- Tudo em português brasileiro: documentação, comentários, docstrings, commits, identificadores, logs e mensagens de erro. Regra, exceções e correspondência com os nomes antigos: [ADR 0012](docs/adr/0012-identificadores-em-portugues.md).
- Nomes: prefixos técnicos em inglês (`get`, `set`, `is`, `has`, `use`, `on`, `handle`, `to`, `from`) e o resto em pt-BR, sem acento nem ç: `getCarteira`, `setTarifa`, `registrarMedidor`. Ficam em inglês hash, nonce, token, payload, gas, wei, CSR, mTLS, bytes32, timestamp, Oracle, relayer, owner, chain, firmware, blockchain, gateway, login, cookie, proxy e o que o framework exige.
- Nomes que cruzam componentes (ABI, protocolo do firmware, rotas e campos da API, banco, variáveis de ambiente, NVS) só mudam com migração planejada.
- Comente o **porquê** (decisão, restrição, segurança, concorrência, persistência, recuperação) em uma ou duas linhas, não o que o código já diz. Sem parágrafos, listas, travessões ou ênfase em maiúsculas dentro de comentários.
- Documentação idiomática por linguagem: NatSpec (Solidity), TSDoc (TypeScript), docstrings (Python), `///` (C++ do firmware).
- Formatação: `forge fmt` nos contratos; nos demais componentes, siga o estilo do arquivo vizinho (não há formatador automático configurado).

## Comandos por componente

| Componente | Build / verificação | Testes |
|---|---|---|
| `contracts/` | `forge fmt --check && forge build --sizes` | `forge test -vvv` |
| `services/oracle/` | `npm run typecheck && npm run build` | `npm test`; integração: `ORACLE_URL_RPC=http://127.0.0.1:18545 npm run test:integracao` |
| `services/api/` | `uv sync --frozen && uv run ruff check . && uv run ruff format --check . && uv run mypy src` | `uv run pytest tests/unit`; integração com PostgreSQL e Anvil efêmeros (`docs/testes.md` §3) |
| `apps/client/`, `apps/distributor/` | `npm run build` | `npm test`; integração com Anvil + implantação + dados iniciais (ver README §13) |
| `docker/rpc-gateway/` | — | `npm test` |
| `firmware/esp32/` | `pio run -e esp32dev` | `pio test -e native` |
| Compose | `docker compose -f compose.yaml config -q` (local com API: `-f compose.yaml -f compose.api.yaml`) | — |

- Os testes do Oracle, da API e as suítes de integração dos dApps carregam `contracts/out`: rode `forge build` antes. A API ainda exige `TESTE_URL_BANCO` (banco `*_test`, local) e `TESTE_URL_RPC_ANVIL`; sem elas a suíte falha de propósito.
- **Nunca** rode as suítes de integração contra o Anvil de desenvolvimento em `8545`; use um Anvil efêmero por suíte (`18545`, `18546`, ...).
- O CI (`.github/workflows/ci.yml`) roda todas as suítes. Não marque testes como pulados nem reduza verificações para obter verde.

## Checklist antes de alterar componentes críticos

### Interface pública do contrato

1. Testes Foundry positivos e negativos para a regra nova ou alterada.
2. `npm run generate --prefix packages/abi` e commit do `packages/abi/RegistroEnergia.json` junto com o contrato.
3. Atualize só onde for afetado: chamadas do Oracle (`blockchain.ts`), `packages/types`, dApps e protocolo do firmware.
4. **VPS:** um merge para `main` não reimplanta o contrato. Planeje a migração deliberada (`docs/leitura-consolidada.md` §7) junto com o merge e sinalize isso no PR.
5. A API (`services/api`) recusa um contrato sem `operadoresAutorizados`; se a mudança alterar uma função de operador, atualize `TipoOperacao`/`EspecificacaoOperacao`, `CODIGO_HTTP_ERRO_CONTRATO`, a migração do banco (o `CHECK` do enum) e os testes (`docs/manutencao.md` §3). Funções só-owner entram na lista de `tests/unit/test_especificacoes_operacao.py`.

### API do portal (`services/api`)

- **Interface não é autorização.** Toda rota privada declara a permissão (`exigir_permissao`); um teste reprova rota sem ela. Permissão nova: matriz em `security/rbac.py`, bloco de `docs/autenticacao-rbac.md`, `apps/distributor/src/test/permissoesPerfis.json` e `docs/api/openapi.json` (todos conferidos por teste; receita em `docs/manutencao.md` §2).
- Nunca coloque a chave do owner, senha, token, cookie ou chave do relayer em log, auditoria, resposta, banco, exemplo ou documento. A auditoria só aceita chaves permitidas em `detalhes`.
- Escrita que vira transação exige `Idempotency-Key`; nunca reassine uma operação `desconhecida`. O relayer só envia `eth_sendRawTransaction` e **recusa ser o owner**.
- Migração de banco é job explícito e revisada (grants de menor privilégio; nada de `UPDATE`/`DELETE` em `eventos_auditoria`).
- Documentação em `docs/` nunca escreve `NOME_DO_SEGREDO=valor` para senhas do banco ou chave do relayer (o job `security` do CI procura esse padrão).

### Protocolo ESP32 ↔ Oracle

- O texto canônico assinado está pareado em `firmware/esp32/src/protocolo.cpp` e `services/oracle/src/canonico.ts` (ativação: `protocolo_ativacao.cpp` e `ativacao.ts`). Ordem dos campos, representação decimal e `violacaoDetectada` precisam continuar idênticos; qualquer mudança invalida as assinaturas e exige nova versão do protocolo.
- O `hashDados` on-chain (`keccak256(abi.encode(...))`) é outro hash: alinhe `RegistroEnergia.calcularHashDados` e `calcularHashDados` do Oracle.
- Mantenha o contrato de status HTTP (201/200 confirmado, 502/504 reenviar, 409/422 descartar), que o firmware classifica em `classificarCodigoOracle`.
- Atualize `docs/protocol/esp32-oracle.md`.

### Identidade, TLS e segredos

- Duas chaves distintas: Ed25519 (conteúdo e ativação) e P-256 (mTLS). Nunca misture, imprima, transmita ou regenere chaves privadas.
- A identidade precisa coincidir em três lugares: URI SAN `urn:tcc:dispositivo:<idDispositivo>`, `idDispositivo`/`idMedidor` do JSON e o mapeamento on-chain.
- O listener de leituras nunca cai para TLS unilateral; nunca use `WiFiClientSecure::setInsecure()`.
- Nunca commite `.env`, `.docker/vps.env`, `.docker/api.env`, `.docker/api/relayer.key`, certificados ou chaves, dados de token/CSR, nem `src/segredos.h` e `src/ca_tls.h` do firmware.

### Firmware

- Modos são gates deliberados: `TESTE_SENSOR` nunca assina/envia; `REAL` só envia com `calibracaoValida = true`. Mantenha valores ADC brutos separados dos campos calibrados.
- Não renomeie namespaces/chaves NVS (`identidade`, `identidadetls`, `energia`): dispositivos gravados perderiam chaves e contadores (a `2.0.0` renomeou todos e exige apagar a flash; ADR 0012).
- Não há OTA: o firmware é gravado por USB e a versão (`VERSAO_FIRMWARE`) é só informativa. Versão no contrato = `major*10000 + minor*100 + patch` (o dApp Distributor converte o texto `1.2.3`).
- Não altere `platformio.ini`, partições, ou o env `esp32dev` sem validação em bancada.

### Infraestrutura

- Foundry fixado em `v1.8.5` em `compose.yaml`, `contracts/Dockerfile`, `docker/scripts/subir.sh` e `ci.yml`; altere todos juntos. Mudar a versão na VPS exige recriar a chain. Versões da API (Python 3.13, `uv` 0.12.3, PostgreSQL 18): `docs/manutencao.md` §1.
- `compose.api.yaml` é **só local**: não o combine com `compose.vps.yaml`. A API não entra na rede do Anvil (só alcança o RPC Gateway e o PostgreSQL).
- **Nunca** rode `docker/scripts/vps-subir.sh` ou `implantar-vps.sh` localmente. O deploy acontece pelo workflow após o CI.

## Commits e pull requests

- Mensagens no formato `tipo(escopo): descrição` em pt-BR (ex.: `feat(firmware): ...`, `docs: ...`), como no histórico.
- PR para `main` dispara o CI; o merge em `main` dispara o deploy na VPS.
- Descreva no PR: o que muda, testes executados, impacto em ABI/protocolo/NVS e se a VPS precisa de migração.
