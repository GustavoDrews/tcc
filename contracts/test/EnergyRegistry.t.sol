// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.13;

import {Test} from "forge-std/Test.sol";
import {EnergyRegistry} from "../src/EnergyRegistry.sol";

contract EnergyRegistryTest is Test {
    event MeterRegistered(
        uint256 indexed meterId,
        bytes32 indexed deviceId,
        bytes32 deviceIdentity
    );
    event DeviceIdentityUpdated(
        uint256 indexed meterId,
        bytes32 deviceIdentity
    );
    event DeviceProvisioned(
        uint256 indexed meterId,
        bytes32 indexed deviceId,
        bytes32 publicKey
    );
    event FirmwareRevoked(uint256 indexed version);

    EnergyRegistry private registry;
    address private oracle = address(0xBEEF);
    address private stranger = address(0xCAFE);
    uint256 private meterId;

    function setUp() public {
        registry = new EnergyRegistry();
        registry.authorizeOracle(oracle);
        meterId = registry.registerMeter(
            bytes32("ESP-001"),
            bytes32("identity-001")
        );
        registry.registerFirmware(1, bytes32("firmware-1"), 1);
        registry.authorizeFirmware(1);
        registry.setMeterFirmware(meterId, 1);
        vm.warp(1_000_000);
    }

    function test_RegisterMeterAndFirmware() public view {
        EnergyRegistry.Meter memory meter = registry.getMeter(meterId);
        EnergyRegistry.Firmware memory firmware = registry.getFirmware(1);

        assertTrue(meter.active);
        assertEq(meter.deviceId, bytes32("ESP-001"));
        assertEq(meter.publicKey, bytes32(0));
        assertEq(meter.firmwareVersion, 1);
        assertTrue(firmware.authorized);
        assertEq(firmware.firmwareHash, bytes32("firmware-1"));
    }

    function test_AdminAndOraclePermissions() public {
        vm.prank(stranger);
        vm.expectRevert(EnergyRegistry.NotOwner.selector);
        registry.authorizeOracle(stranger);

        vm.prank(stranger);
        vm.expectRevert(EnergyRegistry.OracleNotAuthorized.selector);
        registry.provisionDevice(meterId, bytes32("public-key-1"));

        vm.prank(stranger);
        vm.expectRevert(EnergyRegistry.OracleNotAuthorized.selector);
        registry.recordReading(
            meterId,
            block.timestamp,
            220000,
            1000,
            220000000,
            10,
            1000,
            1,
            false,
            bytes32(0)
        );

        registry.revokeOracle(oracle);
        vm.prank(oracle);
        vm.expectRevert(EnergyRegistry.OracleNotAuthorized.selector);
        registry.recordReading(
            meterId,
            block.timestamp + 1,
            220000,
            1000,
            220000000,
            10,
            1000,
            1,
            false,
            bytes32(0)
        );
    }

    function test_OracleCanProvisionMeterOnce() public {
        bytes32 publicKey = bytes32("public-key-1");
        vm.expectEmit(true, true, false, true);
        emit DeviceProvisioned(meterId, bytes32("ESP-001"), publicKey);

        vm.prank(oracle);
        registry.provisionDevice(meterId, publicKey);

        EnergyRegistry.Meter memory meter = registry.getMeter(meterId);
        assertEq(meter.deviceId, bytes32("ESP-001"));
        assertEq(meter.publicKey, publicKey);
        assertEq(registry.meterForDeviceId(bytes32("ESP-001")), meterId);
        assertEq(registry.meterForPublicKey(publicKey), meterId);
    }

    function test_ProvisioningRejectsKeyReplacementAndDuplicateKey() public {
        bytes32 publicKey = bytes32("public-key-1");
        vm.prank(oracle);
        registry.provisionDevice(meterId, publicKey);

        vm.prank(oracle);
        vm.expectRevert(EnergyRegistry.DeviceAlreadyProvisioned.selector);
        registry.provisionDevice(meterId, bytes32("public-key-2"));

        uint256 secondMeterId = registry.registerMeter(
            bytes32("ESP-002"),
            bytes32("identity-002")
        );
        vm.prank(oracle);
        vm.expectRevert(EnergyRegistry.PublicKeyAlreadyRegistered.selector);
        registry.provisionDevice(secondMeterId, publicKey);
    }

    function test_RegistrationAndProvisioningRejectConflicts() public {
        vm.expectRevert(EnergyRegistry.DeviceAlreadyRegistered.selector);
        registry.registerMeter(bytes32("ESP-001"), bytes32("identity-002"));

        uint256 secondMeterId = registry.registerMeter(
            bytes32("ESP-002"),
            bytes32("identity-002")
        );
        registry.deactivateMeter(secondMeterId);
        vm.prank(oracle);
        vm.expectRevert(EnergyRegistry.MeterInactive.selector);
        registry.provisionDevice(secondMeterId, bytes32("public-key-2"));

        vm.prank(oracle);
        vm.expectRevert(EnergyRegistry.ZeroValue.selector);
        registry.provisionDevice(meterId, bytes32(0));

        vm.prank(oracle);
        vm.expectRevert(EnergyRegistry.InvalidMeter.selector);
        registry.provisionDevice(999, bytes32("public-key-3"));
    }

    function test_RecordReadingAndCanonicalHash() public {
        uint256 timestamp = block.timestamp;
        bytes32 dataHash = registry.computeDataHash(
            meterId,
            timestamp,
            220400,
            2310,
            498200000,
            15432,
            979,
            1,
            false
        );

        vm.prank(oracle);
        registry.recordReading(
            meterId,
            timestamp,
            220400,
            2310,
            498200000,
            15432,
            979,
            1,
            false,
            dataHash
        );

        EnergyRegistry.Reading memory reading = registry.getLatestReading(
            meterId
        );
        assertEq(reading.dataHash, dataHash);
        assertEq(reading.sequence, 1);
        assertEq(registry.getLastSequence(meterId), 1);
        assertEq(registry.getReadingCount(meterId), 1);
    }

    function test_ReplayAndHashMismatchAreRejected() public {
        uint256 timestamp = block.timestamp;
        bytes32 dataHash = registry.computeDataHash(
            meterId,
            timestamp,
            220000,
            1000,
            220000000,
            10,
            1000,
            1,
            false
        );

        vm.startPrank(oracle);
        registry.recordReading(
            meterId,
            timestamp,
            220000,
            1000,
            220000000,
            10,
            1000,
            1,
            false,
            dataHash
        );

        vm.expectRevert(EnergyRegistry.SequenceNotIncreasing.selector);
        registry.recordReading(
            meterId,
            timestamp + 1,
            220000,
            1000,
            220000000,
            10,
            1000,
            1,
            false,
            dataHash
        );

        vm.expectRevert(EnergyRegistry.DataHashMismatch.selector);
        registry.recordReading(
            meterId,
            timestamp + 1,
            220000,
            1000,
            220000000,
            10,
            1000,
            2,
            false,
            dataHash
        );
        vm.stopPrank();
    }

    function test_InactiveMeterAndInvalidTimestampAreRejected() public {
        registry.deactivateMeter(meterId);
        vm.prank(oracle);
        vm.expectRevert(EnergyRegistry.MeterInactive.selector);
        registry.recordReading(
            meterId,
            block.timestamp,
            1,
            1,
            1,
            1,
            1,
            1,
            false,
            bytes32(0)
        );

        registry.activateMeter(meterId);
        uint256 timestamp = block.timestamp +
            registry.MAX_FUTURE_TIMESTAMP_SKEW() +
            1;
        bytes32 hash = registry.computeDataHash(
            meterId,
            timestamp,
            1,
            1,
            1,
            1,
            1,
            1,
            false
        );
        vm.prank(oracle);
        vm.expectRevert(EnergyRegistry.TimestampInvalid.selector);
        registry.recordReading(
            meterId,
            timestamp,
            1,
            1,
            1,
            1,
            1,
            1,
            false,
            hash
        );
    }

    function test_TamperIsLatchedAndEmitsState() public {
        uint256 timestamp = block.timestamp;
        bytes32 hash = registry.computeDataHash(
            meterId,
            timestamp,
            1,
            1,
            1,
            1,
            1,
            1,
            true
        );

        vm.prank(oracle);
        registry.recordReading(
            meterId,
            timestamp,
            1,
            1,
            1,
            1,
            1,
            1,
            true,
            hash
        );
        assertTrue(registry.getMeter(meterId).tamperDetected);

        timestamp += 1;
        hash = registry.computeDataHash(
            meterId,
            timestamp,
            1,
            1,
            1,
            1,
            1,
            2,
            false
        );
        vm.prank(oracle);
        vm.expectRevert(EnergyRegistry.TamperAlreadyDetected.selector);
        registry.recordReading(
            meterId,
            timestamp,
            1,
            1,
            1,
            1,
            1,
            2,
            false,
            hash
        );
    }

    function test_FirmwareSecurityVersionCannotRegress() public {
        registry.registerFirmware(2, bytes32("firmware-2"), 2);
        registry.authorizeFirmware(2);
        registry.setMeterFirmware(meterId, 2);
        registry.registerFirmware(3, bytes32("firmware-3"), 1);
        registry.authorizeFirmware(3);

        vm.expectRevert(EnergyRegistry.SecurityVersionRegression.selector);
        registry.setMeterFirmware(meterId, 3);
    }

    function test_PauseBlocksReadings() public {
        registry.pause();
        bytes32 hash = registry.computeDataHash(
            meterId,
            block.timestamp,
            1,
            1,
            1,
            1,
            1,
            1,
            false
        );

        vm.prank(oracle);
        vm.expectRevert(EnergyRegistry.ContractPaused.selector);
        registry.recordReading(
            meterId,
            block.timestamp,
            1,
            1,
            1,
            1,
            1,
            1,
            false,
            hash
        );

        registry.unpause();
        vm.prank(oracle);
        registry.recordReading(
            meterId,
            block.timestamp,
            1,
            1,
            1,
            1,
            1,
            1,
            false,
            hash
        );
    }

    function test_AdminInputValidationAndUnknownEntities() public {
        vm.expectRevert(EnergyRegistry.ZeroAddress.selector);
        registry.authorizeOracle(address(0));

        vm.expectRevert(EnergyRegistry.ZeroAddress.selector);
        registry.revokeOracle(address(0));

        vm.expectRevert(EnergyRegistry.ZeroValue.selector);
        registry.registerMeter(bytes32(0), bytes32("identity"));

        vm.expectRevert(EnergyRegistry.InvalidMeter.selector);
        registry.activateMeter(999);

        vm.expectRevert(EnergyRegistry.FirmwareNotFound.selector);
        registry.authorizeFirmware(999);

        vm.expectRevert(EnergyRegistry.FirmwareAlreadyRegistered.selector);
        registry.registerFirmware(1, bytes32("different"), 1);
    }

    function test_FirmwareLifecycleAndQueries() public {
        uint256[] memory versions = registry.getFirmwareVersions();
        assertEq(versions.length, 1);
        assertEq(versions[0], 1);

        vm.expectEmit(true, false, false, true);
        emit FirmwareRevoked(1);
        registry.revokeFirmware(1);
        assertFalse(registry.getFirmware(1).authorized);

        vm.expectRevert(EnergyRegistry.FirmwareAlreadyRevoked.selector);
        registry.revokeFirmware(1);

        vm.prank(oracle);
        vm.expectRevert(EnergyRegistry.FirmwareNotAuthorized.selector);
        registry.recordReading(
            meterId,
            block.timestamp,
            1,
            1,
            1,
            1,
            1,
            1,
            false,
            bytes32(0)
        );
    }

    function test_RecordReadingValidationBoundaries() public {
        vm.startPrank(oracle);

        vm.expectRevert(EnergyRegistry.TimestampInvalid.selector);
        registry.recordReading(meterId, 0, 1, 1, 1, 1, 1, 1, false, bytes32(0));

        vm.expectRevert(EnergyRegistry.PowerFactorInvalid.selector);
        registry.recordReading(
            meterId,
            block.timestamp,
            1,
            1,
            1,
            1,
            1001,
            1,
            false,
            bytes32(0)
        );

        uint256 timestamp = block.timestamp;
        bytes32 hash = registry.computeDataHash(
            meterId,
            timestamp,
            1,
            1,
            1,
            1,
            1000,
            1,
            false
        );
        registry.recordReading(
            meterId,
            timestamp,
            1,
            1,
            1,
            1,
            1000,
            1,
            false,
            hash
        );

        hash = registry.computeDataHash(
            meterId,
            timestamp,
            1,
            1,
            1,
            1,
            1000,
            2,
            false
        );
        vm.expectRevert(EnergyRegistry.TimestampInvalid.selector);
        registry.recordReading(
            meterId,
            timestamp,
            1,
            1,
            1,
            1,
            1000,
            2,
            false,
            hash
        );
        vm.stopPrank();
    }

    function test_QueriesAndMeterLifecycle() public {
        vm.expectEmit(true, true, true, true);
        emit MeterRegistered(2, bytes32("ESP-002"), bytes32("identity-002"));
        uint256 secondMeterId = registry.registerMeter(
            bytes32("ESP-002"),
            bytes32("identity-002")
        );

        vm.expectEmit(true, false, false, true);
        emit DeviceIdentityUpdated(secondMeterId, bytes32("identity-002b"));
        registry.setDeviceIdentity(secondMeterId, bytes32("identity-002b"));
        assertEq(
            registry.getMeter(secondMeterId).deviceIdentity,
            bytes32("identity-002b")
        );

        registry.deactivateMeter(secondMeterId);
        assertFalse(registry.getMeter(secondMeterId).active);
        registry.activateMeter(secondMeterId);
        assertTrue(registry.getMeter(secondMeterId).active);

        uint256 timestamp = block.timestamp;
        bytes32 hash = registry.computeDataHash(
            meterId,
            timestamp,
            1,
            2,
            3,
            4,
            5,
            1,
            false
        );
        vm.prank(oracle);
        registry.recordReading(
            meterId,
            timestamp,
            1,
            2,
            3,
            4,
            5,
            1,
            false,
            hash
        );

        EnergyRegistry.Reading memory reading = registry.getReading(meterId, 0);
        assertEq(reading.timestamp, timestamp);
        assertEq(reading.currentMa, 2);
        assertEq(reading.dataHash, hash);
        assertEq(registry.getReadingCount(meterId), 1);
    }
}
