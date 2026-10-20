// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.13;

/// @title EnergyRegistry
/// @notice Stores auditable meter readings, firmware metadata, customer bills, and access state.
/// @dev Device signatures and physical measurement trust are verified outside the contract by the Oracle.
contract EnergyRegistry {
    uint256 public constant MAX_FUTURE_TIMESTAMP_SKEW = 5 minutes;
    /// @notice Shortest report period the owner may configure; bounds the transaction rate of one meter.
    uint256 public constant MIN_REPORT_INTERVAL = 60 seconds;
    /// @notice Longest report period the owner may configure.
    uint256 public constant MAX_REPORT_INTERVAL = 7 days;
    /// @notice Public notice before a security update may be applied without the customer's approval.
    uint256 public constant SECURITY_UPDATE_NOTICE = 7 days;
    /// @notice Maximum length, in bytes, of a firmware release description.
    uint256 public constant MAX_DESCRIPTION_LENGTH = 160;

    error NotOwner();
    error ZeroAddress();
    error ZeroValue();
    error InvalidMeter();
    error MeterAlreadyRegistered();
    error DeviceAlreadyRegistered();
    error DeviceAlreadyProvisioned();
    error PublicKeyAlreadyRegistered();
    error MeterInactive();
    error FirmwareAlreadyRegistered();
    error FirmwareNotFound();
    error FirmwareNotAuthorized();
    error FirmwareAlreadyAuthorized();
    error FirmwareAlreadyRevoked();
    error SecurityVersionRegression();
    error OracleNotAuthorized();
    error SequenceNotIncreasing();
    error TimestampInvalid();
    error PowerFactorInvalid();
    error DataHashMismatch();
    error TamperAlreadyDetected();
    error ContractPaused();
    error CustomerNotAssigned();
    error TariffNotSet();
    error InvalidBillPeriod();
    error EnergyCounterDecreased();
    error ZeroConsumption();
    error BillAlreadyExists();
    error BillNotFound();
    error BillAlreadyPaid();
    error NotBillCustomer();
    error IncorrectPaymentAmount();
    error PaymentTransferFailed();
    error InvalidDueDate();
    error BillAmountOverflow();
    error ReportIntervalInvalid();
    error DescriptionInvalid();
    error CustomerConsentRequired();
    error NotMeterCustomer();
    error NoPendingProposal();
    error SecurityUpdateMandatory();
    error NoticePeriodNotElapsed();
    error FirmwareAlreadyActive();

    struct Meter {
        uint256 id;
        bytes32 deviceId;
        bytes32 deviceIdentity;
        bytes32 publicKey; // Zero until the Oracle provisions the device's Ed25519 public key.
        bool active;
        uint256 registeredAt;
        uint256 firmwareVersion;
        bool tamperDetected;
        uint256 lastSequence;
        uint256 lastTimestamp;
        uint256 lastEnergyWh;
    }

    struct Firmware {
        uint256 version;
        bytes32 firmwareHash;
        uint256 securityVersion;
        uint256 registeredAt;
        bool authorized;
        string description; // Release notes shown to the customer before approving an update.
    }

    /// @notice Firmware change proposed by the distributor and waiting for the customer's decision.
    /// @dev enforceableAt is 0 for an ordinary update (customer approval required); for a security update
    ///      (higher securityVersion) it is the moment after which anyone may apply it.
    struct FirmwareProposal {
        uint256 version;
        uint256 proposedAt;
        uint256 enforceableAt;
    }

    /// @notice Report-period change proposed by the distributor and waiting for the customer's decision.
    struct IntervalProposal {
        uint256 intervalSeconds;
        uint256 proposedAt;
        bool exists;
    }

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
    }

    address public immutable owner;
    bool public paused;
    uint256 public nextMeterId = 1;
    uint256 public nextBillId = 1;
    uint256 public tariffWeiPerWh;

    mapping(address => bool) public authorizedOracles;
    mapping(uint256 => address) public customerForMeter;
    mapping(uint256 => Meter) private meters;
    mapping(bytes32 => uint256) public meterForDeviceId;
    mapping(bytes32 => uint256) public meterForPublicKey;
    mapping(uint256 => Firmware) private firmwares;
    mapping(uint256 => Reading[]) private readings;
    mapping(uint256 => Bill) private bills;
    mapping(uint256 => uint256[]) private billIdsForMeter;
    mapping(address => uint256[]) private billIdsForCustomer;
    mapping(bytes32 => bool) private billedReadingPeriods;
    uint256[] private firmwareVersions;
    /// @notice Report period (seconds) the device must use; 0 keeps the period compiled into the firmware.
    mapping(uint256 => uint256) public reportIntervalSeconds;
    /// @notice Last firmware version the device declared to be running; 0 until the first report.
    mapping(uint256 => uint256) public runningFirmwareVersion;
    mapping(uint256 => FirmwareProposal) private firmwareProposals;
    mapping(uint256 => IntervalProposal) private intervalProposals;

    event MeterRegistered(uint256 indexed meterId, bytes32 indexed deviceId, bytes32 deviceIdentity);
    event MeterActivated(uint256 indexed meterId);
    event MeterDeactivated(uint256 indexed meterId);
    event DeviceIdentityUpdated(uint256 indexed meterId, bytes32 deviceIdentity);
    event DeviceProvisioned(uint256 indexed meterId, bytes32 indexed deviceId, bytes32 publicKey);
    event OracleAuthorized(address indexed oracle);
    event OracleRevoked(address indexed oracle);
    event FirmwareRegistered(uint256 indexed version, bytes32 indexed firmwareHash, uint256 securityVersion);
    event FirmwareAuthorized(uint256 indexed version);
    event FirmwareRevoked(uint256 indexed version);
    event MeterFirmwareUpdated(uint256 indexed meterId, uint256 indexed version);
    event MeterReportIntervalUpdated(uint256 indexed meterId, uint256 intervalSeconds);
    event RunningFirmwareReported(uint256 indexed meterId, uint256 indexed version);
    event FirmwareUpdateProposed(uint256 indexed meterId, uint256 indexed version, uint256 enforceableAt);
    event FirmwareUpdateApproved(uint256 indexed meterId, uint256 indexed version, address indexed customer);
    event FirmwareUpdateRejected(uint256 indexed meterId, uint256 indexed version, address indexed customer);
    event FirmwareUpdateEnforced(uint256 indexed meterId, uint256 indexed version, address indexed executor);
    event ReportIntervalProposed(uint256 indexed meterId, uint256 intervalSeconds);
    event ReportIntervalApproved(uint256 indexed meterId, uint256 intervalSeconds, address indexed customer);
    event ReportIntervalRejected(uint256 indexed meterId, uint256 intervalSeconds, address indexed customer);
    event MeterProposalsCancelled(uint256 indexed meterId);
    event ReadingRecorded(
        uint256 indexed meterId, uint256 indexed sequence, uint256 timestamp, bytes32 dataHash, bool tamperDetected
    );
    /// @notice Emitted on every accepted reading with the cumulative counter delta since the previous accepted reading.
    /// @dev Fires for scheduled and tamper-triggered readings alike; the first reading of a meter has previousEnergyWh = 0.
    event EnergySummaryRecorded(
        uint256 indexed meterId,
        uint256 indexed sequence,
        uint256 previousEnergyWh,
        uint256 energyWh,
        uint256 consumptionWh,
        bool tamperDetected
    );
    event TamperDetected(uint256 indexed meterId, uint256 timestamp);
    event CustomerAssigned(uint256 indexed meterId, address indexed customer);
    event TariffUpdated(uint256 weiPerWh);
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
    event BillPaid(
        uint256 indexed billId, uint256 indexed meterId, address indexed customer, uint256 amountWei, uint256 paidAt
    );
    event Paused(address indexed account);
    event Unpaused(address indexed account);

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    modifier onlyOracle() {
        if (!authorizedOracles[msg.sender]) revert OracleNotAuthorized();
        _;
    }

    modifier whenNotPaused() {
        if (paused) revert ContractPaused();
        _;
    }

    constructor() {
        owner = msg.sender;
    }

    function pause() external onlyOwner {
        if (!paused) {
            paused = true;
            emit Paused(msg.sender);
        }
    }

    function unpause() external onlyOwner {
        if (paused) {
            paused = false;
            emit Unpaused(msg.sender);
        }
    }

    function authorizeOracle(address oracle) external onlyOwner {
        if (oracle == address(0)) revert ZeroAddress();
        authorizedOracles[oracle] = true;
        emit OracleAuthorized(oracle);
    }

    function revokeOracle(address oracle) external onlyOwner {
        if (oracle == address(0)) revert ZeroAddress();
        authorizedOracles[oracle] = false;
        emit OracleRevoked(oracle);
    }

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

    function activateMeter(uint256 meterId) external onlyOwner {
        Meter storage meter = _meterOrRevert(meterId);
        meter.active = true;
        emit MeterActivated(meterId);
    }

    function deactivateMeter(uint256 meterId) external onlyOwner {
        Meter storage meter = _meterOrRevert(meterId);
        meter.active = false;
        emit MeterDeactivated(meterId);
    }

    function setDeviceIdentity(uint256 meterId, bytes32 deviceIdentity) external onlyOwner {
        if (deviceIdentity == bytes32(0)) revert ZeroValue();
        Meter storage meter = _meterOrRevert(meterId);
        meter.deviceIdentity = deviceIdentity;
        emit DeviceIdentityUpdated(meterId, deviceIdentity);
    }

    function setMeterCustomer(uint256 meterId, address customer) external onlyOwner {
        _meterOrRevert(meterId);
        if (customer == address(0)) revert ZeroAddress();
        customerForMeter[meterId] = customer;
        emit CustomerAssigned(meterId, customer);
    }

    function setTariff(uint256 weiPerWh) external onlyOwner {
        if (weiPerWh == 0) revert ZeroValue();
        tariffWeiPerWh = weiPerWh;
        emit TariffUpdated(weiPerWh);
    }

    function createBill(uint256 meterId, uint256 startReadingIndex, uint256 endReadingIndex, uint256 dueDate)
        external
        onlyOwner
        returns (uint256 billId)
    {
        // The bill snapshots the current tariff and reading range so later tariff changes do not reprice it.
        return _createBill(meterId, startReadingIndex, endReadingIndex, dueDate);
    }

    function _createBill(uint256 meterId, uint256 startReadingIndex, uint256 endReadingIndex, uint256 dueDate)
        private
        returns (uint256 billId)
    {
        Bill memory bill = _buildBill(meterId, startReadingIndex, endReadingIndex, dueDate);
        bytes32 periodKey = keccak256(abi.encode(meterId, startReadingIndex, endReadingIndex));
        if (billedReadingPeriods[periodKey]) revert BillAlreadyExists();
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

    function payBill(uint256 billId) external payable {
        Bill storage bill = _billOrRevert(billId);
        if (bill.paid) revert BillAlreadyPaid();
        if (msg.sender != bill.customer) revert NotBillCustomer();
        if (msg.value != bill.amountWei) revert IncorrectPaymentAmount();

        bill.paid = true;
        bill.paidAt = block.timestamp;

        // A failed transfer reverts the paid state together with this payment.
        (bool transferred,) = payable(owner).call{value: msg.value}("");
        if (!transferred) revert PaymentTransferFailed();

        emit BillPaid(billId, bill.meterId, bill.customer, msg.value, bill.paidAt);
    }

    /// @notice Registers a firmware release (not yet authorized). The binary itself stays off-chain.
    /// @param version Release number, encoded major * 10000 + minor * 100 + patch.
    /// @param firmwareHash SHA-256 of the binary; the device installs only a binary that reproduces it.
    /// @param securityVersion Anti-rollback level; a higher level marks a security update.
    /// @param description Release notes (1 to MAX_DESCRIPTION_LENGTH bytes) shown to customers.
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

    function authorizeFirmware(uint256 version) external onlyOwner {
        Firmware storage firmware = _firmwareOrRevert(version);
        if (firmware.authorized) revert FirmwareAlreadyAuthorized();
        firmware.authorized = true;
        emit FirmwareAuthorized(version);
    }

    function revokeFirmware(uint256 version) external onlyOwner {
        Firmware storage firmware = _firmwareOrRevert(version);
        if (!firmware.authorized) revert FirmwareAlreadyRevoked();
        firmware.authorized = false;
        emit FirmwareRevoked(version);
    }

    /// @notice Assigns firmware directly while the meter has no customer (installation and setup).
    /// @dev Once a customer is assigned, changes go through proposeMeterFirmware and the customer's decision.
    function setMeterFirmware(uint256 meterId, uint256 version) external onlyOwner {
        _meterOrRevert(meterId);
        if (customerForMeter[meterId] != address(0)) revert CustomerConsentRequired();
        _applyFirmware(meterId, version);
    }

    /// @notice Proposes a firmware change to the meter's customer; replaces any earlier firmware proposal.
    /// @dev An ordinary update needs the customer's approval. A security update (securityVersion higher than the
    ///      active one) cannot be refused and may be applied by anyone after SECURITY_UPDATE_NOTICE.
    function proposeMeterFirmware(uint256 meterId, uint256 version) external onlyOwner {
        Meter storage meter = _meterOrRevert(meterId);
        if (customerForMeter[meterId] == address(0)) revert CustomerNotAssigned();
        _checkFirmwareChange(meter, version);

        bool securityUpdate = meter.firmwareVersion != 0
            && firmwares[version].securityVersion > firmwares[meter.firmwareVersion].securityVersion;
        uint256 enforceableAt = securityUpdate ? block.timestamp + SECURITY_UPDATE_NOTICE : 0;
        firmwareProposals[meterId] =
            FirmwareProposal({version: version, proposedAt: block.timestamp, enforceableAt: enforceableAt});
        emit FirmwareUpdateProposed(meterId, version, enforceableAt);
    }

    /// @notice The meter's customer approves the pending firmware proposal, which takes effect immediately.
    function approveMeterFirmware(uint256 meterId) external {
        _onlyMeterCustomer(meterId);
        uint256 version = _pendingFirmware(meterId).version;
        delete firmwareProposals[meterId];
        _applyFirmware(meterId, version);
        emit FirmwareUpdateApproved(meterId, version, msg.sender);
    }

    /// @notice The meter's customer refuses the pending firmware proposal. Security updates cannot be refused.
    function rejectMeterFirmware(uint256 meterId) external {
        _onlyMeterCustomer(meterId);
        FirmwareProposal storage proposal = _pendingFirmware(meterId);
        if (proposal.enforceableAt != 0) revert SecurityUpdateMandatory();
        uint256 version = proposal.version;
        delete firmwareProposals[meterId];
        emit FirmwareUpdateRejected(meterId, version, msg.sender);
    }

    /// @notice Applies a pending security update after the public notice period. Callable by any account.
    function enforceMeterFirmware(uint256 meterId) external {
        _meterOrRevert(meterId);
        FirmwareProposal storage proposal = _pendingFirmware(meterId);
        if (proposal.enforceableAt == 0 || block.timestamp < proposal.enforceableAt) revert NoticePeriodNotElapsed();
        uint256 version = proposal.version;
        delete firmwareProposals[meterId];
        _applyFirmware(meterId, version);
        emit FirmwareUpdateEnforced(meterId, version, msg.sender);
    }

    /// @notice Withdraws the pending firmware and report-period proposals of a meter.
    function cancelMeterProposals(uint256 meterId) external onlyOwner {
        _meterOrRevert(meterId);
        delete firmwareProposals[meterId];
        delete intervalProposals[meterId];
        emit MeterProposalsCancelled(meterId);
    }

    /// @notice Sets how often the device sends its consolidated reading (one transaction per period).
    /// @dev The device fetches this value through the Oracle; 0 restores the firmware's compiled default.
    /// @param meterId Meter to configure.
    /// @param intervalSeconds 0, or a period between MIN_REPORT_INTERVAL and MAX_REPORT_INTERVAL.
    ///      Direct changes are allowed only while the meter has no customer; afterwards use proposeMeterReportInterval.
    function setMeterReportInterval(uint256 meterId, uint256 intervalSeconds) external onlyOwner {
        _meterOrRevert(meterId);
        if (customerForMeter[meterId] != address(0)) revert CustomerConsentRequired();
        _checkReportInterval(intervalSeconds);
        _applyReportInterval(meterId, intervalSeconds);
    }

    /// @notice Proposes a new report period to the meter's customer; replaces any earlier interval proposal.
    function proposeMeterReportInterval(uint256 meterId, uint256 intervalSeconds) external onlyOwner {
        _meterOrRevert(meterId);
        if (customerForMeter[meterId] == address(0)) revert CustomerNotAssigned();
        _checkReportInterval(intervalSeconds);
        intervalProposals[meterId] =
            IntervalProposal({intervalSeconds: intervalSeconds, proposedAt: block.timestamp, exists: true});
        emit ReportIntervalProposed(meterId, intervalSeconds);
    }

    /// @notice The meter's customer approves the pending report-period proposal, which takes effect immediately.
    function approveMeterReportInterval(uint256 meterId) external {
        _onlyMeterCustomer(meterId);
        uint256 intervalSeconds = _pendingInterval(meterId).intervalSeconds;
        delete intervalProposals[meterId];
        _applyReportInterval(meterId, intervalSeconds);
        emit ReportIntervalApproved(meterId, intervalSeconds, msg.sender);
    }

    /// @notice The meter's customer refuses the pending report-period proposal.
    function rejectMeterReportInterval(uint256 meterId) external {
        _onlyMeterCustomer(meterId);
        uint256 intervalSeconds = _pendingInterval(meterId).intervalSeconds;
        delete intervalProposals[meterId];
        emit ReportIntervalRejected(meterId, intervalSeconds, msg.sender);
    }

    /// @notice Records the firmware version a device declared to be running.
    /// @dev Self-declared by the device over mTLS and relayed by the Oracle; it is not a hardware attestation.
    ///      A revoked version is still accepted, because recording that it runs is the auditable fact.
    /// @param meterId Meter whose device sent the report.
    /// @param version Registered firmware version (encoded major * 10000 + minor * 100 + patch).
    function reportRunningFirmware(uint256 meterId, uint256 version) external onlyOracle whenNotPaused {
        _meterOrRevert(meterId);
        _firmwareOrRevert(version);
        runningFirmwareVersion[meterId] = version;
        emit RunningFirmwareReported(meterId, version);
    }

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
        // energyWh is a cumulative counter: it may stay equal (no consumption) but never decrease.
        if (energyWh < meter.lastEnergyWh) revert EnergyCounterDecreased();

        // The Oracle verifies device authentication; the contract independently enforces state and hash consistency.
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

    function getMeter(uint256 meterId) external view returns (Meter memory) {
        return _meterOrRevert(meterId);
    }

    function getFirmware(uint256 version) external view returns (Firmware memory) {
        return _firmwareOrRevert(version);
    }

    function getFirmwareProposal(uint256 meterId) external view returns (FirmwareProposal memory) {
        _meterOrRevert(meterId);
        return firmwareProposals[meterId];
    }

    function getIntervalProposal(uint256 meterId) external view returns (IntervalProposal memory) {
        _meterOrRevert(meterId);
        return intervalProposals[meterId];
    }

    function getFirmwareVersions() external view returns (uint256[] memory) {
        return firmwareVersions;
    }

    function getReadingCount(uint256 meterId) external view returns (uint256) {
        _meterOrRevert(meterId);
        return readings[meterId].length;
    }

    function getReading(uint256 meterId, uint256 index) external view returns (Reading memory) {
        _meterOrRevert(meterId);
        return readings[meterId][index];
    }

    function getLatestReading(uint256 meterId) external view returns (Reading memory) {
        _meterOrRevert(meterId);
        uint256 count = readings[meterId].length;
        if (count == 0) revert InvalidMeter();
        return readings[meterId][count - 1];
    }

    function getLastSequence(uint256 meterId) external view returns (uint256) {
        return _meterOrRevert(meterId).lastSequence;
    }

    function getBill(uint256 billId) external view returns (Bill memory) {
        return _billOrRevert(billId);
    }

    function getBillIdsForMeter(uint256 meterId) external view returns (uint256[] memory) {
        _meterOrRevert(meterId);
        return billIdsForMeter[meterId];
    }

    function getBillIdsForCustomer(address customer) external view returns (uint256[] memory) {
        return billIdsForCustomer[customer];
    }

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
        // Keep this ABI encoding order aligned with the Oracle's recordReading transaction.
        return keccak256(
            abi.encode(
                meterId, timestamp, voltageMv, currentMa, activePowerMw, energyWh, powerFactor, sequence, tamperDetected
            )
        );
    }

    function _meterOrRevert(uint256 meterId) internal view returns (Meter storage meter) {
        meter = meters[meterId];
        if (meter.id == 0) revert InvalidMeter();
    }

    function _billOrRevert(uint256 billId) internal view returns (Bill storage bill) {
        bill = bills[billId];
        if (bill.id == 0) revert BillNotFound();
    }

    /// @dev Authorized, different from the active one and never below the active securityVersion.
    function _checkFirmwareChange(Meter storage meter, uint256 version) internal view {
        Firmware storage firmware = _firmwareOrRevert(version);
        if (!firmware.authorized) revert FirmwareNotAuthorized();
        if (meter.firmwareVersion == version) revert FirmwareAlreadyActive();
        if (meter.firmwareVersion != 0 && firmware.securityVersion < firmwares[meter.firmwareVersion].securityVersion) {
            revert SecurityVersionRegression();
        }
    }

    /// @dev Re-validates at application time: the version may have been revoked after it was proposed.
    function _applyFirmware(uint256 meterId, uint256 version) internal {
        _checkFirmwareChange(meters[meterId], version);
        // This on-chain floor records policy; it does not enforce bootloader or OTA verification on the device.
        meters[meterId].firmwareVersion = version;
        emit MeterFirmwareUpdated(meterId, version);
    }

    function _checkReportInterval(uint256 intervalSeconds) internal pure {
        if (intervalSeconds != 0 && (intervalSeconds < MIN_REPORT_INTERVAL || intervalSeconds > MAX_REPORT_INTERVAL)) {
            revert ReportIntervalInvalid();
        }
    }

    function _applyReportInterval(uint256 meterId, uint256 intervalSeconds) internal {
        reportIntervalSeconds[meterId] = intervalSeconds;
        emit MeterReportIntervalUpdated(meterId, intervalSeconds);
    }

    function _onlyMeterCustomer(uint256 meterId) internal view {
        _meterOrRevert(meterId);
        if (msg.sender != customerForMeter[meterId] || msg.sender == address(0)) revert NotMeterCustomer();
    }

    function _pendingFirmware(uint256 meterId) internal view returns (FirmwareProposal storage proposal) {
        proposal = firmwareProposals[meterId];
        if (proposal.version == 0) revert NoPendingProposal();
    }

    function _pendingInterval(uint256 meterId) internal view returns (IntervalProposal storage proposal) {
        proposal = intervalProposals[meterId];
        if (!proposal.exists) revert NoPendingProposal();
    }

    function _firmwareOrRevert(uint256 version) internal view returns (Firmware storage firmware) {
        firmware = firmwares[version];
        if (firmware.registeredAt == 0) revert FirmwareNotFound();
    }
}
