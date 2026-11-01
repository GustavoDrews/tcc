# ADR 0012: Identificadores, interfaces e logs em português

**Status:** Proposto

## Contexto

Até a `v0.27.0`, docs, textos da interface e a maior parte dos comentários já estavam em pt-BR, mas os identificadores, a ABI do contrato, o protocolo ESP32 ↔ Oracle, a API, o banco, as variáveis de ambiente e os logs do firmware e do Oracle estavam em inglês. A regra anterior (`CONTRIBUTING.md`) mandava manter esses nomes em inglês para evitar migração. Decidi inverter: o código inteiro em pt-BR, inclusive as interfaces entre componentes, aceitando uma migração única (contrato novo, firmware regravado, banco recriado).

## Decisão

### Regras

- **Convenção híbrida.** Ficam em inglês só os prefixos técnicos `get`, `set`, `is`, `has`, `use`, `on`, `handle`, `to`, `from`. Verbos e substantivos de domínio vão para pt-BR: `getCarteira`, `setTarifa`, `useSessao`, `onAssociarCliente`, `registrarMedidor`, `pagarCobranca`.
- **Campos booleanos** usam o adjetivo puro (`ativo`, `paga`, `cancelada`, `autorizado`); `is`/`has` ficam para funções e predicados.
- **Identificadores sem acento nem ç** (o Solidity só aceita ASCII; nas outras linguagens, por consistência). Strings, logs e comentários levam acentuação normal.
- **Cada linguagem mantém sua convenção:** camelCase/PascalCase em TS, Solidity e C++; snake_case em Python e SQL; `SCREAMING_SNAKE` em constantes e variáveis de ambiente.
- **Termos que ficam em inglês:** hash, nonce, token, payload, gas, wei, CSR, mTLS, bytes32, timestamp, Oracle, relayer, owner, chain/`chainId` (padrão EVM), e os empréstimos de uso corrente firmware, blockchain, gateway, login/logout, cookie, proxy.
- **Arquivos são traduzidos; pastas, não.** Pastas, pacotes `@tcc/*`, o módulo `tcc_api`, serviços, volumes e redes do Compose e nomes de job do CI ficam como estão.

### Exceções (ficam em inglês)

| Item | Motivo |
|---|---|
| Nomes exigidos por framework ou biblioteca (`useState`, `setup`/`loop`, `setUp`, prefixos `test_`/`testFuzz_`/`invariant_`, `describe`/`it`, `conftest.py`, `upgrade`/`downgrade`, `__tablename__`, viem, `eth_*`, mbedtls, `Preferences`) | A ferramenta exige |
| Arquivos de entrada `main.cpp`, `main.tsx`, `App.tsx`, `main.py`, `index.ts`, `cli.py`, `config.*`, `vite-env.d.ts`, `window.d.ts` | Convenção do Arduino, do Vite e do Python |
| `/healthz`, `/readyz`, `Idempotency-Key`, `X-Request-ID`, `X-CSRF-Token`, `Retry-After`, `User-Agent` (`user_agent`), prefixo `__Host-`, prefixo `VITE_` | Padrões HTTP, Docker e Vite |
| `POSTGRES_*`, `COMPOSE_*`, `HOST_UID`/`HOST_GID` | São da imagem e do Docker |
| Subdomínios públicos (`client.`, `distributor.`, `rpc.`) | DNS fora do repositório |
| Comandos seriais de uma letra (`e:`, `c:`, `o`, `t`, `r`) | Não são palavras |
| Texto gerado por biblioteca (`details[].msg` do Pydantic, mensagens do viem, `fetch failed`) | Não é nosso |
| Props com nome de atributo HTML ou do React (`children`, `className`, `disabled`, `title`, `open`, `required`, `value`, `size`, `align`, `placeholder`), `status` (HTTP e situação da sessão), `data-testid`, `aria-*`, tamanhos `sm`/`md`/`lg` | Seguem a plataforma; quem lê JSX espera esses nomes |
| Campos de estruturas externas: log e receipt do viem (`blockNumber`, `transactionHash`, `logIndex`, `topics`, `data`, `args`, `functionName`, `status: "success" \| "reverted"`), JSON-RPC (`method`, `params`, `result`, `error`, `code`, `message`), EIP-1193 (`request`, `on`, `code` 4001), CoinGecko (`last_updated_at`), partes do `Intl.DateTimeFormat` (`year`, `month`, `day`) | O formato é de fora |
| ADRs 0001–0011, `docs/tcc/arquitetura_foundry.md`, `docs/auditoria_integral_*.md`, logs em `firmware/esp32/calibracao/` | Registro histórico ou evidência; consulte as tabelas abaixo |

### Contrato (`RegistroEnergia`)

O erro `MeterAlreadyRegistered`, que nunca era lançado, foi removido.

| Antes | Depois |
|---|---|
| `EnergyRegistry` | `RegistroEnergia` |
| `onlyOwner`, `onlyOperator`, `onlyOracle`, `whenNotPaused` | `apenasOwner`, `apenasOperador`, `apenasOracle`, `quandoNaoPausado` |

**Funções**

| Antes | Depois | Antes | Depois |
|---|---|---|---|
| `pause` | `pausar` | `unpause` | `retomar` |
| `authorizeOracle` | `autorizarOracle` | `revokeOracle` | `revogarOracle` |
| `authorizeOperator` | `autorizarOperador` | `revokeOperator` | `revogarOperador` |
| `registerMeter` | `registrarMedidor` | `provisionDevice` | `provisionarDispositivo` |
| `activateMeter` | `ativarMedidor` | `deactivateMeter` | `desativarMedidor` |
| `clearTamper` | `regularizarViolacao` | `setDeviceIdentity` | `setIdentidadeDispositivo` |
| `setMeterFirmwareVersion` | `setVersaoFirmware` | `setMeterCustomer` | `setClienteMedidor` |
| `proposeMeterCustomer` | `proporClienteMedidor` | `acceptMeterCustomerChange` | `aceitarTrocaCliente` |
| `applyMeterCustomerChange` | `aplicarTrocaCliente` | `cancelMeterCustomerChange` | `cancelarTrocaCliente` |
| `setTariff` | `setTarifa` | `createBill` | `criarCobranca` |
| `payBill` | `pagarCobranca` | `cancelBill` | `cancelarCobranca` |
| `recordReading` | `registrarLeitura` | `computeDataHash` | `calcularHashDados` |
| `getMeter` | `getMedidor` | `getCustomerChange` | `getTrocaCliente` |
| `getReadingCount` | `getQuantidadeLeituras` | `getReading` | `getLeitura` |
| `getLatestReading` | `getUltimaLeitura` | `getLastSequence` | `getUltimaSequencia` |
| `getBill` | `getCobranca` | `getBillIdsForMeter` | `getIdsCobrancasDoMedidor` |
| `getBillIdsForCustomer` | `getIdsCobrancasDoCliente` | | |

**Constantes e variáveis públicas** (a ordem de declaração não muda: os testes leem slots com `vm.load`)

| Antes | Depois | Antes | Depois |
|---|---|---|---|
| `MAX_FUTURE_TIMESTAMP_SKEW` | `MAX_DESVIO_TIMESTAMP_FUTURO` | `CUSTOMER_CHANGE_NOTICE` | `AVISO_TROCA_CLIENTE` |
| `owner` | `owner` | `paused` | `pausado` |
| `nextMeterId` | `proximoIdMedidor` | `nextBillId` | `proximoIdCobranca` |
| `tariffWeiPerWh` | `tarifaWeiPorWh` | `authorizedOracles` | `oraclesAutorizados` |
| `customerForMeter` | `clienteDoMedidor` | `meterForDeviceId` | `medidorDoDispositivo` |
| `meterForPublicKey` | `medidorDaChavePublica` | `customerSinceReadingIndex` | `indiceLeituraEntradaCliente` |
| `authorizedOperators` | `operadoresAutorizados` | | |

**Structs**

| Antes | Depois |
|---|---|
| `Meter { id, deviceId, deviceIdentity, publicKey, active, registeredAt, firmwareVersion, tamperDetected, lastSequence, lastTimestamp, lastEnergyWh }` | `Medidor { id, idDispositivo, identidadeDispositivo, chavePublica, ativo, registradoEm, versaoFirmware, violacaoDetectada, ultimaSequencia, ultimoTimestamp, ultimaEnergiaWh }` |
| `CustomerChange { customer, proposedAt, effectiveAt }` | `TrocaCliente { cliente, propostaEm, efetivaEm }` |
| `Reading { timestamp, voltageMv, currentMa, activePowerMw, energyWh, powerFactor, sequence, tamperDetected, dataHash }` | `Leitura { timestamp, tensaoMv, correnteMa, potenciaAtivaMw, energiaWh, fatorPotencia, sequencia, violacaoDetectada, hashDados }` |
| `Bill { id, meterId, customer, periodStart, periodEnd, startReadingIndex, endReadingIndex, consumptionWh, tariffWeiPerWh, amountWei, dueDate, paid, createdAt, paidAt, cancelled }` | `Cobranca { id, idMedidor, cliente, inicioPeriodo, fimPeriodo, indiceLeituraInicial, indiceLeituraFinal, consumoWh, tarifaWeiPorWh, valorWei, vencimento, paga, criadaEm, pagaEm, cancelada }` |

Parâmetros seguem os mesmos nomes (`idMedidor`, `idCobranca`, `motivo`, `novoCliente`, `weiPorWh`, `indice`, `operador`, `conta`).

**Eventos**

| Antes | Depois | Antes | Depois |
|---|---|---|---|
| `MeterRegistered` | `MedidorRegistrado` | `MeterActivated` | `MedidorAtivado` |
| `MeterDeactivated` | `MedidorDesativado` | `DeviceIdentityUpdated` | `IdentidadeDispositivoAtualizada` |
| `MeterFirmwareVersionUpdated` | `VersaoFirmwareAtualizada` | `DeviceProvisioned` | `DispositivoProvisionado` |
| `OracleAuthorized` | `OracleAutorizado` | `OracleRevoked` | `OracleRevogado` |
| `OperatorAuthorized` | `OperadorAutorizado` | `OperatorRevoked` | `OperadorRevogado` |
| `ReadingRecorded` | `LeituraRegistrada` | `EnergySummaryRecorded` | `ResumoEnergiaRegistrado` |
| `TamperDetected` | `ViolacaoDetectada` | `TamperCleared` | `ViolacaoRegularizada` |
| `CustomerAssigned` | `ClienteAssociado` | `CustomerChangeProposed` | `TrocaClienteProposta` |
| `CustomerChangeCancelled` | `TrocaClienteCancelada` | `TariffUpdated` | `TarifaAtualizada` |
| `BillCreated` | `CobrancaCriada` | `BillPaid` | `CobrancaPaga` |
| `BillCancelled` | `CobrancaCancelada` | `Paused` / `Unpaused` | `Pausado` / `Retomado` |

Campos de evento: `previousEnergyWh` → `energiaAnteriorWh`, `consumptionWh` → `consumoWh`, `amountWei` → `valorWei`, `paidAt` → `pagaEm`, `reason` → `motivo`, `account` → `conta`, `effectiveAt` → `efetivaEm`.

**Erros**

| Antes | Depois | Antes | Depois |
|---|---|---|---|
| `NotOwner` | `ApenasOwner` | `NotOperator` | `ApenasOperador` |
| `ZeroAddress` | `EnderecoZero` | `ZeroValue` | `ValorZero` |
| `InvalidMeter` | `MedidorInvalido` | `DeviceAlreadyRegistered` | `DispositivoJaRegistrado` |
| `DeviceAlreadyProvisioned` | `DispositivoJaProvisionado` | `PublicKeyAlreadyRegistered` | `ChavePublicaJaRegistrada` |
| `MeterInactive` | `MedidorInativo` | `OracleNotAuthorized` | `OracleNaoAutorizado` |
| `SequenceNotIncreasing` | `SequenciaNaoCrescente` | `TimestampInvalid` | `TimestampInvalido` |
| `PowerFactorInvalid` | `FatorPotenciaInvalido` | `DataHashMismatch` | `HashDadosDivergente` |
| `TamperAlreadyDetected` | `ViolacaoJaDetectada` | `TamperNotDetected` | `ViolacaoNaoDetectada` |
| `EmptyTamperClearReason` | `MotivoRegularizacaoVazio` | `ContractPaused` | `ContratoPausado` |
| `CustomerNotAssigned` | `ClienteNaoAssociado` | `TariffNotSet` | `TarifaNaoDefinida` |
| `InvalidBillPeriod` | `PeriodoCobrancaInvalido` | `EnergyCounterDecreased` | `ContadorEnergiaDiminuiu` |
| `ZeroConsumption` | `ConsumoZero` | `BillAlreadyExists` | `CobrancaJaExiste` |
| `BillNotFound` | `CobrancaInexistente` | `BillAlreadyPaid` | `CobrancaJaPaga` |
| `BillAlreadyCancelled` | `CobrancaJaCancelada` | `EmptyCancelReason` | `MotivoCancelamentoVazio` |
| `NotBillCustomer` | `NaoClienteDaCobranca` | `IncorrectPaymentAmount` | `ValorPagamentoIncorreto` |
| `PaymentTransferFailed` | `TransferenciaPagamentoFalhou` | `ReadingsBeforeCustomerPeriod` | `LeiturasAntesDoCliente` |
| `InvalidDueDate` | `VencimentoInvalido` | `BillAmountOverflow` | `ValorCobrancaExcedido` |
| `NotMeterCustomer` | `NaoClienteDoMedidor` | `CustomerChangeRequiresNotice` | `TrocaClienteExigeAviso` |
| `NoPendingCustomerChange` | `SemTrocaClientePendente` | `CustomerChangeNoticeNotElapsed` | `AvisoTrocaClienteEmCurso` |
| `ProposalChanged` | `PropostaAlterada` | `MeterAlreadyRegistered` | removido |

### Protocolo ESP32 ↔ Oracle

| Antes | Depois |
|---|---|
| `POST /readings`, `POST /device-config` (:3001, mTLS) | `POST /leituras`, `POST /config-dispositivo` |
| `POST /enrollment` (:3002) | `POST /ativacao` |
| Leitura: `meterId, deviceId, sequence, timestamp, voltageMv, currentMa, activePowerMw, energyWh, powerFactor, tamperDetected, signature` | `idMedidor, idDispositivo, sequencia, timestamp, tensaoMv, correnteMa, potenciaAtivaMw, energiaWh, fatorPotencia, violacaoDetectada, assinatura` |
| Resposta: `success, status ("recorded"/"already-recorded"), transactionHash, deviceId, sequence`; erro `{success:false, error}` | `sucesso, estado ("registrada"/"ja-registrada"), hashTransacao, idDispositivo, sequencia`; erro `{sucesso:false, erro}` |
| Ativação: `deviceId, meterId, publicKey, enrollmentToken, proof, tlsCsr`; resposta `provisioned` | `idDispositivo, idMedidor, chavePublica, tokenAtivacao, prova, csrTls`; resposta `provisionado` |
| `/device-config`: `success, meterId, tamperDetected` (+ `runningFirmware*` legados) | `sucesso, idMedidor, violacaoDetectada` (legados removidos) |
| Texto canônico da leitura: `version=1` + `nome=valor` em inglês | `versao=2` + `idMedidor=`, `idDispositivo=`, `sequencia=`, `timestamp=`, `tensaoMv=`, `correnteMa=`, `potenciaAtivaMw=`, `energiaWh=`, `fatorPotencia=`, `violacaoDetectada=` |
| Texto canônico da ativação: `tcc-enrollment-v1`/`v2` + `tlsCsrSha256=` | `tcc-ativacao-v1` + `csrTlsSha256=` (v1/v2 removidas) |
| SAN do certificado: `urn:tcc:device:<id>` | `urn:tcc:dispositivo:<id>` |
| NVS `identity`: `private`, `public`, `provisioned` | `identidade`: `privada`, `publica`, `provisionado` |
| NVS `tlsidentity`: `private`, `certificate` | `identidadetls`: `privada`, `certificado` |
| NVS `energy`: `sequence`, `energyMilliWh`, `lastReportAt`, `tamperPending`, `tamperConfirm` | `energia`: `sequencia`, `energiaMilliWh`, `ultimoEnvioEm`, `violacaoPend`, `violacaoConf` |
| Modos `SENSOR_TEST`, `SIMULATION`, `REAL` | `TESTE_SENSOR`, `SIMULACAO`, `REAL` |
| Tags de log `[ENROLLMENT]`, `[REPORT]`, `[TAMPER]`, `[IDENTITY]` | `[ATIVACAO]`, `[ENVIO]`, `[VIOLACAO]`, `[IDENTIDADE]` |
| Firmware `1.4.0` | `2.0.0` (incompatível com o protocolo antigo) |

### API do portal (`/api/v1`)

| Antes | Depois |
|---|---|
| `/auth/login`, `/auth/logout`, `/auth/me`, `/auth/change-password` | `/autenticacao/entrar`, `/autenticacao/sair`, `/autenticacao/eu`, `/autenticacao/trocar-senha` |
| `/users`, `/users/{user_id}`, `/users/{id}/deactivate`, `/reactivate`, `/reset-password`, `/users/{id}/sessions`, `/sessions/{session_id}` | `/usuarios`, `/usuarios/{id_usuario}`, `/usuarios/{id}/desativar`, `/reativar`, `/redefinir-senha`, `/usuarios/{id}/sessoes`, `/sessoes/{id_sessao}` |
| `/meters`, `/meters/{id}/customer`, `/firmware-version`, `/activate`, `/deactivate`, `/tamper/clear`, `/customer-change`, `/customer-change/apply` | `/medidores`, `/medidores/{id}/cliente`, `/versao-firmware`, `/ativar`, `/desativar`, `/violacao/regularizar`, `/troca-cliente`, `/troca-cliente/aplicar` |
| `/bills`, `/bills/{id}/cancel` | `/cobrancas`, `/cobrancas/{id}/cancelar` |
| `/governance/transactions`, `/operations`, `/wallets`, `/audit-events`, `/chain/status` | `/governanca/transacoes`, `/operacoes`, `/carteiras`, `/eventos-auditoria`, `/blockchain/estado` |
| Query `requestedBy, eventType, actorUserId, beforeId, isActive, includeRevoked, limit, offset, kind, state, role, outcome, since, until, before` | `solicitadoPor, tipoEvento, idUsuarioAtor, antesDoId, ativo, incluirRevogadas, limite, deslocamento, tipo, estado, perfil, resultado, desde, ate, antes` |
| `/healthz` `{status: "ok"}`; `/readyz` `{status, checks: {database, migrations, database_role, rpc, contract, relayer}}` | `{estado: "ok"}`; `{estado: "pronta" \| "indisponivel", verificacoes: {banco, migracoes, papel_banco, rpc, contrato, relayer}}` (valores `ok`, `desatualizada`, `superusuario`, `indisponivel`, `desconhecido`, `invalido`, `nao_configurado`, `e_owner`, `nao_autorizado`) |
| Envelope `{error: {code, message, requestId, details}}` | `{erro: {codigo, mensagem, idRequisicao, detalhes}}` |
| Cookie `__Host-session` / `session` | `__Host-sessao` / `sessao` |
| CLI `bootstrap-admin --username --display-name`, `print-rbac-matrix`, `print-openapi` | `criar-administrador --usuario --nome-exibicao`, `imprimir-matriz-rbac`, `imprimir-openapi` |

**Campos JSON** (snake_case no Python, camelCase na resposta)

| Antes | Depois |
|---|---|
| `username, password, current_password, new_password` | `usuario, senha, senha_atual, nova_senha` |
| `display_name, role, must_change_password, is_active, last_login_at` | `nome_exibicao, perfil, precisa_trocar_senha, ativo, ultimo_login_em` |
| `user, permissions, csrf_token, idle_expires_at, absolute_expires_at, temporary_password` | `usuario, permissoes, token_csrf, expira_inatividade_em, expira_em, senha_provisoria` |
| `created_at, created_by, updated_at, deactivated_at, deactivated_by, confirmed_at` | `criado_em, criado_por, atualizado_em, desativado_em, desativado_por, confirmado_em` |
| `last_seen_at, revoked_at, revoked_reason, revoked` | `ultimo_acesso_em, revogada_em, motivo_revogacao, revogadas` |
| `occurred_at, actor_user_id, event_type, outcome, target_type, target_id, request_id, details` | `ocorrido_em, id_usuario_ator, tipo_evento, resultado, tipo_alvo, id_alvo, id_requisicao, detalhes` |
| `device_id, device_identity, firmware_version, customer, reason` | `id_dispositivo, identidade_dispositivo, versao_firmware, cliente, motivo` |
| `meter_id, start_reading_index, end_reading_index, due_date` | `id_medidor, indice_leitura_inicial, indice_leitura_final, vencimento` |
| `kind, state, requested_by, requested_by_username, params, signer_address, block_number, result, error_code, error_message, tx_hash` | `tipo, estado, solicitado_por, usuario_solicitante, parametros, endereco_assinante, numero_bloco, resultado, codigo_erro, mensagem_erro, hash_transacao` |
| `address, label, authorized, is_relayer, is_owner` | `endereco, rotulo, autorizada/autorizado, is_relayer, is_owner` |
| `chain_id, registry_address, paused, tariff_wei_per_wh, relayer` | `chain_id, endereco_registro, pausado, tarifa_wei_por_wh, relayer` |
| Resultados `meterId, billId, contractError, operationId` | `idMedidor, idCobranca, erroContrato, idOperacao` |

**Perfis e permissões**

| Antes | Depois |
|---|---|
| `admin`, `manager`, `employee` | `administrador`, `gerente`, `funcionario` |
| `users.manage`, `audit.read`, `wallets.manage`, `governance.confirm` | `usuarios.gerenciar`, `auditoria.ler`, `carteiras.gerenciar`, `governanca.confirmar` |
| `meters.register`, `meters.set_active`, `meters.set_firmware_version`, `meters.read` | `medidores.registrar`, `medidores.definir_ativo`, `medidores.definir_versao_firmware`, `medidores.ler` |
| `customer.assign`, `customer.change`, `tamper.clear`, `tariff.set` | `cliente.associar`, `cliente.trocar`, `violacao.regularizar`, `tarifa.definir` |
| `bills.create`, `bills.cancel`, `bills.read`, `reports.read` | `cobrancas.criar`, `cobrancas.cancelar`, `cobrancas.ler`, `relatorios.ler` |
| `operations.read_all`, `operations.read_own` | `operacoes.ler_todas`, `operacoes.ler_proprias` |

**Códigos de erro**

| Antes | Depois | Antes | Depois |
|---|---|---|---|
| `unauthenticated` | `nao_autenticado` | `csrf_invalid` | `csrf_invalido` |
| `password_change_required` | `troca_senha_obrigatoria` | `forbidden` | `proibido` |
| `idempotency_key_required` | `chave_idempotencia_obrigatoria` | `idempotency_conflict` | `conflito_idempotencia` |
| `origin_not_allowed` | `origem_nao_permitida` | `origin_required` | `origem_obrigatoria` |
| `too_many_attempts` | `tentativas_demais` | `invalid_credentials` | `credenciais_invalidas` |
| `invalid_current_password` | `senha_atual_invalida` | `weak_password` | `senha_fraca` |
| `not_found` | `nao_encontrado` | `cannot_modify_self` | `nao_pode_alterar_a_si_mesmo` |
| `last_admin` | `ultimo_administrador` | `username_taken` | `usuario_em_uso` |
| `already_inactive` | `ja_inativo` | `already_active` | `ja_ativo` |
| `chain_unavailable` | `chain_indisponivel` | `owner_is_implicit` | `owner_implicito` |
| `wallet_exists` | `carteira_existente` | `relayer_not_configured` | `relayer_nao_configurado` |
| `relayer_not_authorized` | `relayer_nao_autorizado` | `relayer_without_funds` | `relayer_sem_saldo` |
| `contract_revert` | `contrato_reverteu` | `operation_failed` | `operacao_falhou` |
| `operation_pending` | `operacao_pendente` | `transaction_not_confirmed` | `transacao_nao_confirmada` |
| `transaction_failed` | `transacao_falhou` | `unsupported_transaction` | `transacao_nao_suportada` |
| `not_owner_transaction` | `transacao_nao_e_do_owner` | `bad_request` | `requisicao_invalida` |
| `method_not_allowed` | `metodo_nao_permitido` | `conflict` | `conflito` |
| `payload_too_large` | `payload_grande_demais` | `validation_error` | `erro_validacao` |
| `rate_limited` | `limite_excedido` | `unavailable` | `indisponivel` |
| `http_error` | `erro_http` | `internal_error` | `erro_interno` |
| `network_error` (dApp) | `erro_rede` | | |

### Banco (PostgreSQL)

As colunas seguem os campos JSON acima (`tx_hash` → `hash_transacao`, `chain_epoch` → `epoca_chain`, `raw_transaction` → `transacao_assinada`, `password_hash` → `hash_senha`, `password_changed_at` → `senha_alterada_em`, `token_hash` → `hash_token`, `idempotency_key` → `chave_idempotencia`, `request_hash` → `hash_pedido`, `bucket` → `chave`, `hit_at` → `ocorrida_em`). Constraints, índices e gatilhos seguem a convenção de nomes já usada (`pk_`, `uq_`, `fk_`, `ck_`, `ix_`) com os nomes novos. A migração inicial é refeita (`0001_esquema_inicial.py`, revisão `ptbr0001`): um banco criado na `v0.27.0` não é migrado; ele é recriado.

| Antes | Depois |
|---|---|
| Tabelas `users`, `sessions`, `wallets`, `chain_operations`, `audit_events`, `rate_limit_hits` | `usuarios`, `sessoes`, `carteiras`, `operacoes_chain`, `eventos_auditoria`, `tentativas_limitadas` |
| Tipos `user_role`, `operation_kind`, `operation_state`, `audit_outcome` | `perfil_usuario`, `tipo_operacao`, `estado_operacao`, `resultado_auditoria` |
| Papel `tcc_migrator` (o `tcc_app` e o banco `tcc_api` ficam) | `tcc_migrador` |
| Estados `pending, submitted, confirmed, failed, unknown` | `pendente, enviada, confirmada, falhou, desconhecida` |
| Resultados `success, denied, failure` | `sucesso, negado, falha` |
| Tipos de operação (`register_meter`, `set_tariff`…) | snake_case da função do contrato (`registrar_medidor`, `set_cliente_medidor`, `propor_cliente_medidor`, `aplicar_troca_cliente`, `cancelar_troca_cliente`, `ativar_medidor`, `desativar_medidor`, `set_versao_firmware`, `regularizar_violacao`, `criar_cobranca`, `cancelar_cobranca`, `set_tarifa`, `autorizar_operador`, `revogar_operador`) |
| Erros de operação `simulation_reverted, reverted, insufficient_funds, nonce_conflict, rpc_rejected, chain_reset, abandoned, dropped` | `simulacao_reverteu, reverteu, saldo_insuficiente, conflito_nonce, rpc_recusou, chain_reiniciada, abandonada, descartada` |
| Motivos de revogação `logout, role_changed, deactivated, password_reset, revoked_by_admin, password_changed` | `logout, perfil_alterado, desativado, senha_redefinida, revogada_pelo_administrador, senha_alterada` |
| Eventos `auth.login.success/failure/blocked`, `auth.logout`, `auth.password.changed/change_failed`, `authz.denied` | `autenticacao.login.sucesso/falha/bloqueado`, `autenticacao.logout`, `autenticacao.senha.alterada/falha_troca`, `autorizacao.negada` |
| Eventos `bootstrap.admin_created`, `governance.confirmed`, `operation.submitted/confirmed/failed/unknown`, `session.revoked`, `wallet.registered` | `inicializacao.administrador_criado`, `governanca.confirmada`, `operacao.enviada/confirmada/falhou/desconhecida`, `sessao.revogada`, `carteira.registrada` |
| Eventos `user.created/updated/role_changed/deactivated/reactivated/password_reset/sessions_revoked` | `usuario.criado/atualizado/perfil_alterado/desativado/reativado/senha_redefinida/sessoes_revogadas` |
| Alvos `user, session, wallet, operation` | `usuario, sessao, carteira, operacao` |
| Baldes do limite de tentativas `login-pair:`, `login-ip:`, `password-user:` | `login-par:`, `login-ip:`, `senha-usuario:` |

### Variáveis de ambiente

| Antes | Depois |
|---|---|
| `ENERGY_REGISTRY_ADDRESS`, `RELAYER_ADDRESS`, `ORACLE_PRIVATE_KEY` | `ENDERECO_REGISTRO_ENERGIA`, `ENDERECO_RELAYER`, `ORACLE_CHAVE_PRIVADA` |
| `ANVIL_MNEMONIC`, `CLOUDFLARE_TUNNEL_TOKEN`, `PUBLIC_DOMAIN`, `PUBLISH_HOST`, `BROWSER_RPC_URL` | `ANVIL_MNEMONICO`, `CLOUDFLARE_TOKEN_TUNEL`, `DOMINIO_PUBLICO`, `HOST_PUBLICACAO`, `URL_RPC_NAVEGADOR` |
| `FOUNDRY_VERSION`, `FOUNDRY_IMAGE`, `CADDY_VERSION`, `CLOUDFLARED_VERSION` | `VERSAO_FOUNDRY`, `IMAGEM_FOUNDRY`, `VERSAO_CADDY`, `VERSAO_CLOUDFLARED` |
| `ORACLE_RPC_URL`, `ORACLE_PORT`, `ORACLE_ENROLLMENT_PORT`, `ORACLE_BIND_HOST` | `ORACLE_URL_RPC`, `ORACLE_PORTA`, `ORACLE_PORTA_ATIVACAO`, `ORACLE_HOST_ESCUTA` |
| `TLS_CERT_PATH`, `TLS_KEY_PATH`, `TLS_CLIENT_CA_PATH` | `TLS_CAMINHO_CERT`, `TLS_CAMINHO_CHAVE`, `TLS_CAMINHO_CA_CLIENTE` |
| `ORACLE_ENROLLMENT_CSR_DIR`, `ORACLE_ENROLLMENT_TOKEN_PATH`, `ORACLE_ENROLLMENT_TOKEN_TTL_SECONDS` | `ORACLE_DIR_CSR_ATIVACAO`, `ORACLE_CAMINHO_TOKENS_ATIVACAO`, `ORACLE_VALIDADE_TOKEN_ATIVACAO_SEGUNDOS` |
| `ORACLE_TRANSACTION_TIMEOUT_MS`, `ORACLE_INTEGRATION` | `ORACLE_PRAZO_TRANSACAO_MS`, `ORACLE_INTEGRACAO` |
| Gateway `UPSTREAM_RPC_URL`, `ALLOWED_ORIGINS`, `PORT`, `RATE_LIMIT_PER_MINUTE`, `TRUST_PROXY` | `URL_RPC_DESTINO`, `ORIGENS_PERMITIDAS`, `PORTA`, `LIMITE_POR_MINUTO`, `CONFIAR_PROXY` |
| API (`API_` + campo de `Settings`): `ENVIRONMENT`, `DATABASE_URL`, `RPC_URL`, `CHAIN_ID`, `ENERGY_REGISTRY_ADDRESS`, `ABI_PATH` | `API_AMBIENTE`, `API_URL_BANCO`, `API_URL_RPC`, `API_CHAIN_ID`, `API_ENDERECO_REGISTRO_ENERGIA`, `API_CAMINHO_ABI` |
| `RELAYER_PRIVATE_KEY(_FILE)`, `ALLOWED_ORIGINS`, `TRUSTED_PROXY_HOPS`, `COOKIE_SECURE`, `DOCS_ENABLED`, `LOG_LEVEL` | `API_CHAVE_PRIVADA_RELAYER(_ARQUIVO)`, `API_ORIGENS_PERMITIDAS`, `API_SALTOS_PROXY_CONFIAVEIS`, `API_COOKIE_SEGURO`, `API_DOCS_HABILITADA`, `API_NIVEL_LOG` |
| `SESSION_IDLE_MINUTES`, `SESSION_ABSOLUTE_HOURS`, `LOGIN_PAIR_MAX_FAILURES`, `LOGIN_IP_MAX_FAILURES`, `LOGIN_WINDOW_MINUTES` | `API_SESSAO_INATIVIDADE_MINUTOS`, `API_SESSAO_MAXIMA_HORAS`, `API_LOGIN_MAX_FALHAS_PAR`, `API_LOGIN_MAX_FALHAS_IP`, `API_LOGIN_JANELA_MINUTOS` |
| `RECEIPT_TIMEOUT_SECONDS`, `RECEIPT_POLL_SECONDS`, `REBROADCAST_AFTER_SECONDS`, `OPERATION_DROP_AFTER_SECONDS` | `API_RECIBO_PRAZO_SEGUNDOS`, `API_RECIBO_INTERVALO_SEGUNDOS`, `API_REENVIAR_APOS_SEGUNDOS`, `API_DESCARTAR_OPERACAO_APOS_SEGUNDOS` |
| `ARGON2_TIME_COST`, `ARGON2_MEMORY_KIB`, `ARGON2_PARALLELISM` | `API_ARGON2_CUSTO_TEMPO`, `API_ARGON2_MEMORIA_KIB`, `API_ARGON2_PARALELISMO` |
| `API_MIGRATOR_DATABASE_URL`, `API_APP_ROLE`, `API_MIGRATOR_PASSWORD`, `API_APP_PASSWORD` | `API_URL_BANCO_MIGRADOR`, `API_PAPEL_APP`, `API_SENHA_MIGRADOR`, `API_SENHA_APP` |
| `TEST_DATABASE_URL`, `TEST_ANVIL_RPC_URL` | `TESTE_URL_BANCO`, `TESTE_URL_RPC_ANVIL` |
| `VITE_ANVIL_RPC_URL`, `VITE_ENERGY_REGISTRY_ADDRESS`, `VITE_API_BASE_URL`, `API_PROXY_TARGET` | `VITE_URL_RPC_ANVIL`, `VITE_ENDERECO_REGISTRO_ENERGIA`, `VITE_URL_BASE_API`, `API_DESTINO_PROXY` |
| `VITE_CLIENT_INTEGRATION`, `VITE_DISTRIBUTOR_INTEGRATION` | `VITE_INTEGRACAO_CLIENTE`, `VITE_INTEGRACAO_DISTRIBUIDORA` |
| Firmware `FIRMWARE_VERSION`, `METER_ID`, `WIFI_PASSWORD`, `ORACLE_PORT`, `ORACLE_ENROLLMENT_PORT`, `ORACLE_TLS_SERVER_NAME` | `VERSAO_FIRMWARE`, `ID_MEDIDOR`, `WIFI_SENHA`, `ORACLE_PORTA`, `ORACLE_PORTA_ATIVACAO`, `ORACLE_NOME_SERVIDOR_TLS` (`WIFI_SSID` e `ORACLE_HOST` ficam) |
| Firmware `REPORT_INTERVAL_MS`, `ENERGY_CHECKPOINT_INTERVAL_MS` | `INTERVALO_ENVIO_MS`, `INTERVALO_GRAVACAO_ENERGIA_MS` |
| Scripts `RPC_URL`, `OUTPUT_FILE`, `RELAYER_KEY_FILE`, `TCC_PROJECT_DIR`, `DEMO_CLIENT_{A,B,C}_ADDRESS` | `URL_RPC`, `ARQUIVO_SAIDA`, `ARQUIVO_CHAVE_RELAYER`, `TCC_DIR_PROJETO`, `ENDERECO_CLIENTE_DEMO_{A,B,C}` |
| Scripts `CERT_COMMON_NAME`, `CERT_OUTPUT_DIR`, `CLIENT_CA_*` (`CERT_SAN`, `CERT_SAN_ORACLE` ficam) | `CERT_NOME_COMUM`, `CERT_DIR_SAIDA`, `CA_CLIENTE_*` |

### Arquivos

| Componente | Antes → depois |
|---|---|
| Contrato | `EnergyRegistry.sol` → `RegistroEnergia.sol`; `EnergyRegistry.t.sol` → `RegistroEnergia.t.sol`; `OperatorRole.t.sol` → `PapelOperador.t.sol`; `DemoScenario.t.sol` → `CenarioDemonstracao.t.sol`; `Deploy.s.sol` → `Implantacao.s.sol`; `Seed.s.sol` → `DadosIniciais.s.sol`; `packages/abi/EnergyRegistry.json` → `RegistroEnergia.json` |
| Oracle | `server` → `servidor`; `validation` → `validacao`; `authentication` → `autenticacao`; `canonical` → `canonico`; `enrollment{,-cli,-csr,-tokens}` → `ativacao{,-cli,-csr,-tokens}`; `types` → `tipos`; testes `error-response` → `resposta-erro`, `integration` → `integracao`, `no-device-json` → `sem-json-dispositivo`, `reconciliation` → `reconciliacao`; scripts `generate-client-ca.sh` → `gerar-ca-cliente.sh`, `generate-dev-certs.sh` → `gerar-certs-dev.sh`, `sign-client-csr.sh` → `assinar-csr-cliente.sh` (`blockchain.ts` fica) |
| Firmware | `calibration.h` → `calibracao.h`; `crypto` → `cripto`; `enrollment_protocol` → `protocolo_ativacao`; `identity` → `identidade`; `measurement` → `medicao`; `native_main` → `main_nativo`; `protocol` → `protocolo`; `provisioning_state` → `estado_provisionamento`; `report_scheduler` → `agendador_envio`; `sensor_math` → `calculo_sensores`; `sensors` → `sensores`; `sequence_store` → `armazenamento_sequencia`; `tamper.h` → `violacao.h`; `tamper_simulator` → `simulador_violacao`; `tls_identity` → `identidade_tls`; `transport` → `transporte`; `secrets.h` → `segredos.h`; `tls_ca.h` → `ca_tls.h`; testes `test_enrollment` → `test_ativacao`, `test_scheduler` → `test_agendador`, `test_sensor_math` → `test_calculo_sensores`, `test_tamper` → `test_violacao`; `scripts/calibrate.py` → `scripts/calibrar.py` |
| Gateway e scripts | `server.js` → `servidor.js`; `anvil-entrypoint.sh` → `anvil-entrada.sh`; `deploy-seed.sh` → `implantar-contrato.sh`; `deploy-vps.sh` → `implantar-vps.sh`; `gen-certs.sh` → `gerar-certificados.sh`; `up.sh` → `subir.sh`; `vps-up.sh` → `vps-subir.sh`; `vps-decide.sh` → `vps-decidir.sh`; `test-vps-decide.sh` → `testar-vps-decidir.sh` |
| API | `audit` → `auditoria`; `db` → `banco`; `deps` → `dependencias`; `errors` → `erros`; `logging_config` → `config_log`; `models` → `modelos`; `schema` → `versao_esquema`; `schemas` → `esquemas`; `chain/{client,encoding,evidence,keys}` → `chain/{cliente,codificacao,evidencia,chaves}`; `routers/{audit,auth,bills,chain,governance,health,meters,operations,users,wallets}` → `{auditoria,autenticacao,cobrancas,blockchain,governanca,saude,medidores,operacoes,usuarios,carteiras}`; `security/{passwords,request,sessions,throttle}` → `{senhas,requisicao,sessoes,limite_tentativas}`; `services/{auth,governance,operations,users,wallets}` → `{autenticacao,governanca,operacoes,usuarios,carteiras}`; `tests/support.py` → `suporte.py`, `helpers.py` → `auxiliares.py`, `chain_env.py` → `ambiente_chain.py`, `test_*.py` com o assunto traduzido (`cli.py`, `config.py`, `evm.py`, `main.py`, `chain/abi.py`, `chain/relayer.py`, `security/rbac.py` ficam) |
| `packages/config`, `packages/types` | `networks.json` → `redes.json` (`rpcUrl` → `urlRpc`); tipos `EnergyReading`, `Meter`, `CustomerChange`, `Bill` → `Leitura`, `Medidor`, `TrocaCliente`, `Cobranca` |
| `packages/ui` | `billing` → `cobranca`; `charts/charts.tsx` → `charts/graficos.tsx`; `components/{Button,CopyButton,DataTable,Dialog,ExportButton,InfoTip,Skeleton,ThemeToggle,TxStatus,primitives}` → `{Botao,BotaoCopiar,TabelaDados,Dialogo,BotaoExportar,Dica,Esqueleto,AlternarTema,EstadoTransacao,primitivos}`; `format` → `formato`; `month` → `mes`; `route` → `rota`; `theme` → `tema`; `styles.css` → `estilos.css`; `quote/{BrlEquivalent,QuoteProvider}` → `quote/{EquivalenteBrl,ProvedorCotacao}` (`csv.ts`, `firmware.ts`, `ethBrl.ts`, `Logo.tsx` ficam) |
| `apps/client` | `pages/{Bills,Consumption,Home,MyMeters,Records}` → `{Cobrancas,Consumo,Inicio,MeusMedidores,Registros}`; `components/BillStatement` → `ExtratoCobranca`; `bills/statement` → `extrato`; `consumption/monthly` → `mensal`; `records/records` → `registros`; `transfer/transfer` → `transferencia`; `blockchain/{clients,customer,errors,registry,wallet}` → `{conexoes,cliente,erros,registro,carteira}`; `test/quoteServer` → `servidorCotacao` |
| `apps/distributor` | `pages/{Audit,Bills,ChangePassword,Consumption,Dashboard,Devices,Meters,Operations,Users,Wallets}` → `{Auditoria,Cobrancas,TrocarSenha,Consumo,Painel,Dispositivos,Medidores,Operacoes,Usuarios,Carteiras}` (`Login` fica); `components/{BatchBilling,MeterWizard,ReadingRangeSelector}` → `{CobrancaEmLote,AssistenteMedidor,SeletorIntervaloLeituras}`; `auth/{SessionGate,format,permissions,session,useApiData}` → `{GuardaSessao,formato,permissoes,sessao,useDadosApi}`; `billing/batch` → `lote`; `meters/{filters,meterStatus,registration}` → `{filtros,estadoMedidor,cadastro}`; `operations/governance` → `governanca`; `test/{fakeApi,fixtures,renderAs,rolePermissions.json}` → `{apiFalsa,dadosTeste,renderizarComo,permissoesPerfis.json}` (`relay.ts`, `api.ts`, `firmware.ts` ficam) |

### Frontend (`apps/*`, `packages/ui`)

| Antes | Depois |
|---|---|
| Rotas chamadas pelo Distributor (`/v1/users`, `/v1/meters/{id}/tamper/clear`…) | As da API acima (`/v1/usuarios`, `/v1/medidores/{id}/violacao/regularizar`…) |
| Tons `neutral`, `brand`, `success`, `warning`, `danger`, `info` | `neutro`, `marca`, `sucesso`, `alerta`, `perigo`, `info` |
| Botão `primary`, `secondary`, `ghost`, `danger` | `primario`, `secundario`, `fantasma`, `perigo` |
| Fases de transação `idle`, `preparing`, `awaiting-wallet`, `submitted`, `confirming`, `confirmed`, `reverted`, `error` | `ocioso`, `preparando`, `aguardando-carteira`, `enviada`, `confirmando`, `confirmada`, `recusada`, `erro` |
| Cobrança `pending`, `overdue`, `paid`, `cancelled` | `pendente`, `vencida`, `paga`, `cancelada` |
| Inelegibilidade `no-customer`, `no-tariff`, `insufficient-readings`, `no-reading-in-month`, `zero-consumption`, `counter-decreased` | `sem-cliente`, `sem-tarifa`, `leituras-insuficientes`, `sem-leitura-no-mes`, `consumo-zero`, `contador-diminuiu` |
| Tema `light`/`dark`, chave `lumen-theme`, atributo `data-theme` | `claro`/`escuro`, `lumen-tema`, `data-tema` |
| Atributos `data-side`, `data-variant`, `data-label`, `data-instant`, `data-phase`, `data-state`; `data-app="client"` | `data-lado`, `data-variante`, `data-rotulo`, `data-instantaneo`, `data-fase`, `data-estado`; `data-app="cliente"` |
| Classes e custom properties (`ui-tone-warning`, `ui-button-primary`, `--bg`, `--ease-out`) | Prefixo `ui-` fica, o resto é traduzido palavra a palavra (`ui-tom-alerta`, `ui-botao-primario`, `--fundo`, `--suave-sai`) |
| Script `test:integration` (`--mode integration`) | `test:integracao` (`--mode integracao`) |
| URI de pagamento EIP-681 `…/payBill?uint256=` | `…/pagarCobranca?uint256=` |

## Consequências

- A ABI muda por inteiro: Oracle, API, dApps e o protocolo do firmware mudam no mesmo PR. Na VPS, o contrato novo é implantado na mesma chain; o antigo continua lá, legível com a ABI da `v0.27.0` (`git show v0.27.0:packages/abi/EnergyRegistry.json`).
- O firmware `1.4.0` deixa de funcionar com o Oracle; o ESP32 é regravado com a `2.0.0`, com a flash apagada e uma ativação nova.
- O banco é recriado: usuários, sessões, operações e a auditoria da `v0.27.0` não são migrados.
- Os docs antigos (ADRs 0001–0011, auditoria, proposta original) e os logs de calibração continuam com os nomes antigos; estas tabelas servem de correspondência.
- O `scripts/calibrar.py` aceita os rótulos antigos e os novos, para que os logs históricos de calibração continuem reproduzíveis.
- A chave do tema no `localStorage` muda (`lumen-tema`): quem tinha escolhido o tema escuro volta ao claro uma vez.
