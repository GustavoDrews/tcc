// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.13;

/// @title EnergyRegistry
/// @notice Registra leituras auditáveis de medidores, cobranças dos clientes e estado de acesso.
/// @dev A assinatura do dispositivo e a confiança na medição física são verificadas fora do contrato, pelo Oracle.
///      O contrato é a autoridade final sobre o estado: sequence/timestamp monotônicos, latch de tamper, contador
///      de energia que nunca diminui e aviso público antes de trocar o cliente de um medidor. A versão de firmware
///      do medidor é só informativa (preenchida no cadastro): o contrato não a usa para aceitar ou recusar leituras.
///      Papéis: o owner (imutável) governa; operadores autorizados pelo owner executam o dia a dia da distribuidora
///      (cadastro, cliente, cobrança e correções); Oracles gravam leituras. Pausa, Oracles, tarifa, identidade lógica
///      e a lista de operadores ficam só com o owner. O pagamento das cobranças sempre vai ao owner.
///      Os nomes públicos (funções, eventos, erros, structs) ficam em inglês porque compõem a ABI consumida pelo
///      Oracle, pelos dApps e por `packages/abi`.
contract EnergyRegistry {
    /// @notice Tolerância máxima de um timestamp de leitura no futuro em relação ao bloco (relógio do dispositivo).
    uint256 public constant MAX_FUTURE_TIMESTAMP_SKEW = 5 minutes;
    /// @notice Aviso público antes que a troca do cliente de um medidor valha sem a anuência do cliente atual.
    uint256 public constant CUSTOMER_CHANGE_NOTICE = 7 days;

    /// @notice Chamador não é o owner (distribuidora).
    error NotOwner();
    /// @notice Chamador não é o owner nem um operador autorizado.
    error NotOperator();
    /// @notice Endereço zero recebido onde um endereço válido é obrigatório.
    error ZeroAddress();
    /// @notice Valor zero recebido onde um valor não nulo é obrigatório.
    error ZeroValue();
    /// @notice Medidor inexistente (também usado por `getLatestReading` quando o medidor não tem leituras).
    error InvalidMeter();
    /// @notice Não é lançado pela versão atual do contrato.
    /// @dev Mantido para não alterar a ABI publicada em `packages/abi`; o duplicado é detectado por
    ///      `DeviceAlreadyRegistered`.
    error MeterAlreadyRegistered();
    /// @notice O `deviceId` já está vinculado a outro medidor.
    error DeviceAlreadyRegistered();
    /// @notice O medidor já tem chave pública Ed25519; o provisionamento é único.
    error DeviceAlreadyProvisioned();
    /// @notice A chave pública já pertence a outro medidor.
    error PublicKeyAlreadyRegistered();
    /// @notice O medidor está desativado.
    error MeterInactive();
    /// @notice Chamador não é um Oracle autorizado.
    error OracleNotAuthorized();
    /// @notice A `sequence` da leitura não é estritamente maior que a última aceita (anti-replay).
    error SequenceNotIncreasing();
    /// @notice Timestamp zero, muito no futuro ou não estritamente maior que o último aceito.
    error TimestampInvalid();
    /// @notice `powerFactor` acima de 1000 (o fator de potência é armazenado × 1000).
    error PowerFactorInvalid();
    /// @notice O `dataHash` enviado não corresponde ao hash recalculado dos campos.
    error DataHashMismatch();
    /// @notice Tentativa de enviar `tamperDetected = false` depois que o latch de tamper foi acionado.
    error TamperAlreadyDetected();
    /// @notice O medidor não tem violação registrada para regularizar.
    error TamperNotDetected();
    /// @notice O motivo da regularização (ordem de serviço, laudo da vistoria) está vazio.
    error EmptyTamperClearReason();
    /// @notice O contrato está pausado.
    error ContractPaused();
    /// @notice O medidor não tem cliente associado.
    error CustomerNotAssigned();
    /// @notice A tarifa ainda não foi definida.
    error TariffNotSet();
    /// @notice Índices de leitura inválidos para a cobrança (início ≥ fim ou fim fora do histórico).
    error InvalidBillPeriod();
    /// @notice O contador cumulativo de energia diminuiu.
    error EnergyCounterDecreased();
    /// @notice O intervalo de cobrança não tem consumo.
    error ZeroConsumption();
    /// @notice Já existe cobrança para exatamente esse par de índices de leitura.
    error BillAlreadyExists();
    /// @notice Cobrança inexistente.
    error BillNotFound();
    /// @notice A cobrança já foi paga (não pode ser paga de novo nem cancelada).
    error BillAlreadyPaid();
    /// @notice A cobrança foi cancelada (não pode ser paga nem cancelada de novo).
    error BillAlreadyCancelled();
    /// @notice O motivo do cancelamento está vazio.
    error EmptyCancelReason();
    /// @notice Chamador não é o cliente da cobrança.
    error NotBillCustomer();
    /// @notice O valor enviado difere do valor da cobrança.
    error IncorrectPaymentAmount();
    /// @notice A transferência do pagamento ao owner falhou.
    error PaymentTransferFailed();
    /// @notice A cobrança começa antes da leitura de entrada do cliente atual (consumo de outro titular).
    error ReadingsBeforeCustomerPeriod();
    /// @notice O vencimento não está no futuro.
    error InvalidDueDate();
    /// @notice `consumo × tarifa` excederia `uint256`.
    error BillAmountOverflow();
    /// @notice Chamador não é o cliente do medidor.
    error NotMeterCustomer();
    /// @notice O medidor já tem cliente: a troca exige `proposeMeterCustomer` e aviso (ou anuência do cliente atual).
    error CustomerChangeRequiresNotice();
    /// @notice Não há troca de cliente pendente para o medidor.
    error NoPendingCustomerChange();
    /// @notice O aviso da troca de cliente ainda não terminou.
    error CustomerChangeNoticeNotElapsed();
    /// @notice A proposta pendente não é a que o cliente decidiu (foi substituída depois que ele a viu).
    error ProposalChanged();

    /// @notice Estado de um medidor e de sua identidade de dispositivo.
    /// @dev `lastSequence`, `lastTimestamp` e `lastEnergyWh` guardam a última leitura aceita e sustentam as
    ///      regras de monotonicidade de `recordReading`.
    struct Meter {
        uint256 id;
        bytes32 deviceId;
        bytes32 deviceIdentity;
        bytes32 publicKey; // Zero até o Oracle provisionar a chave pública Ed25519 do dispositivo.
        bool active;
        uint256 registeredAt;
        uint256 firmwareVersion; // Informativa (major * 10000 + minor * 100 + patch); não condiciona leituras.
        bool tamperDetected;
        uint256 lastSequence;
        uint256 lastTimestamp;
        uint256 lastEnergyWh;
    }

    /// @notice Troca de cliente proposta pela distribuidora, pública durante `CUSTOMER_CHANGE_NOTICE`.
    /// @dev `customer == address(0)` significa que não há troca pendente.
    struct CustomerChange {
        address customer;
        uint256 proposedAt;
        uint256 effectiveAt;
    }

    /// @notice Leitura consolidada aceita. Unidades inteiras: mV, mA, mW, Wh; `powerFactor` × 1000.
    struct Reading {
        uint256 timestamp;
        uint256 voltageMv;
        uint256 currentMa;
        uint256 activePowerMw;
        uint256 energyWh;
        uint16 powerFactor;
        uint256 sequence;
        bool tamperDetected;
        bytes32 dataHash;
    }

    /// @notice Cobrança entre duas leituras do mesmo medidor, com tarifa congelada no momento da criação.
    struct Bill {
        uint256 id;
        uint256 meterId;
        address customer;
        uint256 periodStart;
        uint256 periodEnd;
        uint256 startReadingIndex;
        uint256 endReadingIndex;
        uint256 consumptionWh;
        uint256 tariffWeiPerWh;
        uint256 amountWei;
        uint256 dueDate;
        bool paid;
        uint256 createdAt;
        uint256 paidAt;
        bool cancelled;
    }

    /// @notice Conta da distribuidora: administra o contrato e recebe os pagamentos.
    address public immutable owner;
    /// @notice Quando verdadeiro, bloqueia provisionamento e leituras.
    bool public paused;
    /// @notice Próximo identificador de medidor (começa em 1; 0 significa "inexistente").
    uint256 public nextMeterId = 1;
    /// @notice Próximo identificador de cobrança (começa em 1; 0 significa "inexistente").
    uint256 public nextBillId = 1;
    /// @notice Tarifa vigente em wei por Wh, copiada para cada cobrança no momento da criação.
    uint256 public tariffWeiPerWh;

    /// @notice Contas autorizadas a provisionar dispositivos e publicar leituras.
    mapping(address => bool) public authorizedOracles;
    /// @notice Cliente (carteira) associado a cada medidor; zero enquanto não houver cliente.
    mapping(uint256 => address) public customerForMeter;
    mapping(uint256 => Meter) private meters;
    /// @notice Medidor vinculado a cada `deviceId` (0 se não registrado).
    mapping(bytes32 => uint256) public meterForDeviceId;
    /// @notice Medidor vinculado a cada chave pública Ed25519 (0 se não provisionada).
    mapping(bytes32 => uint256) public meterForPublicKey;
    mapping(uint256 => Reading[]) private readings;
    mapping(uint256 => Bill) private bills;
    mapping(uint256 => uint256[]) private billIdsForMeter;
    mapping(address => uint256[]) private billIdsForCustomer;
    mapping(bytes32 => bool) private billedReadingPeriods;
    mapping(uint256 => CustomerChange) private customerChanges;
    // Maior endReadingIndex entre as cobranças ativas (não canceladas) do medidor (0 sem nenhuma). Uma cobrança que
    // começa nesse índice ou depois dele não pode se sobrepor a nenhuma outra, o que dispensa a varredura no
    // faturamento normal. `cancelBill` o recalcula.
    mapping(uint256 => uint256) private billedUntilReadingIndex;
    /// @notice Índice da leitura de entrada do cliente atual: a última leitura aceita antes de ele substituir o
    ///         cliente anterior (0 para o primeiro cliente). Cobranças do cliente atual só começam nesse índice ou depois.
    mapping(uint256 => uint256) public customerSinceReadingIndex;

    // Declarado por último de propósito: os slots das variáveis anteriores não mudam (testes leem slots privados).
    /// @notice Contas autorizadas pelo owner a executar as operações do dia a dia da distribuidora. O owner é operador
    ///         implícito e não precisa constar aqui.
    mapping(address => bool) public authorizedOperators;

    /// @notice Medidor registrado pelo owner ou por um operador.
    event MeterRegistered(
        uint256 indexed meterId, bytes32 indexed deviceId, bytes32 deviceIdentity, uint256 firmwareVersion
    );
    /// @notice Medidor (re)ativado.
    event MeterActivated(uint256 indexed meterId);
    /// @notice Medidor desativado; novas leituras e provisionamento são rejeitados.
    event MeterDeactivated(uint256 indexed meterId);
    /// @notice Identidade lógica do dispositivo alterada.
    event DeviceIdentityUpdated(uint256 indexed meterId, bytes32 deviceIdentity);
    /// @notice Versão de firmware informada para o medidor corrigida pelo owner ou por um operador.
    event MeterFirmwareVersionUpdated(uint256 indexed meterId, uint256 firmwareVersion);
    /// @notice Chave pública Ed25519 do dispositivo registrada pelo Oracle no enrollment.
    event DeviceProvisioned(uint256 indexed meterId, bytes32 indexed deviceId, bytes32 publicKey);
    /// @notice Oracle autorizado.
    event OracleAuthorized(address indexed oracle);
    /// @notice Oracle revogado (emitido mesmo se o endereço não estava autorizado).
    event OracleRevoked(address indexed oracle);
    /// @notice Operador autorizado.
    event OperatorAuthorized(address indexed operator);
    /// @notice Operador revogado (emitido mesmo se o endereço não estava autorizado).
    event OperatorRevoked(address indexed operator);
    /// @notice Leitura aceita e armazenada.
    event ReadingRecorded(
        uint256 indexed meterId, uint256 indexed sequence, uint256 timestamp, bytes32 dataHash, bool tamperDetected
    );
    /// @notice Emitido em toda leitura aceita, com o delta do contador cumulativo desde a leitura aceita anterior.
    /// @dev Vale para leituras periódicas e para as disparadas por tamper; na primeira leitura do medidor,
    ///      previousEnergyWh = 0.
    event EnergySummaryRecorded(
        uint256 indexed meterId,
        uint256 indexed sequence,
        uint256 previousEnergyWh,
        uint256 energyWh,
        uint256 consumptionWh,
        bool tamperDetected
    );
    /// @notice Latch de tamper acionado para o medidor (na primeira vez ou de novo depois de uma regularização).
    event TamperDetected(uint256 indexed meterId, uint256 timestamp);
    /// @notice Latch de tamper liberado pelo owner ou por um operador após vistoria em campo.
    /// @dev O motivo fica só no evento (trilha de auditoria); as leituras antigas mantêm `tamperDetected = true`.
    event TamperCleared(uint256 indexed meterId, uint256 timestamp, string reason);
    /// @notice Cliente associado (ou substituído) no medidor.
    event CustomerAssigned(uint256 indexed meterId, address indexed customer);
    /// @notice Troca de cliente proposta; vale em `effectiveAt` ou antes, se o cliente atual aceitar.
    event CustomerChangeProposed(uint256 indexed meterId, address indexed customer, uint256 effectiveAt);
    /// @notice Owner ou operador retirou a troca de cliente pendente.
    event CustomerChangeCancelled(uint256 indexed meterId);
    /// @notice Tarifa alterada; cobranças já criadas mantêm a tarifa anterior.
    event TariffUpdated(uint256 weiPerWh);
    /// @notice Cobrança criada.
    event BillCreated(
        uint256 indexed billId,
        uint256 indexed meterId,
        address indexed customer,
        uint256 periodStart,
        uint256 periodEnd,
        uint256 consumptionWh,
        uint256 tariffWeiPerWh,
        uint256 amountWei,
        uint256 dueDate
    );
    /// @notice Cobrança paga em ETH e repassada ao owner.
    event BillPaid(
        uint256 indexed billId, uint256 indexed meterId, address indexed customer, uint256 amountWei, uint256 paidAt
    );
    /// @notice Cobrança não paga cancelada pelo owner ou por um operador; o intervalo de leituras volta a poder ser cobrado.
    /// @dev O motivo fica só no evento (trilha de auditoria); não há estorno, a cobrança nunca foi paga.
    event BillCancelled(
        uint256 indexed billId,
        uint256 indexed meterId,
        address indexed customer,
        uint256 amountWei,
        uint256 startReadingIndex,
        uint256 endReadingIndex,
        string reason
    );
    /// @notice Contrato pausado.
    event Paused(address indexed account);
    /// @notice Contrato despausado.
    event Unpaused(address indexed account);

    /// @dev Restringe ao owner (distribuidora).
    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    /// @dev Restringe ao owner ou a um operador autorizado. O owner é comparado primeiro (valor imutável, sem leitura
    ///      de armazenamento); só quem não é o owner paga a leitura de `authorizedOperators`.
    modifier onlyOperator() {
        if (msg.sender != owner && !authorizedOperators[msg.sender]) revert NotOperator();
        _;
    }

    /// @dev Restringe a Oracles autorizados.
    modifier onlyOracle() {
        if (!authorizedOracles[msg.sender]) revert OracleNotAuthorized();
        _;
    }

    /// @dev Bloqueia a operação enquanto o contrato estiver pausado.
    modifier whenNotPaused() {
        if (paused) revert ContractPaused();
        _;
    }

    /// @notice Define o implantador como owner imutável.
    constructor() {
        owner = msg.sender;
    }

    /// @notice Pausa o contrato. Idempotente: não emite evento se já estiver pausado.
    function pause() external onlyOwner {
        if (!paused) {
            paused = true;
            emit Paused(msg.sender);
        }
    }

    /// @notice Despausa o contrato. Idempotente: não emite evento se já estiver ativo.
    function unpause() external onlyOwner {
        if (paused) {
            paused = false;
            emit Unpaused(msg.sender);
        }
    }

    /// @notice Autoriza uma conta a atuar como Oracle.
    /// @param oracle Conta do Oracle; não pode ser zero.
    function authorizeOracle(address oracle) external onlyOwner {
        if (oracle == address(0)) revert ZeroAddress();
        authorizedOracles[oracle] = true;
        emit OracleAuthorized(oracle);
    }

    /// @notice Revoga a autorização de um Oracle.
    /// @param oracle Conta do Oracle; não pode ser zero.
    function revokeOracle(address oracle) external onlyOwner {
        if (oracle == address(0)) revert ZeroAddress();
        authorizedOracles[oracle] = false;
        emit OracleRevoked(oracle);
    }

    /// @notice Autoriza uma conta a executar as operações do dia a dia da distribuidora.
    /// @dev Só o owner autoriza: um operador não cria outros operadores. O operador não alcança pausa, Oracles, tarifa
    ///      nem identidade lógica, e o pagamento das cobranças continua indo ao owner.
    /// @param operator Conta operacional (por exemplo, a do relayer da API); não pode ser zero.
    function authorizeOperator(address operator) external onlyOwner {
        if (operator == address(0)) revert ZeroAddress();
        authorizedOperators[operator] = true;
        emit OperatorAuthorized(operator);
    }

    /// @notice Revoga um operador. A partir da chamada seguinte ele deixa de poder operar; o que já foi feito fica.
    /// @param operator Conta do operador; não pode ser zero.
    function revokeOperator(address operator) external onlyOwner {
        if (operator == address(0)) revert ZeroAddress();
        authorizedOperators[operator] = false;
        emit OperatorRevoked(operator);
    }

    /// @notice Registra um medidor ativo, ainda sem chave pública nem cliente.
    /// @param deviceId Identificador do dispositivo (o mesmo do SAN `urn:tcc:device:<deviceId>` do certificado mTLS).
    /// @param deviceIdentity Identidade lógica do dispositivo.
    /// @param firmwareVersion Versão do firmware gravado no dispositivo, só informativa (major * 10000 + minor * 100 +
    ///        patch); não pode ser zero.
    /// @return meterId Identificador atribuído ao medidor.
    function registerMeter(bytes32 deviceId, bytes32 deviceIdentity, uint256 firmwareVersion)
        external
        onlyOperator
        returns (uint256 meterId)
    {
        if (deviceId == bytes32(0) || deviceIdentity == bytes32(0) || firmwareVersion == 0) {
            revert ZeroValue();
        }
        if (meterForDeviceId[deviceId] != 0) revert DeviceAlreadyRegistered();

        meterId = nextMeterId++;
        meterForDeviceId[deviceId] = meterId;
        meters[meterId] = Meter({
            id: meterId,
            deviceId: deviceId,
            deviceIdentity: deviceIdentity,
            publicKey: bytes32(0),
            active: true,
            registeredAt: block.timestamp,
            firmwareVersion: firmwareVersion,
            tamperDetected: false,
            lastSequence: 0,
            lastTimestamp: 0,
            lastEnergyWh: 0
        });

        emit MeterRegistered(meterId, deviceId, deviceIdentity, firmwareVersion);
    }

    /// @notice Registra a chave pública Ed25519 do dispositivo, uma única vez por medidor.
    /// @dev Chamado pelo Oracle depois de validar token de enrollment, prova de posse e CSR. Não há função para
    ///      trocar a chave: reset exige contrato novo (ver README do contrato).
    /// @param meterId Medidor ativo e ainda não provisionado.
    /// @param publicKey Chave pública Ed25519 (32 bytes), única entre medidores.
    function provisionDevice(uint256 meterId, bytes32 publicKey) external onlyOracle whenNotPaused {
        Meter storage meter = _meterOrRevert(meterId);
        if (!meter.active) revert MeterInactive();
        if (publicKey == bytes32(0)) revert ZeroValue();
        if (meter.publicKey != bytes32(0)) revert DeviceAlreadyProvisioned();
        if (meterForPublicKey[publicKey] != 0) {
            revert PublicKeyAlreadyRegistered();
        }

        meter.publicKey = publicKey;
        meterForPublicKey[publicKey] = meterId;
        emit DeviceProvisioned(meterId, meter.deviceId, publicKey);
    }

    /// @notice Ativa um medidor.
    /// @param meterId Medidor existente.
    function activateMeter(uint256 meterId) external onlyOperator {
        Meter storage meter = _meterOrRevert(meterId);
        meter.active = true;
        emit MeterActivated(meterId);
    }

    /// @notice Desativa um medidor: leituras e provisionamento passam a ser rejeitados.
    /// @param meterId Medidor existente.
    function deactivateMeter(uint256 meterId) external onlyOperator {
        Meter storage meter = _meterOrRevert(meterId);
        meter.active = false;
        emit MeterDeactivated(meterId);
    }

    /// @notice Regulariza um medidor com violação registrada, depois que a equipe de manutenção vistoriou o local.
    /// @dev Libera o latch para que leituras com `tamperDetected = false` voltem a ser aceitas. Não apaga histórico:
    ///      as leituras já gravadas mantêm a marcação e `TamperDetected`/`TamperCleared` formam a trilha de auditoria.
    ///      É um ato de confiança no owner: nada on-chain prova que a vistoria aconteceu. Se o dispositivo voltar a
    ///      enviar `tamperDetected = true`, o latch é acionado de novo.
    /// @param meterId Medidor existente com violação registrada.
    /// @param reason Motivo (não vazio), como nº da ordem de serviço ou resultado da vistoria; registrado só no evento.
    function clearTamper(uint256 meterId, string calldata reason) external onlyOperator {
        Meter storage meter = _meterOrRevert(meterId);
        if (!meter.tamperDetected) revert TamperNotDetected();
        if (bytes(reason).length == 0) revert EmptyTamperClearReason();
        meter.tamperDetected = false;
        emit TamperCleared(meterId, block.timestamp, reason);
    }

    /// @notice Altera a identidade lógica do dispositivo (não altera `deviceId` nem a chave pública).
    /// @param meterId Medidor existente.
    /// @param deviceIdentity Nova identidade; não pode ser zero.
    function setDeviceIdentity(uint256 meterId, bytes32 deviceIdentity) external onlyOwner {
        if (deviceIdentity == bytes32(0)) revert ZeroValue();
        Meter storage meter = _meterOrRevert(meterId);
        meter.deviceIdentity = deviceIdentity;
        emit DeviceIdentityUpdated(meterId, deviceIdentity);
    }

    /// @notice Corrige a versão de firmware informada no cadastro do medidor.
    /// @dev Só informativa: não há catálogo, hash nem consentimento do cliente, e a versão não condiciona leituras.
    ///      A mudança fica registrada no evento `MeterFirmwareVersionUpdated`.
    /// @param meterId Medidor existente.
    /// @param firmwareVersion Nova versão (major * 10000 + minor * 100 + patch); não pode ser zero.
    function setMeterFirmwareVersion(uint256 meterId, uint256 firmwareVersion) external onlyOperator {
        if (firmwareVersion == 0) revert ZeroValue();
        _meterOrRevert(meterId).firmwareVersion = firmwareVersion;
        emit MeterFirmwareVersionUpdated(meterId, firmwareVersion);
    }

    /// @notice Associa o primeiro cliente do medidor (ou reafirma o atual, sem efeito).
    /// @dev A partir daqui, trocar o cliente passa por `proposeMeterCustomer` e aviso público: sem isso, a
    ///      distribuidora poderia redirecionar as cobranças do medidor para outra carteira sem que o cliente soubesse.
    /// @param meterId Medidor existente.
    /// @param customer Carteira do cliente; não pode ser zero.
    function setMeterCustomer(uint256 meterId, address customer) external onlyOperator {
        _meterOrRevert(meterId);
        if (customer == address(0)) revert ZeroAddress();
        address current = customerForMeter[meterId];
        if (current != address(0) && current != customer) revert CustomerChangeRequiresNotice();
        _assignCustomer(meterId, customer);
    }

    /// @notice Propõe trocar o cliente do medidor; substitui qualquer troca pendente.
    /// @dev A troca vale após `CUSTOMER_CHANGE_NOTICE` (`applyMeterCustomerChange`, qualquer conta) ou antes, se o
    ///      cliente atual aceitar (`acceptMeterCustomerChange`, ex.: mudança de titularidade combinada). O aviso torna
    ///      pública, com antecedência, qualquer troca que o cliente atual não aceitou.
    /// @param meterId Medidor com cliente associado.
    /// @param customer Nova carteira; não pode ser zero nem o cliente atual.
    function proposeMeterCustomer(uint256 meterId, address customer) external onlyOperator {
        _meterOrRevert(meterId);
        if (customer == address(0)) revert ZeroAddress();
        address current = customerForMeter[meterId];
        if (current == address(0)) revert CustomerNotAssigned();
        if (customer == current) revert CustomerChangeRequiresNotice();
        uint256 effectiveAt = block.timestamp + CUSTOMER_CHANGE_NOTICE;
        customerChanges[meterId] =
            CustomerChange({customer: customer, proposedAt: block.timestamp, effectiveAt: effectiveAt});
        emit CustomerChangeProposed(meterId, customer, effectiveAt);
    }

    /// @notice O cliente atual aceita a troca pendente, que passa a valer imediatamente.
    /// @param newCustomer Carteira que o cliente viu e aceita; reverte com `ProposalChanged` se a troca foi substituída.
    function acceptMeterCustomerChange(uint256 meterId, address newCustomer) external {
        _onlyMeterCustomer(meterId);
        if (_pendingCustomerChange(meterId).customer != newCustomer) revert ProposalChanged();
        _applyPendingCustomerChange(meterId);
    }

    /// @notice Aplica a troca pendente depois do aviso. Qualquer conta pode chamar.
    function applyMeterCustomerChange(uint256 meterId) external {
        _meterOrRevert(meterId);
        if (block.timestamp < _pendingCustomerChange(meterId).effectiveAt) revert CustomerChangeNoticeNotElapsed();
        _applyPendingCustomerChange(meterId);
    }

    /// @notice Retira a troca de cliente pendente.
    function cancelMeterCustomerChange(uint256 meterId) external onlyOperator {
        _meterOrRevert(meterId);
        _pendingCustomerChange(meterId);
        delete customerChanges[meterId];
        emit CustomerChangeCancelled(meterId);
    }

    /// @notice Define a tarifa usada nas próximas cobranças.
    /// @param weiPerWh Tarifa em wei por Wh; não pode ser zero.
    function setTariff(uint256 weiPerWh) external onlyOwner {
        if (weiPerWh == 0) revert ZeroValue();
        tariffWeiPerWh = weiPerWh;
        emit TariffUpdated(weiPerWh);
    }

    /// @notice Cria uma cobrança pelo consumo entre duas leituras do medidor.
    /// @dev Consumo = `energyWh(fim) − energyWh(início)`. O intervalo [início, fim) não pode se sobrepor a nenhuma
    ///      cobrança anterior do mesmo medidor (`BillAlreadyExists`); intervalos adjacentes e fora de ordem são
    ///      aceitos.
    /// @param meterId Medidor com cliente associado.
    /// @param startReadingIndex Índice da leitura inicial.
    /// @param endReadingIndex Índice da leitura final (maior que o inicial e existente).
    /// @param dueDate Vencimento (timestamp futuro).
    /// @return billId Identificador da cobrança criada.
    function createBill(uint256 meterId, uint256 startReadingIndex, uint256 endReadingIndex, uint256 dueDate)
        external
        onlyOperator
        returns (uint256 billId)
    {
        // A cobrança congela a tarifa e o intervalo de leituras atuais; mudanças de tarifa posteriores não a recalculam.
        return _createBill(meterId, startReadingIndex, endReadingIndex, dueDate);
    }

    /// @dev Valida, calcula o valor e persiste a cobrança, indexando-a por medidor e por cliente.
    function _createBill(uint256 meterId, uint256 startReadingIndex, uint256 endReadingIndex, uint256 dueDate)
        private
        returns (uint256 billId)
    {
        Bill memory bill = _buildBill(meterId, startReadingIndex, endReadingIndex, dueDate);
        bytes32 periodKey = keccak256(abi.encode(meterId, startReadingIndex, endReadingIndex));
        if (billedReadingPeriods[periodKey]) revert BillAlreadyExists();
        _revertIfPeriodOverlaps(meterId, startReadingIndex, endReadingIndex);
        if (bill.consumptionWh > type(uint256).max / bill.tariffWeiPerWh) {
            revert BillAmountOverflow();
        }
        bill.id = nextBillId++;
        bill.amountWei = bill.consumptionWh * bill.tariffWeiPerWh;
        bill.createdAt = block.timestamp;
        billId = bill.id;
        bills[billId] = bill;
        billedReadingPeriods[periodKey] = true;
        billIdsForMeter[meterId].push(billId);
        billIdsForCustomer[bill.customer].push(billId);
        if (endReadingIndex > billedUntilReadingIndex[meterId]) billedUntilReadingIndex[meterId] = endReadingIndex;

        emit BillCreated(
            billId,
            meterId,
            bill.customer,
            bill.periodStart,
            bill.periodEnd,
            bill.consumptionWh,
            bill.tariffWeiPerWh,
            bill.amountWei,
            dueDate
        );
    }

    /// @dev Reverte com `BillAlreadyExists` se [startReadingIndex, endReadingIndex) se sobrepõe a qualquer cobrança
    ///      já criada para o medidor. Uma cobrança cobra os segmentos de consumo entre as leituras de início e fim,
    ///      então dois intervalos semiabertos [s, e) se sobrepõem quando start < e && s < end; intervalos
    ///      adjacentes (o fim de um é o início do outro) compartilham só a leitura de fronteira e são aceitos.
    ///      Caminho comum (cobrança depois de tudo o que já foi cobrado): custo constante, sem varredura. Só o
    ///      preenchimento de uma lacuna anterior percorre as cobranças do medidor. Pagas ou não, todas as ativas contam:
    ///      o que importa é o consumo já cobrado. Cobranças canceladas são ignoradas (o intervalo foi liberado).
    function _revertIfPeriodOverlaps(uint256 meterId, uint256 startReadingIndex, uint256 endReadingIndex) private view {
        // Toda cobrança ativa termina em billedUntilReadingIndex ou antes; começar ali é sempre adjacente ou posterior.
        if (startReadingIndex >= billedUntilReadingIndex[meterId]) return;
        uint256[] storage meterBillIds = billIdsForMeter[meterId];
        // Comprimento lido uma vez: evita um SLOAD por iteração (~100 de gás por cobrança, medido).
        uint256 billCount = meterBillIds.length;
        for (uint256 i = 0; i < billCount; i++) {
            Bill storage existing = bills[meterBillIds[i]];
            if (existing.cancelled) continue;
            if (startReadingIndex < existing.endReadingIndex && existing.startReadingIndex < endReadingIndex) {
                revert BillAlreadyExists();
            }
        }
    }

    /// @dev Monta a cobrança a partir das leituras e do estado atual, sem gravar nada.
    function _buildBill(uint256 meterId, uint256 startReadingIndex, uint256 endReadingIndex, uint256 dueDate)
        private
        view
        returns (Bill memory bill)
    {
        _meterOrRevert(meterId);
        bill.customer = customerForMeter[meterId];
        if (bill.customer == address(0)) revert CustomerNotAssigned();
        bill.tariffWeiPerWh = tariffWeiPerWh;
        if (bill.tariffWeiPerWh == 0) revert TariffNotSet();

        Reading[] storage meterReadings = readings[meterId];
        if (startReadingIndex >= endReadingIndex || endReadingIndex >= meterReadings.length) {
            revert InvalidBillPeriod();
        }
        // A cobrança vai para o cliente atual: não pode incluir consumo de antes da associação dele.
        if (startReadingIndex < customerSinceReadingIndex[meterId]) revert ReadingsBeforeCustomerPeriod();
        if (dueDate <= block.timestamp) revert InvalidDueDate();

        uint256 startEnergyWh = meterReadings[startReadingIndex].energyWh;
        uint256 endEnergyWh = meterReadings[endReadingIndex].energyWh;
        if (endEnergyWh < startEnergyWh) revert EnergyCounterDecreased();
        bill.consumptionWh = endEnergyWh - startEnergyWh;
        if (bill.consumptionWh == 0) revert ZeroConsumption();

        bill.meterId = meterId;
        bill.periodStart = meterReadings[startReadingIndex].timestamp;
        bill.periodEnd = meterReadings[endReadingIndex].timestamp;
        bill.startReadingIndex = startReadingIndex;
        bill.endReadingIndex = endReadingIndex;
        bill.dueDate = dueDate;
    }

    /// @notice Paga uma cobrança em ETH; o valor é repassado imediatamente ao owner.
    /// @dev O estado é marcado como pago antes da chamada externa (checks-effects-interactions).
    /// @param billId Cobrança pendente do chamador; `msg.value` deve ser exatamente `amountWei`.
    function payBill(uint256 billId) external payable {
        Bill storage bill = _billOrRevert(billId);
        if (bill.cancelled) revert BillAlreadyCancelled();
        if (bill.paid) revert BillAlreadyPaid();
        if (msg.sender != bill.customer) revert NotBillCustomer();
        if (msg.value != bill.amountWei) revert IncorrectPaymentAmount();

        bill.paid = true;
        bill.paidAt = block.timestamp;

        // Se a transferência falhar, o revert desfaz o estado "pago" junto com o pagamento.
        (bool transferred,) = payable(owner).call{value: msg.value}("");
        if (!transferred) revert PaymentTransferFailed();

        emit BillPaid(billId, bill.meterId, bill.customer, msg.value, bill.paidAt);
    }

    /// @notice Cancela uma cobrança ainda não paga e libera seu intervalo de leituras para uma nova cobrança.
    /// @dev Administrativo e sem estorno: cobrança paga reverte (o ETH já foi repassado ao owner). O registro da
    ///      cobrança é mantido, marcado como cancelado. Libera a chave exata do período e recalcula a marca d'água
    ///      `billedUntilReadingIndex` só com as cobranças ativas, para que o faturamento normal continue sem varredura.
    ///      A varredura aqui custa uma leitura por cobrança do medidor, num caminho administrativo raro.
    /// @param billId Cobrança existente, não paga e não cancelada.
    /// @param reason Motivo (não vazio); registrado apenas no evento `BillCancelled`.
    function cancelBill(uint256 billId, string calldata reason) external onlyOperator {
        Bill storage bill = _billOrRevert(billId);
        if (bill.paid) revert BillAlreadyPaid();
        if (bill.cancelled) revert BillAlreadyCancelled();
        if (bytes(reason).length == 0) revert EmptyCancelReason();

        bill.cancelled = true;
        billedReadingPeriods[keccak256(abi.encode(bill.meterId, bill.startReadingIndex, bill.endReadingIndex))] = false;

        // Recalcula o maior índice final entre as cobranças que continuam ativas.
        uint256[] storage meterBillIds = billIdsForMeter[bill.meterId];
        uint256 billCount = meterBillIds.length;
        uint256 activeUntil = 0;
        for (uint256 i = 0; i < billCount; i++) {
            Bill storage other = bills[meterBillIds[i]];
            if (!other.cancelled && other.endReadingIndex > activeUntil) activeUntil = other.endReadingIndex;
        }
        billedUntilReadingIndex[bill.meterId] = activeUntil;

        emit BillCancelled(
            billId, bill.meterId, bill.customer, bill.amountWei, bill.startReadingIndex, bill.endReadingIndex, reason
        );
    }

    /// @notice Registra uma leitura consolidada validada pelo Oracle.
    /// @dev O Oracle verifica mTLS e a assinatura Ed25519; aqui são impostas as regras de estado: medidor ativo,
    ///      `sequence` e `timestamp` estritamente crescentes, `powerFactor` ≤ 1000, latch
    ///      de tamper, contador de energia não decrescente e `dataHash` igual a `computeDataHash` dos campos.
    /// @param meterId Medidor de origem.
    /// @param timestamp Instante da leitura (segundos Unix), até MAX_FUTURE_TIMESTAMP_SKEW à frente do bloco.
    /// @param voltageMv Tensão RMS em mV.
    /// @param currentMa Corrente RMS em mA.
    /// @param activePowerMw Potência ativa em mW.
    /// @param energyWh Contador cumulativo de energia em Wh.
    /// @param powerFactor Fator de potência × 1000 (0 a 1000).
    /// @param sequence Número de sequência persistido no dispositivo.
    /// @param tamperDetected Indicador de violação; depois de `true`, não pode voltar a `false`.
    /// @param dataHash `keccak256(abi.encode(...))` dos campos acima, na ordem de `computeDataHash`.
    function recordReading(
        uint256 meterId,
        uint256 timestamp,
        uint256 voltageMv,
        uint256 currentMa,
        uint256 activePowerMw,
        uint256 energyWh,
        uint16 powerFactor,
        uint256 sequence,
        bool tamperDetected,
        bytes32 dataHash
    ) external onlyOracle whenNotPaused {
        Meter storage meter = _meterOrRevert(meterId);
        if (!meter.active) revert MeterInactive();
        if (sequence <= meter.lastSequence) revert SequenceNotIncreasing();
        if (
            timestamp == 0 || timestamp > block.timestamp + MAX_FUTURE_TIMESTAMP_SKEW
                || timestamp <= meter.lastTimestamp
        ) {
            revert TimestampInvalid();
        }
        if (powerFactor > 1000) revert PowerFactorInvalid();
        if (meter.tamperDetected && !tamperDetected) {
            revert TamperAlreadyDetected();
        }
        // energyWh é um contador cumulativo: pode se manter igual (sem consumo), mas nunca diminuir.
        if (energyWh < meter.lastEnergyWh) revert EnergyCounterDecreased();

        // O Oracle verifica a autenticação do dispositivo; o contrato impõe, de forma independente, a consistência
        // de estado e de hash.
        bytes32 expectedHash = keccak256(
            abi.encode(
                meterId, timestamp, voltageMv, currentMa, activePowerMw, energyWh, powerFactor, sequence, tamperDetected
            )
        );
        if (dataHash != expectedHash) revert DataHashMismatch();

        uint256 previousEnergyWh = meter.lastEnergyWh;
        meter.lastSequence = sequence;
        meter.lastTimestamp = timestamp;
        meter.lastEnergyWh = energyWh;
        if (tamperDetected && !meter.tamperDetected) {
            meter.tamperDetected = true;
            emit TamperDetected(meterId, timestamp);
        }

        readings[meterId].push(
            Reading({
                timestamp: timestamp,
                voltageMv: voltageMv,
                currentMa: currentMa,
                activePowerMw: activePowerMw,
                energyWh: energyWh,
                powerFactor: powerFactor,
                sequence: sequence,
                tamperDetected: tamperDetected,
                dataHash: dataHash
            })
        );

        emit ReadingRecorded(meterId, sequence, timestamp, dataHash, tamperDetected);
        emit EnergySummaryRecorded(
            meterId, sequence, previousEnergyWh, energyWh, energyWh - previousEnergyWh, tamperDetected
        );
    }

    /// @notice Retorna o estado completo de um medidor existente.
    function getMeter(uint256 meterId) external view returns (Meter memory) {
        return _meterOrRevert(meterId);
    }

    /// @notice Retorna a troca de cliente pendente (`customer == address(0)` se não houver).
    function getCustomerChange(uint256 meterId) external view returns (CustomerChange memory) {
        _meterOrRevert(meterId);
        return customerChanges[meterId];
    }

    /// @notice Quantidade de leituras armazenadas para o medidor.
    function getReadingCount(uint256 meterId) external view returns (uint256) {
        _meterOrRevert(meterId);
        return readings[meterId].length;
    }

    /// @notice Retorna a leitura de índice `index` (0 = primeira).
    /// @dev Índice fora do intervalo reverte com panic 0x32 (sem erro customizado).
    function getReading(uint256 meterId, uint256 index) external view returns (Reading memory) {
        _meterOrRevert(meterId);
        return readings[meterId][index];
    }

    /// @notice Retorna a leitura mais recente do medidor.
    /// @dev Reverte com `InvalidMeter` também quando o medidor existe mas ainda não tem leituras.
    function getLatestReading(uint256 meterId) external view returns (Reading memory) {
        _meterOrRevert(meterId);
        uint256 count = readings[meterId].length;
        if (count == 0) revert InvalidMeter();
        return readings[meterId][count - 1];
    }

    /// @notice Última `sequence` aceita para o medidor (0 antes da primeira leitura).
    function getLastSequence(uint256 meterId) external view returns (uint256) {
        return _meterOrRevert(meterId).lastSequence;
    }

    /// @notice Retorna uma cobrança existente.
    function getBill(uint256 billId) external view returns (Bill memory) {
        return _billOrRevert(billId);
    }

    /// @notice Identificadores das cobranças de um medidor, na ordem de criação.
    function getBillIdsForMeter(uint256 meterId) external view returns (uint256[] memory) {
        _meterOrRevert(meterId);
        return billIdsForMeter[meterId];
    }

    /// @notice Identificadores das cobranças de um cliente, na ordem de criação.
    function getBillIdsForCustomer(address customer) external view returns (uint256[] memory) {
        return billIdsForCustomer[customer];
    }

    /// @notice Calcula o `dataHash` esperado por `recordReading`.
    /// @dev Não confundir com o SHA-256 do texto canônico assinado pelo dispositivo (`docs/protocol/esp32-oracle.md`).
    /// @return `keccak256(abi.encode(meterId, timestamp, voltageMv, currentMa, activePowerMw, energyWh, powerFactor,
    ///         sequence, tamperDetected))`.
    function computeDataHash(
        uint256 meterId,
        uint256 timestamp,
        uint256 voltageMv,
        uint256 currentMa,
        uint256 activePowerMw,
        uint256 energyWh,
        uint16 powerFactor,
        uint256 sequence,
        bool tamperDetected
    ) public pure returns (bytes32) {
        // Mantenha esta ordem de codificação ABI alinhada com a transação recordReading do Oracle.
        return keccak256(
            abi.encode(
                meterId, timestamp, voltageMv, currentMa, activePowerMw, energyWh, powerFactor, sequence, tamperDetected
            )
        );
    }

    /// @dev Retorna o medidor ou reverte com `InvalidMeter` (id 0 = inexistente).
    function _meterOrRevert(uint256 meterId) internal view returns (Meter storage meter) {
        meter = meters[meterId];
        if (meter.id == 0) revert InvalidMeter();
    }

    /// @dev Retorna a cobrança ou reverte com `BillNotFound`.
    function _billOrRevert(uint256 billId) internal view returns (Bill storage bill) {
        bill = bills[billId];
        if (bill.id == 0) revert BillNotFound();
    }

    /// @dev Reverte se o chamador não for o cliente atual do medidor.
    function _onlyMeterCustomer(uint256 meterId) internal view {
        _meterOrRevert(meterId);
        if (msg.sender != customerForMeter[meterId] || msg.sender == address(0)) revert NotMeterCustomer();
    }

    /// @dev Retorna a troca de cliente pendente ou reverte com `NoPendingCustomerChange`.
    function _pendingCustomerChange(uint256 meterId) internal view returns (CustomerChange storage change) {
        change = customerChanges[meterId];
        if (change.customer == address(0)) revert NoPendingCustomerChange();
    }

    /// @dev Consome a troca pendente e associa o novo cliente.
    function _applyPendingCustomerChange(uint256 meterId) internal {
        address customer = _pendingCustomerChange(meterId).customer;
        delete customerChanges[meterId];
        _assignCustomer(meterId, customer);
    }

    /// @dev Associa o cliente. Substituir um cliente por outro fixa `customerSinceReadingIndex` na última leitura
    ///      aceita (a "leitura de entrada"): o consumo anterior pertence ao titular anterior e não pode ser cobrado
    ///      do novo. O primeiro cliente assume as leituras de instalação (índice 0).
    function _assignCustomer(uint256 meterId, address customer) internal {
        address previous = customerForMeter[meterId];
        if (customer != previous) {
            if (previous != address(0)) {
                uint256 readingCount = readings[meterId].length;
                customerSinceReadingIndex[meterId] = readingCount == 0 ? 0 : readingCount - 1;
            }
        }
        customerForMeter[meterId] = customer;
        emit CustomerAssigned(meterId, customer);
    }
}
