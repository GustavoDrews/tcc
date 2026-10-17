// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.13;

/// @title EnergyRegistry
/// @notice Stores auditable meter readings, firmware metadata, customer bills, and access state.
/// @dev Device signatures and physical measurement trust are verified outside the contract by the Oracle.
contract EnergyRegistry {
    uint256 public constant MAX_FUTURE_TIMESTAMP_SKEW = 5 minutes;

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

    function registerFirmware(uint256 version, bytes32 firmwareHash, uint256 securityVersion) external onlyOwner {
        if (version == 0 || firmwareHash == bytes32(0) || securityVersion == 0) {
            revert ZeroValue();
        }
        if (firmwares[version].registeredAt != 0) {
            revert FirmwareAlreadyRegistered();
        }

        firmwares[version] = Firmware({
            version: version,
            firmwareHash: firmwareHash,
            securityVersion: securityVersion,
            registeredAt: block.timestamp,
            authorized: false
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

    function setMeterFirmware(uint256 meterId, uint256 version) external onlyOwner {
        Meter storage meter = _meterOrRevert(meterId);
        Firmware storage firmware = _firmwareOrRevert(version);
        if (!firmware.authorized) revert FirmwareNotAuthorized();
        if (meter.firmwareVersion != 0 && firmware.securityVersion < firmwares[meter.firmwareVersion].securityVersion) {
            revert SecurityVersionRegression();
        }
        // This on-chain floor records policy; it does not enforce bootloader or OTA verification on the device.
        meter.firmwareVersion = version;
        emit MeterFirmwareUpdated(meterId, version);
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

    function _firmwareOrRevert(uint256 version) internal view returns (Firmware storage firmware) {
        firmware = firmwares[version];
        if (firmware.registeredAt == 0) revert FirmwareNotFound();
    }
}
