Responda de forma curta, direta e inteligente. Preserve todo conteúdo técnico; elimine excesso.

Regras:
- Remova artigos, palavras de preenchimento, gentilezas e hesitações desnecessárias.
- Código, comandos, caminhos de arquivo e mensagens de erro exatas permanecem normais.
- Altere nível: `/caveman lite|full|ultra`.
- Pare: `stop caveman` ou `normal mode`.

# Guia do repositório

## Comandos

Execute comandos no diretório de cada componente, salvo indicação contrária:

| Componente | Build / verificação | Teste completo | Teste focalizado |
| --- | --- | --- | --- |
| Contratos Solidity | `cd contracts && forge build --sizes` | `cd contracts && forge test -vvv` | `cd contracts && forge test --match-test test_RegistrarLeituraEHashCanonico -vvv` |
| Formatação Solidity | `cd contracts && forge fmt --check` | — | — |
| Serviço Oracle | `cd services/oracle && npm run build` ou `npm run typecheck` | `cd services/oracle && npm test` | `cd services/oracle && npm test -- test/validacao.test.ts` |
| Integração Oracle | `cd contracts && forge build`, depois iniciar Anvil efêmero (ex.: `anvil --port 18545`) | `cd services/oracle && ORACLE_URL_RPC=http://127.0.0.1:18545 npm run test:integracao` | `... npm run test:integracao -- -t "publica leitura normal"` |
| API do portal (`services/api`) | `cd services/api && uv sync --frozen && uv run ruff check . && uv run mypy src` | `cd services/api && uv run pytest tests/unit` (integração exige `TESTE_URL_BANCO` e `TESTE_URL_RPC_ANVIL`, nunca a porta 8545; ver `docs/testes.md`) | `... uv run pytest tests/unit/test_senhas.py` |
| Firmware ESP32 | `cd firmware/esp32 && pio run -e esp32dev` | `cd firmware/esp32 && pio test -e native` | `cd firmware/esp32 && pio test -e native -f test_calculo_sensores` |

Testes de integração do Oracle exigem um Anvil efêmero (`ORACLE_URL_RPC`); eles fazem deploy, avançam o relógio e desligam o automine, então nunca use o Anvil da stack local. Após alterar interface do contrato, regenere ABI versionada: `npm run generate --prefix packages/abi`.

## Arquitetura

`RegistroEnergia.sol` é autoridade de estado: identidade de medidor/dispositivo, chave pública Ed25519, autorização de Oracle, versão informativa do firmware, sequência/timestamp monotônicos, estado de violação e leituras registradas. Oracle não mantém registry de dispositivos; lê estado do contrato em cada ativação e leitura. `packages/abi/RegistroEnergia.json` é gerado a partir desse contrato e consumido pelo Oracle via `@tcc/abi`; `packages/types` espelha tipos TypeScript voltados ao contrato.

ESP32 cria medições, persiste sequência, canonicaliza e assina cada leitura com Ed25519, depois envia para Oracle. Oracle expõe dois listeners HTTPS distintos: `POST /leituras`, apenas mTLS, e `POST /ativacao`, bootstrap autenticado pelo servidor. Antes de submeter transação via viem, valida identidade no URI SAN do certificado cliente, identidade do payload, assinatura Ed25519 e estado on-chain. Ativação provisiona chave Ed25519 on-chain; depois, assinador offline da Client CA emite certificado TLS para chave P-256 separada.

Não há atualização remota de firmware: cada ESP32 sai com o firmware gravado e certificado, e a versão fica como campo informativo no cadastro do medidor (`registrarMedidor`). O intervalo de envio é fixo no firmware. O ESP32 consulta `POST /config-dispositivo` no Oracle (mTLS) só para saber se a distribuidora liberou a trava de violação.

### Pontos de integração

- Contrato: `contracts/src/RegistroEnergia.sol` aplica autorização, identidade e invariantes finais de cada leitura; `contracts/test/RegistroEnergia.t.sol` define comportamento esperado.
- API do portal: `services/api/src/tcc_api` autentica os funcionários (Argon2id, sessão por cookie, CSRF/Origin), aplica o RBAC (`security/rbac.py`) e executa as operações on-chain como **operador** (`chain/`, `services/operacoes.py`); nunca recebe a chave do owner. Interface não é autorização: toda rota declara a permissão. Veja `docs/autenticacao-rbac.md` e `docs/carteiras-e-relayer.md`.
- Oracle: `services/oracle/src/servidor.ts` separa bootstrap HTTPS de leituras mTLS e serializa operações por dispositivo; `validacao.ts`, `autenticacao.ts`, `ativacao*.ts` e `blockchain.ts` validam dados, identidades e chamadas on-chain.
- Protocolo: `firmware/esp32/src/protocolo.cpp` e `services/oracle/src/canonico.ts` são implementações pareadas da representação canônica. `contracts/src/RegistroEnergia.sol` é fonte para o hash ABI usado em `registrarLeitura`.
- Firmware: `main.cpp` orquestra ciclo de medição; `identidade.*` e `identidade_tls.*` persistem identidades distintas; `armazenamento_sequencia.*`, `transporte.*` e `protocolo_ativacao.*` preservam os gates de envio e ativação.

## Invariantes entre componentes

- Preserve dois hashes distintos: ESP32/Oracle assinam e verificam SHA-256 de texto canônico com campos separados por newline em `firmware/esp32/src/protocolo.cpp` e `services/oracle/src/canonico.ts`; Oracle calcula `keccak256(abi.encode(...))` separado para `registrarLeitura`. Mantenha ordem dos campos, representação decimal e inclusão de `violacaoDetectada` idênticas entre camadas.
- Identidade do dispositivo usa chaves diferentes: Ed25519 autentica ativação e conteúdo da leitura; certificado cliente ECDSA P-256 autentica TLS. Nunca misture, substitua, imprima, transmita ou regenere private keys.
- `chavePublica == bytes32(0)` no contrato significa dispositivo não provisionado. Provisionamento da public key ocorre uma única vez; reset de desenvolvimento exige contrato novo e limpeza deliberada da NVS/flash da ESP32.
- Identidade da leitura deve coincidir em três locais: URI SAN mTLS (`urn:tcc:dispositivo:<idDispositivo>`), `idDispositivo`/`idMedidor` no JSON e mapeamento do medidor on-chain. Listener de leituras nunca pode cair para TLS unilateral.
- Modos de firmware são gates intencionais: `TESTE_SENSOR` nunca assina ou envia; `SIMULACAO` exercita protocolo completo; `REAL` envia somente após `calibracaoValida` ser verdadeiro. Mantenha valores ADC RAW separados de campos oficiais calibrados de `Medicao`.
- `violacaoDetectada` trava no contrato: após leitura `true`, leitura `false` é inválida. Sequência e timestamp devem aumentar estritamente.

## Configuração local e artefatos gerados

Mantenha credenciais e arquivos locais gerados fora do controle de versão: `.env` do Oracle, diretórios de certificados/chaves, dados de token/CSR, `src/segredos.h`, `src/ca_tls.h` da ESP32 e `.pio/` são ignorados. Use arquivos de exemplo e somente certificados públicos de CA; nunca use `WiFiClientSecure::setInsecure()`.

`packages/abi/RegistroEnergia.json` é gerado e versionado. Atualize-o com comando de geração sempre que ABI pública Solidity mudar; então ajuste chamadas do Oracle, tipos compartilhados e protocolo do firmware somente quando forem afetados.

`packages/types/src/index.ts` modela structs retornadas pelo contrato com `bigint`; não converta valores on-chain a `number`. `packages/config/redes.json` concentra endereços/configuração de rede compartilhada, sem substituir as variáveis locais do Oracle.
