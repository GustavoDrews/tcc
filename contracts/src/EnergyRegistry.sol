// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.13;

/// @title EnergyRegistry
/// @notice Registra leituras auditáveis de medidores, metadados de firmware, cobranças dos clientes e estado de acesso.
/// @dev A assinatura do dispositivo e a confiança na medição física são verificadas fora do contrato, pelo Oracle.
///      O contrato é a autoridade final sobre o estado: sequence/timestamp monotônicos, latch de tamper, contador
///      de energia que nunca diminui, firmware autorizado e consentimento do cliente para mudanças no medidor.
///      Os nomes públicos (funções, eventos, erros, structs) ficam em inglês porque compõem a ABI consumida pelo
///      Oracle, pelos dApps e por `packages/abi`.
contract EnergyRegistry {
    /// @notice Tolerância máxima de um timestamp de leitura no futuro em relação ao bloco (relógio do dispositivo).
    uint256 public constant MAX_FUTURE_TIMESTAMP_SKEW = 5 minutes;
    /// @notice Menor período de envio que o owner pode configurar; limita a taxa de transações de um medidor.
    uint256 public constant MIN_REPORT_INTERVAL = 60 seconds;
    /// @notice Maior período de envio que o owner pode configurar.
    uint256 public constant MAX_REPORT_INTERVAL = 7 days;
    /// @notice Aviso público antes que uma atualização de segurança possa ser aplicada sem aprovação do cliente.
    uint256 public constant SECURITY_UPDATE_NOTICE = 7 days;
    /// @notice Aviso público antes que a troca do cliente de um medidor valha sem a anuência do cliente atual.
    uint256 public constant CUSTOMER_CHANGE_NOTICE = 7 days;
    /// @notice Tamanho máximo, em bytes, da descrição de uma versão de firmware.
    uint256 public constant MAX_DESCRIPTION_LENGTH = 160;

    /// @notice Chamador não é o owner (distribuidora).
    error NotOwner();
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
    /// @notice Já existe firmware registrado com essa versão.
    error FirmwareAlreadyRegistered();
    /// @notice Versão de firmware não registrada.
    error FirmwareNotFound();
    /// @notice Firmware não autorizado (ou medidor sem firmware atribuído).
    error FirmwareNotAuthorized();
    /// @notice O firmware já está autorizado.
    error FirmwareAlreadyAuthorized();
    /// @notice O firmware já está revogado.
    error FirmwareAlreadyRevoked();
    /// @notice A versão proposta tem `securityVersion` menor que a ativa (anti-rollback on-chain).
    error SecurityVersionRegression();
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
    /// @notice O último relato do dispositivo traz um código de firmware diferente do registrado para a versão.
    error RunningFirmwareMismatch();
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
    /// @notice A cobrança foi cancelada pelo owner (não pode ser paga nem cancelada de novo).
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
    /// @notice Período de envio fora de [`MIN_REPORT_INTERVAL`, `MAX_REPORT_INTERVAL`] (e diferente de 0).
    error ReportIntervalInvalid();
    /// @notice Descrição de firmware vazia ou maior que `MAX_DESCRIPTION_LENGTH` bytes.
    error DescriptionInvalid();
    /// @notice O medidor tem cliente: a mudança exige proposta e aprovação do cliente.
    error CustomerConsentRequired();
    /// @notice Chamador não é o cliente do medidor.
    error NotMeterCustomer();
    /// @notice Não há proposta pendente para o medidor.
    error NoPendingProposal();
    /// @notice Atualização obrigatória (de segurança ou que substitui versão revogada) não pode ser recusada pelo cliente.
    error SecurityUpdateMandatory();
    /// @notice A proposta não é obrigatória ou o período de aviso ainda não terminou.
    error NoticePeriodNotElapsed();
    /// @notice A versão proposta já é a ativa no medidor.
    error FirmwareAlreadyActive();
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
        uint256 firmwareVersion;
        bool tamperDetected;
        uint256 lastSequence;
        uint256 lastTimestamp;
        uint256 lastEnergyWh;
    }

    /// @notice Versão de firmware registrada. O binário fica fora da cadeia; só o SHA-256 é armazenado.
    struct Firmware {
        uint256 version;
        bytes32 firmwareHash;
        uint256 securityVersion;
        uint256 registeredAt;
        bool authorized;
        string description; // Notas da versão exibidas ao cliente antes de aprovar uma atualização.
    }

    /// @notice Mudança de firmware proposta pela distribuidora, aguardando a decisão do cliente.
    /// @dev `enforceableAt` é 0 numa atualização comum (exige aprovação do cliente); numa atualização obrigatória
    ///      (`securityVersion` maior, ou substituição da versão ativa revogada) é o instante a partir do qual
    ///      qualquer conta pode aplicá-la.
    struct FirmwareProposal {
        uint256 version;
        uint256 proposedAt;
        uint256 enforceableAt;
    }

    /// @notice Troca de cliente proposta pela distribuidora, pública durante `CUSTOMER_CHANGE_NOTICE`.
    /// @dev `customer == address(0)` significa que não há troca pendente.
    struct CustomerChange {
        address customer;
        uint256 proposedAt;
        uint256 effectiveAt;
    }

    /// @notice Mudança de período de envio proposta pela distribuidora, aguardando a decisão do cliente.
    /// @dev `exists` distingue uma proposta de valor 0 (voltar ao padrão do firmware) de nenhuma proposta.
    struct IntervalProposal {
        uint256 intervalSeconds;
        uint256 proposedAt;
        bool exists;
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
    /// @notice Quando verdadeiro, bloqueia provisionamento, leituras e relato de firmware em execução.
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
    mapping(uint256 => Firmware) private firmwares;
    mapping(uint256 => Reading[]) private readings;
    mapping(uint256 => Bill) private bills;
    mapping(uint256 => uint256[]) private billIdsForMeter;
    mapping(address => uint256[]) private billIdsForCustomer;
    mapping(bytes32 => bool) private billedReadingPeriods;
    uint256[] private firmwareVersions;
    /// @notice Período de envio (segundos) que o dispositivo deve usar; 0 mantém o período compilado no firmware.
    mapping(uint256 => uint256) public reportIntervalSeconds;
    /// @notice Última versão de firmware que o dispositivo declarou executar; 0 até o primeiro relato.
    mapping(uint256 => uint256) public runningFirmwareVersion;
    mapping(uint256 => FirmwareProposal) private firmwareProposals;
    mapping(uint256 => IntervalProposal) private intervalProposals;
    mapping(uint256 => CustomerChange) private customerChanges;
    // Maior endReadingIndex entre as cobranças ativas (não canceladas) do medidor (0 sem nenhuma). Uma cobrança que
    // começa nesse índice ou depois dele não pode se sobrepor a nenhuma outra, o que dispensa a varredura no
    // faturamento normal. `cancelBill` o recalcula.
    mapping(uint256 => uint256) private billedUntilReadingIndex;
    /// @notice Índice da leitura de entrada do cliente atual: a última leitura aceita antes de ele substituir o
    ///         cliente anterior (0 para o primeiro cliente). Cobranças do cliente atual só começam nesse índice ou depois.
    mapping(uint256 => uint256) public customerSinceReadingIndex;
    /// @notice SHA-256 da imagem em execução, medido pelo próprio dispositivo no último relato; 0 = não informado.
    mapping(uint256 => bytes32) public runningFirmwareHash;

    /// @notice Medidor registrado pelo owner.
    event MeterRegistered(uint256 indexed meterId, bytes32 indexed deviceId, bytes32 deviceIdentity);
    /// @notice Medidor (re)ativado.
    event MeterActivated(uint256 indexed meterId);
    /// @notice Medidor desativado; novas leituras e provisionamento são rejeitados.
    event MeterDeactivated(uint256 indexed meterId);
    /// @notice Identidade lógica do dispositivo alterada.
    event DeviceIdentityUpdated(uint256 indexed meterId, bytes32 deviceIdentity);
    /// @notice Chave pública Ed25519 do dispositivo registrada pelo Oracle no enrollment.
    event DeviceProvisioned(uint256 indexed meterId, bytes32 indexed deviceId, bytes32 publicKey);
    /// @notice Oracle autorizado.
    event OracleAuthorized(address indexed oracle);
    /// @notice Oracle revogado (emitido mesmo se o endereço não estava autorizado).
    event OracleRevoked(address indexed oracle);
    /// @notice Versão de firmware registrada (ainda não autorizada).
    event FirmwareRegistered(uint256 indexed version, bytes32 indexed firmwareHash, uint256 securityVersion);
    /// @notice Versão de firmware autorizada.
    event FirmwareAuthorized(uint256 indexed version);
    /// @notice Versão de firmware revogada.
    event FirmwareRevoked(uint256 indexed version);
    /// @notice Firmware alvo do medidor alterado (atribuição direta, aprovação ou aplicação forçada).
    event MeterFirmwareUpdated(uint256 indexed meterId, uint256 indexed version);
    /// @notice Período de envio do medidor alterado.
    event MeterReportIntervalUpdated(uint256 indexed meterId, uint256 intervalSeconds);
    /// @notice Versão e código (SHA-256 da imagem) em execução, autodeclarados pelo dispositivo e encaminhados pelo
    ///         Oracle. `matchesRegistered` indica se o código é o registrado para a versão (falso também quando
    ///         `imageHash` é zero, isto é, não informado).
    event RunningFirmwareReported(
        uint256 indexed meterId, uint256 indexed version, bytes32 imageHash, bool matchesRegistered
    );
    /// @notice Proposta de firmware criada; `enforceableAt` > 0 indica atualização obrigatória (segurança ou
    ///         substituição de versão revogada).
    event FirmwareUpdateProposed(uint256 indexed meterId, uint256 indexed version, uint256 enforceableAt);
    /// @notice Cliente aprovou a proposta de firmware.
    event FirmwareUpdateApproved(uint256 indexed meterId, uint256 indexed version, address indexed customer);
    /// @notice Cliente recusou a proposta de firmware.
    event FirmwareUpdateRejected(uint256 indexed meterId, uint256 indexed version, address indexed customer);
    /// @notice Atualização de segurança aplicada após o aviso, por `executor`.
    event FirmwareUpdateEnforced(uint256 indexed meterId, uint256 indexed version, address indexed executor);
    /// @notice Proposta de período de envio criada.
    event ReportIntervalProposed(uint256 indexed meterId, uint256 intervalSeconds);
    /// @notice Cliente aprovou a proposta de período de envio.
    event ReportIntervalApproved(uint256 indexed meterId, uint256 intervalSeconds, address indexed customer);
    /// @notice Cliente recusou a proposta de período de envio.
    event ReportIntervalRejected(uint256 indexed meterId, uint256 intervalSeconds, address indexed customer);
    /// @notice Owner retirou as propostas pendentes (firmware e período) do medidor.
    event MeterProposalsCancelled(uint256 indexed meterId);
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
    /// @notice Latch de tamper liberado pelo owner após vistoria em campo.
    /// @dev O motivo fica só no evento (trilha de auditoria); as leituras antigas mantêm `tamperDetected = true`.
    event TamperCleared(uint256 indexed meterId, uint256 timestamp, string reason);
    /// @notice Cliente associado (ou substituído) no medidor.
    event CustomerAssigned(uint256 indexed meterId, address indexed customer);
    /// @notice Troca de cliente proposta; vale em `effectiveAt` ou antes, se o cliente atual aceitar.
    event CustomerChangeProposed(uint256 indexed meterId, address indexed customer, uint256 effectiveAt);
    /// @notice Owner retirou a troca de cliente pendente.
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
    /// @notice Cobrança não paga cancelada pelo owner; o intervalo de leituras volta a poder ser cobrado.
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

    /// @notice Registra um medidor ativo, ainda sem chave pública, firmware ou cliente.
    /// @param deviceId Identificador do dispositivo (o mesmo do SAN `urn:tcc:device:<deviceId>` do certificado mTLS).
    /// @param deviceIdentity Identidade lógica do dispositivo.
    /// @return meterId Identificador atribuído ao medidor.
    function registerMeter(bytes32 deviceId, bytes32 deviceIdentity) external onlyOwner returns (uint256 meterId) {
        if (deviceId == bytes32(0) || deviceIdentity == bytes32(0)) {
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
            firmwareVersion: 0,
            tamperDetected: false,
            lastSequence: 0,
            lastTimestamp: 0,
            lastEnergyWh: 0
        });

        emit MeterRegistered(meterId, deviceId, deviceIdentity);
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
    function activateMeter(uint256 meterId) external onlyOwner {
        Meter storage meter = _meterOrRevert(meterId);
        meter.active = true;
        emit MeterActivated(meterId);
    }

    /// @notice Desativa um medidor: leituras e provisionamento passam a ser rejeitados.
    /// @param meterId Medidor existente.
    function deactivateMeter(uint256 meterId) external onlyOwner {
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
    function clearTamper(uint256 meterId, string calldata reason) external onlyOwner {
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

    /// @notice Associa o primeiro cliente do medidor (ou reafirma o atual, sem efeito).
    /// @dev A partir daqui, firmware e período de envio só mudam por proposta aprovada pelo cliente. Trocar um
    ///      cliente já associado passa por `proposeMeterCustomer`: sem isso, a distribuidora poderia associar
    ///      uma carteira própria, aprovar a própria proposta e devolver o medidor ao cliente no mesmo bloco.
    /// @param meterId Medidor existente.
    /// @param customer Carteira do cliente; não pode ser zero.
    function setMeterCustomer(uint256 meterId, address customer) external onlyOwner {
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
    function proposeMeterCustomer(uint256 meterId, address customer) external onlyOwner {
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
    function cancelMeterCustomerChange(uint256 meterId) external onlyOwner {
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
        onlyOwner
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
    function cancelBill(uint256 billId, string calldata reason) external onlyOwner {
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

    /// @notice Registra uma versão de firmware (ainda não autorizada). O binário fica fora da cadeia.
    /// @param version Número da versão, codificado como major * 10000 + minor * 100 + patch.
    /// @param firmwareHash SHA-256 do binário; o dispositivo só instala um binário que reproduza esse hash.
    /// @param securityVersion Nível de anti-rollback; um nível maior caracteriza atualização de segurança.
    /// @param description Notas da versão (1 a MAX_DESCRIPTION_LENGTH bytes) exibidas aos clientes.
    function registerFirmware(
        uint256 version,
        bytes32 firmwareHash,
        uint256 securityVersion,
        string calldata description
    ) external onlyOwner {
        if (version == 0 || firmwareHash == bytes32(0) || securityVersion == 0) {
            revert ZeroValue();
        }
        if (bytes(description).length == 0 || bytes(description).length > MAX_DESCRIPTION_LENGTH) {
            revert DescriptionInvalid();
        }
        if (firmwares[version].registeredAt != 0) {
            revert FirmwareAlreadyRegistered();
        }

        firmwares[version] = Firmware({
            version: version,
            firmwareHash: firmwareHash,
            securityVersion: securityVersion,
            registeredAt: block.timestamp,
            authorized: false,
            description: description
        });
        firmwareVersions.push(version);
        emit FirmwareRegistered(version, firmwareHash, securityVersion);
    }

    /// @notice Autoriza uma versão registrada para atribuição a medidores.
    /// @param version Versão registrada e ainda não autorizada.
    function authorizeFirmware(uint256 version) external onlyOwner {
        Firmware storage firmware = _firmwareOrRevert(version);
        if (firmware.authorized) revert FirmwareAlreadyAuthorized();
        firmware.authorized = true;
        emit FirmwareAuthorized(version);
    }

    /// @notice Revoga uma versão autorizada.
    /// @dev Medidores que já têm essa versão como alvo passam a ter leituras rejeitadas (`FirmwareNotAuthorized`)
    ///      até mudarem de versão. Com cliente, a substituta proposta é obrigatória (ver `proposeMeterFirmware`).
    /// @param version Versão atualmente autorizada.
    function revokeFirmware(uint256 version) external onlyOwner {
        Firmware storage firmware = _firmwareOrRevert(version);
        if (!firmware.authorized) revert FirmwareAlreadyRevoked();
        firmware.authorized = false;
        emit FirmwareRevoked(version);
    }

    /// @notice Atribui firmware diretamente enquanto o medidor não tem cliente (instalação e configuração).
    /// @dev Com cliente associado, as mudanças passam por proposeMeterFirmware e pela decisão do cliente.
    function setMeterFirmware(uint256 meterId, uint256 version) external onlyOwner {
        _meterOrRevert(meterId);
        if (customerForMeter[meterId] != address(0)) revert CustomerConsentRequired();
        _applyFirmware(meterId, version);
    }

    /// @notice Propõe uma mudança de firmware ao cliente do medidor; substitui qualquer proposta de firmware anterior.
    /// @dev Uma atualização comum precisa da aprovação do cliente. É obrigatória (não pode ser recusada e pode ser
    ///      aplicada por qualquer conta após SECURITY_UPDATE_NOTICE) quando é de segurança (securityVersion maior que
    ///      a ativa) ou quando substitui uma versão ativa revogada: como leituras de um alvo revogado são rejeitadas,
    ///      uma recusa deixaria o medidor sem registrar leituras para sempre.
    function proposeMeterFirmware(uint256 meterId, uint256 version) external onlyOwner {
        Meter storage meter = _meterOrRevert(meterId);
        if (customerForMeter[meterId] == address(0)) revert CustomerNotAssigned();
        _checkFirmwareChange(meter, version);

        bool securityUpdate = meter.firmwareVersion != 0
            && firmwares[version].securityVersion > firmwares[meter.firmwareVersion].securityVersion;
        bool replacesRevoked = meter.firmwareVersion != 0 && !firmwares[meter.firmwareVersion].authorized;
        uint256 enforceableAt = securityUpdate || replacesRevoked ? block.timestamp + SECURITY_UPDATE_NOTICE : 0;
        firmwareProposals[meterId] =
            FirmwareProposal({version: version, proposedAt: block.timestamp, enforceableAt: enforceableAt});
        emit FirmwareUpdateProposed(meterId, version, enforceableAt);
    }

    /// @notice O cliente do medidor aprova a proposta de firmware pendente, que passa a valer imediatamente.
    /// @param version Versão que o cliente viu e aprova; reverte com `ProposalChanged` se a proposta foi substituída.
    function approveMeterFirmware(uint256 meterId, uint256 version) external {
        _onlyMeterCustomer(meterId);
        if (_pendingFirmware(meterId).version != version) revert ProposalChanged();
        delete firmwareProposals[meterId];
        _applyFirmware(meterId, version);
        emit FirmwareUpdateApproved(meterId, version, msg.sender);
    }

    /// @notice O cliente do medidor recusa a proposta de firmware pendente. Atualizações obrigatórias não podem ser recusadas.
    /// @param version Versão que o cliente viu e recusa; reverte com `ProposalChanged` se a proposta foi substituída.
    function rejectMeterFirmware(uint256 meterId, uint256 version) external {
        _onlyMeterCustomer(meterId);
        FirmwareProposal storage proposal = _pendingFirmware(meterId);
        if (proposal.version != version) revert ProposalChanged();
        if (proposal.enforceableAt != 0) revert SecurityUpdateMandatory();
        delete firmwareProposals[meterId];
        emit FirmwareUpdateRejected(meterId, version, msg.sender);
    }

    /// @notice Aplica uma atualização obrigatória pendente após o período de aviso público. Qualquer conta pode chamar.
    function enforceMeterFirmware(uint256 meterId) external {
        _meterOrRevert(meterId);
        FirmwareProposal storage proposal = _pendingFirmware(meterId);
        if (proposal.enforceableAt == 0 || block.timestamp < proposal.enforceableAt) revert NoticePeriodNotElapsed();
        uint256 version = proposal.version;
        delete firmwareProposals[meterId];
        _applyFirmware(meterId, version);
        emit FirmwareUpdateEnforced(meterId, version, msg.sender);
    }

    /// @notice Retira as propostas pendentes de firmware e de período de envio de um medidor.
    function cancelMeterProposals(uint256 meterId) external onlyOwner {
        _meterOrRevert(meterId);
        delete firmwareProposals[meterId];
        delete intervalProposals[meterId];
        emit MeterProposalsCancelled(meterId);
    }

    /// @notice Define a frequência com que o dispositivo envia a leitura consolidada (uma transação por período).
    /// @dev O dispositivo obtém esse valor pelo Oracle; 0 restaura o padrão compilado no firmware.
    /// @param meterId Medidor a configurar.
    /// @param intervalSeconds 0, ou um período entre MIN_REPORT_INTERVAL e MAX_REPORT_INTERVAL.
    ///      Mudança direta só é permitida enquanto o medidor não tem cliente; depois, use proposeMeterReportInterval.
    function setMeterReportInterval(uint256 meterId, uint256 intervalSeconds) external onlyOwner {
        _meterOrRevert(meterId);
        if (customerForMeter[meterId] != address(0)) revert CustomerConsentRequired();
        _checkReportInterval(intervalSeconds);
        _applyReportInterval(meterId, intervalSeconds);
    }

    /// @notice Propõe um novo período de envio ao cliente do medidor; substitui qualquer proposta de período anterior.
    function proposeMeterReportInterval(uint256 meterId, uint256 intervalSeconds) external onlyOwner {
        _meterOrRevert(meterId);
        if (customerForMeter[meterId] == address(0)) revert CustomerNotAssigned();
        _checkReportInterval(intervalSeconds);
        intervalProposals[meterId] =
            IntervalProposal({intervalSeconds: intervalSeconds, proposedAt: block.timestamp, exists: true});
        emit ReportIntervalProposed(meterId, intervalSeconds);
    }

    /// @notice O cliente do medidor aprova a proposta de período pendente, que passa a valer imediatamente.
    /// @param intervalSeconds Período que o cliente viu e aprova; reverte com `ProposalChanged` se a proposta mudou.
    function approveMeterReportInterval(uint256 meterId, uint256 intervalSeconds) external {
        _onlyMeterCustomer(meterId);
        if (_pendingInterval(meterId).intervalSeconds != intervalSeconds) revert ProposalChanged();
        delete intervalProposals[meterId];
        _applyReportInterval(meterId, intervalSeconds);
        emit ReportIntervalApproved(meterId, intervalSeconds, msg.sender);
    }

    /// @notice O cliente do medidor recusa a proposta de período pendente.
    /// @param intervalSeconds Período que o cliente viu e recusa; reverte com `ProposalChanged` se a proposta mudou.
    function rejectMeterReportInterval(uint256 meterId, uint256 intervalSeconds) external {
        _onlyMeterCustomer(meterId);
        if (_pendingInterval(meterId).intervalSeconds != intervalSeconds) revert ProposalChanged();
        delete intervalProposals[meterId];
        emit ReportIntervalRejected(meterId, intervalSeconds, msg.sender);
    }

    /// @notice Registra a versão e o código (SHA-256 da imagem) de firmware que o dispositivo declarou executar.
    /// @dev Autodeclarados pelo dispositivo via mTLS e encaminhados pelo Oracle; não é atestação de hardware (sem
    ///      Secure Boot ativo, um firmware adulterado pode informar o hash do legítimo). Uma versão revogada ainda é
    ///      aceita, porque registrar que ela está em execução é o fato auditável. Enquanto o código informado divergir
    ///      do registrado para a versão, `recordReading` recusa leituras; um novo relato que confira libera o medidor.
    /// @param meterId Medidor cujo dispositivo enviou o relato.
    /// @param version Versão de firmware registrada (codificada como major * 10000 + minor * 100 + patch).
    /// @param imageHash SHA-256 da imagem em execução medido pelo dispositivo; zero quando o firmware não o informa.
    function reportRunningFirmware(uint256 meterId, uint256 version, bytes32 imageHash)
        external
        onlyOracle
        whenNotPaused
    {
        _meterOrRevert(meterId);
        Firmware storage firmware = _firmwareOrRevert(version);
        runningFirmwareVersion[meterId] = version;
        runningFirmwareHash[meterId] = imageHash;
        emit RunningFirmwareReported(meterId, version, imageHash, imageHash == firmware.firmwareHash);
    }

    /// @notice Indica se o código em execução informado pelo dispositivo difere do registrado para a versão.
    /// @dev Falso quando o dispositivo ainda não informou o código (`runningFirmwareHash` zero), para não bloquear
    ///      firmwares anteriores a este relato, que precisam continuar consultando a configuração para receber OTA.
    function isRunningFirmwareDivergent(uint256 meterId) public view returns (bool) {
        bytes32 imageHash = runningFirmwareHash[meterId];
        if (imageHash == bytes32(0)) return false;
        return imageHash != firmwares[runningFirmwareVersion[meterId]].firmwareHash;
    }

    /// @notice Registra uma leitura consolidada validada pelo Oracle.
    /// @dev O Oracle verifica mTLS e a assinatura Ed25519; aqui são impostas as regras de estado: medidor ativo,
    ///      firmware alvo autorizado, código em execução sem divergência, `sequence` e `timestamp` estritamente crescentes, `powerFactor` ≤ 1000, latch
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
        if (meter.firmwareVersion == 0 || !firmwares[meter.firmwareVersion].authorized) {
            revert FirmwareNotAuthorized();
        }
        // Código em execução diferente do publicado: não se aceita leitura de software desconhecido.
        if (isRunningFirmwareDivergent(meterId)) revert RunningFirmwareMismatch();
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

    /// @notice Retorna os metadados de uma versão de firmware registrada.
    function getFirmware(uint256 version) external view returns (Firmware memory) {
        return _firmwareOrRevert(version);
    }

    /// @notice Retorna a proposta de firmware pendente (`version == 0` se não houver).
    function getFirmwareProposal(uint256 meterId) external view returns (FirmwareProposal memory) {
        _meterOrRevert(meterId);
        return firmwareProposals[meterId];
    }

    /// @notice Retorna a troca de cliente pendente (`customer == address(0)` se não houver).
    function getCustomerChange(uint256 meterId) external view returns (CustomerChange memory) {
        _meterOrRevert(meterId);
        return customerChanges[meterId];
    }

    /// @notice Retorna a proposta de período pendente (`exists == false` se não houver).
    function getIntervalProposal(uint256 meterId) external view returns (IntervalProposal memory) {
        _meterOrRevert(meterId);
        return intervalProposals[meterId];
    }

    /// @notice Lista todas as versões de firmware registradas, na ordem de registro.
    function getFirmwareVersions() external view returns (uint256[] memory) {
        return firmwareVersions;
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

    /// @dev Autorizada, diferente da ativa e nunca abaixo da securityVersion ativa.
    function _checkFirmwareChange(Meter storage meter, uint256 version) internal view {
        Firmware storage firmware = _firmwareOrRevert(version);
        if (!firmware.authorized) revert FirmwareNotAuthorized();
        if (meter.firmwareVersion == version) revert FirmwareAlreadyActive();
        if (meter.firmwareVersion != 0 && firmware.securityVersion < firmwares[meter.firmwareVersion].securityVersion) {
            revert SecurityVersionRegression();
        }
    }

    /// @dev Revalida no momento da aplicação: a versão pode ter sido revogada depois de proposta.
    function _applyFirmware(uint256 meterId, uint256 version) internal {
        _checkFirmwareChange(meters[meterId], version);
        // Este piso on-chain registra a política; não impõe a verificação do bootloader nem do OTA no dispositivo.
        meters[meterId].firmwareVersion = version;
        emit MeterFirmwareUpdated(meterId, version);
    }

    /// @dev Aceita 0 (padrão do firmware) ou um valor em [MIN_REPORT_INTERVAL, MAX_REPORT_INTERVAL].
    function _checkReportInterval(uint256 intervalSeconds) internal pure {
        if (intervalSeconds != 0 && (intervalSeconds < MIN_REPORT_INTERVAL || intervalSeconds > MAX_REPORT_INTERVAL)) {
            revert ReportIntervalInvalid();
        }
    }

    /// @dev Grava o período de envio e emite o evento correspondente.
    function _applyReportInterval(uint256 meterId, uint256 intervalSeconds) internal {
        reportIntervalSeconds[meterId] = intervalSeconds;
        emit MeterReportIntervalUpdated(meterId, intervalSeconds);
    }

    /// @dev Reverte se o chamador não for o cliente atual do medidor.
    function _onlyMeterCustomer(uint256 meterId) internal view {
        _meterOrRevert(meterId);
        if (msg.sender != customerForMeter[meterId] || msg.sender == address(0)) revert NotMeterCustomer();
    }

    /// @dev Retorna a proposta de firmware pendente ou reverte com `NoPendingProposal`.
    function _pendingFirmware(uint256 meterId) internal view returns (FirmwareProposal storage proposal) {
        proposal = firmwareProposals[meterId];
        if (proposal.version == 0) revert NoPendingProposal();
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

    /// @dev Associa o cliente. Trocar para um cliente diferente cancela as propostas pendentes (inclusive de
    ///      segurança, cujo aviso de 7 dias recomeça numa nova proposta) e emite `MeterProposalsCancelled` uma vez,
    ///      se havia alguma: uma proposta feita para o cliente anterior não pode ser decidida pelo novo. Firmware
    ///      ativo e período vigente não mudam. Substituir um cliente por outro fixa `customerSinceReadingIndex` na
    ///      última leitura aceita (a "leitura de entrada"): o consumo anterior pertence ao titular anterior e não
    ///      pode ser cobrado do novo. O primeiro cliente assume as leituras de instalação (índice 0).
    function _assignCustomer(uint256 meterId, address customer) internal {
        address previous = customerForMeter[meterId];
        if (customer != previous) {
            if (previous != address(0)) {
                uint256 readingCount = readings[meterId].length;
                customerSinceReadingIndex[meterId] = readingCount == 0 ? 0 : readingCount - 1;
            }
            bool hadProposal = firmwareProposals[meterId].version != 0 || intervalProposals[meterId].exists;
            if (hadProposal) {
                delete firmwareProposals[meterId];
                delete intervalProposals[meterId];
                emit MeterProposalsCancelled(meterId);
            }
        }
        customerForMeter[meterId] = customer;
        emit CustomerAssigned(meterId, customer);
    }

    /// @dev Retorna a proposta de período pendente ou reverte com `NoPendingProposal`.
    function _pendingInterval(uint256 meterId) internal view returns (IntervalProposal storage proposal) {
        proposal = intervalProposals[meterId];
        if (!proposal.exists) revert NoPendingProposal();
    }

    /// @dev Retorna o firmware registrado ou reverte com `FirmwareNotFound`.
    function _firmwareOrRevert(uint256 version) internal view returns (Firmware storage firmware) {
        firmware = firmwares[version];
        if (firmware.registeredAt == 0) revert FirmwareNotFound();
    }
}
