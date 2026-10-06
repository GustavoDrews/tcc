// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.13;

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

    struct Meter {
        uint256 id;
        bytes32 deviceId;
        bytes32 deviceIdentity;
        bytes32 publicKey;
        bool active;
        uint256 registeredAt;
        uint256 firmwareVersion;
        bool tamperDetected;
        uint256 lastSequence;
        uint256 lastTimestamp;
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

    address public immutable owner;
    bool public paused;
    uint256 public nextMeterId = 1;

    mapping(address => bool) public authorizedOracles;
    mapping(uint256 => Meter) private meters;
    mapping(bytes32 => uint256) public meterForDeviceId;
    mapping(bytes32 => uint256) public meterForPublicKey;
    mapping(uint256 => Firmware) private firmwares;
    mapping(uint256 => Reading[]) private readings;
    uint256[] private firmwareVersions;

    event MeterRegistered(
        uint256 indexed meterId,
        bytes32 indexed deviceId,
        bytes32 deviceIdentity
    );
    event MeterActivated(uint256 indexed meterId);
    event MeterDeactivated(uint256 indexed meterId);
    event DeviceIdentityUpdated(
        uint256 indexed meterId,
        bytes32 deviceIdentity
    );
    event DeviceProvisioned(
        uint256 indexed meterId,
        bytes32 indexed deviceId,
        bytes32 publicKey
    );
    event OracleAuthorized(address indexed oracle);
    event OracleRevoked(address indexed oracle);
    event FirmwareRegistered(
        uint256 indexed version,
        bytes32 indexed firmwareHash,
        uint256 securityVersion
    );
    event FirmwareAuthorized(uint256 indexed version);
    event FirmwareRevoked(uint256 indexed version);
    event MeterFirmwareUpdated(
        uint256 indexed meterId,
        uint256 indexed version
    );
    event ReadingRecorded(
        uint256 indexed meterId,
        uint256 indexed sequence,
        uint256 timestamp,
        bytes32 dataHash,
        bool tamperDetected
    );
    event TamperDetected(uint256 indexed meterId, uint256 timestamp);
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

    function registerMeter(
        bytes32 deviceId,
        bytes32 deviceIdentity
    ) external onlyOwner returns (uint256 meterId) {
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
            lastTimestamp: 0
        });

        emit MeterRegistered(meterId, deviceId, deviceIdentity);
    }

    function provisionDevice(
        uint256 meterId,
        bytes32 publicKey
    ) external onlyOracle whenNotPaused {
        Meter storage meter = _meterOrRevert(meterId);
        if (!meter.active) revert MeterInactive();
        if (publicKey == bytes32(0)) revert ZeroValue();
        if (meter.publicKey != bytes32(0)) revert DeviceAlreadyProvisioned();
        if (meterForPublicKey[publicKey] != 0)
            revert PublicKeyAlreadyRegistered();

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

    function setDeviceIdentity(
        uint256 meterId,
        bytes32 deviceIdentity
    ) external onlyOwner {
        if (deviceIdentity == bytes32(0)) revert ZeroValue();
        Meter storage meter = _meterOrRevert(meterId);
        meter.deviceIdentity = deviceIdentity;
        emit DeviceIdentityUpdated(meterId, deviceIdentity);
    }

    function registerFirmware(
        uint256 version,
        bytes32 firmwareHash,
        uint256 securityVersion
    ) external onlyOwner {
        if (
            version == 0 || firmwareHash == bytes32(0) || securityVersion == 0
        ) {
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

    function setMeterFirmware(
        uint256 meterId,
        uint256 version
    ) external onlyOwner {
        Meter storage meter = _meterOrRevert(meterId);
        Firmware storage firmware = _firmwareOrRevert(version);
        if (!firmware.authorized) revert FirmwareNotAuthorized();
        if (
            meter.firmwareVersion != 0 &&
            firmware.securityVersion <
            firmwares[meter.firmwareVersion].securityVersion
        ) {
            revert SecurityVersionRegression();
        }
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
        if (
            meter.firmwareVersion == 0 ||
            !firmwares[meter.firmwareVersion].authorized
        ) {
            revert FirmwareNotAuthorized();
        }
        if (sequence <= meter.lastSequence) revert SequenceNotIncreasing();
        if (
            timestamp == 0 ||
            timestamp > block.timestamp + MAX_FUTURE_TIMESTAMP_SKEW ||
            timestamp <= meter.lastTimestamp
        ) {
            revert TimestampInvalid();
        }
        if (powerFactor > 1000) revert PowerFactorInvalid();
        if (meter.tamperDetected && !tamperDetected) {
            revert TamperAlreadyDetected();
        }

        bytes32 expectedHash = keccak256(
            abi.encode(
                meterId,
                timestamp,
                voltageMv,
                currentMa,
                activePowerMw,
                energyWh,
                powerFactor,
                sequence,
                tamperDetected
            )
        );
        if (dataHash != expectedHash) revert DataHashMismatch();

        meter.lastSequence = sequence;
        meter.lastTimestamp = timestamp;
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

        emit ReadingRecorded(
            meterId,
            sequence,
            timestamp,
            dataHash,
            tamperDetected
        );
    }

    function getMeter(uint256 meterId) external view returns (Meter memory) {
        return _meterOrRevert(meterId);
    }

    function getFirmware(
        uint256 version
    ) external view returns (Firmware memory) {
        return _firmwareOrRevert(version);
    }

    function getFirmwareVersions() external view returns (uint256[] memory) {
        return firmwareVersions;
    }

    function getReadingCount(uint256 meterId) external view returns (uint256) {
        _meterOrRevert(meterId);
        return readings[meterId].length;
    }

    function getReading(
        uint256 meterId,
        uint256 index
    ) external view returns (Reading memory) {
        _meterOrRevert(meterId);
        return readings[meterId][index];
    }

    function getLatestReading(
        uint256 meterId
    ) external view returns (Reading memory) {
        _meterOrRevert(meterId);
        uint256 count = readings[meterId].length;
        if (count == 0) revert InvalidMeter();
        return readings[meterId][count - 1];
    }

    function getLastSequence(uint256 meterId) external view returns (uint256) {
        return _meterOrRevert(meterId).lastSequence;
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
        return
            keccak256(
                abi.encode(
                    meterId,
                    timestamp,
                    voltageMv,
                    currentMa,
                    activePowerMw,
                    energyWh,
                    powerFactor,
                    sequence,
                    tamperDetected
                )
            );
    }

    function _meterOrRevert(
        uint256 meterId
    ) internal view returns (Meter storage meter) {
        meter = meters[meterId];
        if (meter.id == 0) revert InvalidMeter();
    }

    function _firmwareOrRevert(
        uint256 version
    ) internal view returns (Firmware storage firmware) {
        firmware = firmwares[version];
        if (firmware.registeredAt == 0) revert FirmwareNotFound();
    }
}
