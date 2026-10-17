// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.13;

import {Test} from "forge-std/Test.sol";
import {EnergyRegistry} from "../src/EnergyRegistry.sol";

contract EnergyRegistryTest is Test {
    event MeterRegistered(uint256 indexed meterId, bytes32 indexed deviceId, bytes32 deviceIdentity);
    event DeviceIdentityUpdated(uint256 indexed meterId, bytes32 deviceIdentity);
    event DeviceProvisioned(uint256 indexed meterId, bytes32 indexed deviceId, bytes32 publicKey);
    event FirmwareRevoked(uint256 indexed version);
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
    event EnergySummaryRecorded(
        uint256 indexed meterId,
        uint256 indexed sequence,
        uint256 previousEnergyWh,
        uint256 energyWh,
        uint256 consumptionWh,
        bool tamperDetected
    );
    event TamperDetected(uint256 indexed meterId, uint256 timestamp);

    EnergyRegistry private registry;
    address private oracle = address(0xBEEF);
    address private stranger = address(0xCAFE);
    address private customer = address(0xD00D);
    uint256 private meterId;
    uint256 private constant TARIFF_WEI_PER_WH = 1e12;

    receive() external payable {}

    function setUp() public {
        registry = new EnergyRegistry();
        registry.authorizeOracle(oracle);
        meterId = registry.registerMeter(bytes32("ESP-001"), bytes32("identity-001"));
        registry.registerFirmware(1, bytes32("firmware-1"), 1);
        registry.authorizeFirmware(1);
        registry.setMeterFirmware(meterId, 1);
        vm.warp(1_000_000);
    }

    function _recordReading(uint256 energyWh, uint256 timestamp) private {
        _recordReadingWithTamper(energyWh, timestamp, false);
    }

    function _recordReadingWithTamper(uint256 energyWh, uint256 timestamp, bool tamper) private {
        uint256 sequence = registry.getReadingCount(meterId) + 1;
        bytes32 dataHash =
            registry.computeDataHash(meterId, timestamp, 220000, 1000, 220000000, energyWh, 1000, sequence, tamper);
        vm.prank(oracle);
        registry.recordReading(meterId, timestamp, 220000, 1000, 220000000, energyWh, 1000, sequence, tamper, dataHash);
    }

    function _prepareBill() private returns (uint256 dueDate) {
        registry.setMeterCustomer(meterId, customer);
        registry.setTariff(TARIFF_WEI_PER_WH);
        _recordReading(100, block.timestamp + 1);
        _recordReading(160, block.timestamp + 2);
        dueDate = block.timestamp + 1 days;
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
        registry.recordReading(meterId, block.timestamp, 220000, 1000, 220000000, 10, 1000, 1, false, bytes32(0));

        registry.revokeOracle(oracle);
        vm.prank(oracle);
        vm.expectRevert(EnergyRegistry.OracleNotAuthorized.selector);
        registry.recordReading(meterId, block.timestamp + 1, 220000, 1000, 220000000, 10, 1000, 1, false, bytes32(0));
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

        uint256 secondMeterId = registry.registerMeter(bytes32("ESP-002"), bytes32("identity-002"));
        vm.prank(oracle);
        vm.expectRevert(EnergyRegistry.PublicKeyAlreadyRegistered.selector);
        registry.provisionDevice(secondMeterId, publicKey);
    }

    function test_RegistrationAndProvisioningRejectConflicts() public {
        vm.expectRevert(EnergyRegistry.DeviceAlreadyRegistered.selector);
        registry.registerMeter(bytes32("ESP-001"), bytes32("identity-002"));

        uint256 secondMeterId = registry.registerMeter(bytes32("ESP-002"), bytes32("identity-002"));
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
        bytes32 dataHash = registry.computeDataHash(meterId, timestamp, 220400, 2310, 498200000, 15432, 979, 1, false);

        vm.prank(oracle);
        registry.recordReading(meterId, timestamp, 220400, 2310, 498200000, 15432, 979, 1, false, dataHash);

        EnergyRegistry.Reading memory reading = registry.getLatestReading(meterId);
        assertEq(reading.dataHash, dataHash);
        assertEq(reading.sequence, 1);
        assertEq(registry.getLastSequence(meterId), 1);
        assertEq(registry.getReadingCount(meterId), 1);
    }

    function test_ReplayAndHashMismatchAreRejected() public {
        uint256 timestamp = block.timestamp;
        bytes32 dataHash = registry.computeDataHash(meterId, timestamp, 220000, 1000, 220000000, 10, 1000, 1, false);

        vm.startPrank(oracle);
        registry.recordReading(meterId, timestamp, 220000, 1000, 220000000, 10, 1000, 1, false, dataHash);

        vm.expectRevert(EnergyRegistry.SequenceNotIncreasing.selector);
        registry.recordReading(meterId, timestamp + 1, 220000, 1000, 220000000, 10, 1000, 1, false, dataHash);

        vm.expectRevert(EnergyRegistry.DataHashMismatch.selector);
        registry.recordReading(meterId, timestamp + 1, 220000, 1000, 220000000, 10, 1000, 2, false, dataHash);
        vm.stopPrank();
    }

    function test_InactiveMeterAndInvalidTimestampAreRejected() public {
        registry.deactivateMeter(meterId);
        vm.prank(oracle);
        vm.expectRevert(EnergyRegistry.MeterInactive.selector);
        registry.recordReading(meterId, block.timestamp, 1, 1, 1, 1, 1, 1, false, bytes32(0));

        registry.activateMeter(meterId);
        uint256 timestamp = block.timestamp + registry.MAX_FUTURE_TIMESTAMP_SKEW() + 1;
        bytes32 hash = registry.computeDataHash(meterId, timestamp, 1, 1, 1, 1, 1, 1, false);
        vm.prank(oracle);
        vm.expectRevert(EnergyRegistry.TimestampInvalid.selector);
        registry.recordReading(meterId, timestamp, 1, 1, 1, 1, 1, 1, false, hash);
    }

    function test_TamperIsLatchedAndEmitsState() public {
        uint256 timestamp = block.timestamp;
        bytes32 hash = registry.computeDataHash(meterId, timestamp, 1, 1, 1, 1, 1, 1, true);

        vm.prank(oracle);
        registry.recordReading(meterId, timestamp, 1, 1, 1, 1, 1, 1, true, hash);
        assertTrue(registry.getMeter(meterId).tamperDetected);

        timestamp += 1;
        hash = registry.computeDataHash(meterId, timestamp, 1, 1, 1, 1, 1, 2, false);
        vm.prank(oracle);
        vm.expectRevert(EnergyRegistry.TamperAlreadyDetected.selector);
        registry.recordReading(meterId, timestamp, 1, 1, 1, 1, 1, 2, false, hash);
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
        bytes32 hash = registry.computeDataHash(meterId, block.timestamp, 1, 1, 1, 1, 1, 1, false);

        vm.prank(oracle);
        vm.expectRevert(EnergyRegistry.ContractPaused.selector);
        registry.recordReading(meterId, block.timestamp, 1, 1, 1, 1, 1, 1, false, hash);

        registry.unpause();
        vm.prank(oracle);
        registry.recordReading(meterId, block.timestamp, 1, 1, 1, 1, 1, 1, false, hash);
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
        registry.recordReading(meterId, block.timestamp, 1, 1, 1, 1, 1, 1, false, bytes32(0));
    }

    function test_RecordReadingValidationBoundaries() public {
        vm.startPrank(oracle);

        vm.expectRevert(EnergyRegistry.TimestampInvalid.selector);
        registry.recordReading(meterId, 0, 1, 1, 1, 1, 1, 1, false, bytes32(0));

        vm.expectRevert(EnergyRegistry.PowerFactorInvalid.selector);
        registry.recordReading(meterId, block.timestamp, 1, 1, 1, 1, 1001, 1, false, bytes32(0));

        uint256 timestamp = block.timestamp;
        bytes32 hash = registry.computeDataHash(meterId, timestamp, 1, 1, 1, 1, 1000, 1, false);
        registry.recordReading(meterId, timestamp, 1, 1, 1, 1, 1000, 1, false, hash);

        hash = registry.computeDataHash(meterId, timestamp, 1, 1, 1, 1, 1000, 2, false);
        vm.expectRevert(EnergyRegistry.TimestampInvalid.selector);
        registry.recordReading(meterId, timestamp, 1, 1, 1, 1, 1000, 2, false, hash);
        vm.stopPrank();
    }

    function test_QueriesAndMeterLifecycle() public {
        vm.expectEmit(true, true, true, true);
        emit MeterRegistered(2, bytes32("ESP-002"), bytes32("identity-002"));
        uint256 secondMeterId = registry.registerMeter(bytes32("ESP-002"), bytes32("identity-002"));

        vm.expectEmit(true, false, false, true);
        emit DeviceIdentityUpdated(secondMeterId, bytes32("identity-002b"));
        registry.setDeviceIdentity(secondMeterId, bytes32("identity-002b"));
        assertEq(registry.getMeter(secondMeterId).deviceIdentity, bytes32("identity-002b"));

        registry.deactivateMeter(secondMeterId);
        assertFalse(registry.getMeter(secondMeterId).active);
        registry.activateMeter(secondMeterId);
        assertTrue(registry.getMeter(secondMeterId).active);

        uint256 timestamp = block.timestamp;
        bytes32 hash = registry.computeDataHash(meterId, timestamp, 1, 2, 3, 4, 5, 1, false);
        vm.prank(oracle);
        registry.recordReading(meterId, timestamp, 1, 2, 3, 4, 5, 1, false, hash);

        EnergyRegistry.Reading memory reading = registry.getReading(meterId, 0);
        assertEq(reading.timestamp, timestamp);
        assertEq(reading.currentMa, 2);
        assertEq(reading.dataHash, hash);
        assertEq(registry.getReadingCount(meterId), 1);
    }

    function test_AssociateCustomerSetTariffAndCreateBill() public {
        uint256 dueDate = _prepareBill();
        vm.expectEmit(true, true, true, true);
        emit CustomerAssigned(meterId, customer);
        registry.setMeterCustomer(meterId, customer);

        vm.expectEmit(false, false, false, true);
        emit TariffUpdated(TARIFF_WEI_PER_WH);
        registry.setTariff(TARIFF_WEI_PER_WH);

        uint256 amountWei = 60 * TARIFF_WEI_PER_WH;
        vm.expectEmit(true, true, true, true);
        emit BillCreated(
            1, meterId, customer, block.timestamp + 1, block.timestamp + 2, 60, TARIFF_WEI_PER_WH, amountWei, dueDate
        );
        uint256 billId = registry.createBill(meterId, 0, 1, dueDate);

        EnergyRegistry.Bill memory bill = registry.getBill(billId);
        assertEq(bill.id, 1);
        assertEq(bill.meterId, meterId);
        assertEq(bill.customer, customer);
        assertEq(bill.periodStart, block.timestamp + 1);
        assertEq(bill.periodEnd, block.timestamp + 2);
        assertEq(bill.startReadingIndex, 0);
        assertEq(bill.endReadingIndex, 1);
        assertEq(bill.consumptionWh, 60);
        assertEq(bill.tariffWeiPerWh, TARIFF_WEI_PER_WH);
        assertEq(bill.amountWei, amountWei);
        assertEq(bill.dueDate, dueDate);
        assertFalse(bill.paid);
        assertEq(bill.paidAt, 0);
        assertEq(registry.getBillIdsForMeter(meterId).length, 1);
        assertEq(registry.getBillIdsForCustomer(customer).length, 1);

        registry.setTariff(TARIFF_WEI_PER_WH * 2);
        assertEq(registry.getBill(billId).tariffWeiPerWh, TARIFF_WEI_PER_WH);
        assertEq(registry.getBill(billId).amountWei, amountWei);
    }

    function test_BillingAdministrationRequiresOwner() public {
        vm.prank(stranger);
        vm.expectRevert(EnergyRegistry.NotOwner.selector);
        registry.setMeterCustomer(meterId, customer);

        vm.prank(stranger);
        vm.expectRevert(EnergyRegistry.NotOwner.selector);
        registry.setTariff(TARIFF_WEI_PER_WH);

        vm.prank(stranger);
        vm.expectRevert(EnergyRegistry.NotOwner.selector);
        registry.createBill(meterId, 0, 1, block.timestamp + 1 days);
    }

    function test_BillingRejectsMissingInputsInvalidPeriodsAndDuplicates() public {
        _recordReading(100, block.timestamp + 1);
        _recordReading(160, block.timestamp + 2);
        uint256 dueDate = block.timestamp + 1 days;

        vm.expectRevert(EnergyRegistry.CustomerNotAssigned.selector);
        registry.createBill(meterId, 0, 1, dueDate);

        registry.setMeterCustomer(meterId, customer);
        vm.expectRevert(EnergyRegistry.TariffNotSet.selector);
        registry.createBill(meterId, 0, 1, dueDate);

        registry.setTariff(TARIFF_WEI_PER_WH);
        vm.expectRevert(EnergyRegistry.InvalidBillPeriod.selector);
        registry.createBill(meterId, 1, 1, dueDate);

        vm.expectRevert(EnergyRegistry.InvalidBillPeriod.selector);
        registry.createBill(meterId, 0, 2, dueDate);

        vm.expectRevert(EnergyRegistry.InvalidDueDate.selector);
        registry.createBill(meterId, 0, 1, block.timestamp);

        registry.createBill(meterId, 0, 1, dueDate);
        vm.expectRevert(EnergyRegistry.BillAlreadyExists.selector);
        registry.createBill(meterId, 0, 1, dueDate);

        vm.expectRevert(EnergyRegistry.BillNotFound.selector);
        registry.getBill(999);
    }

    function test_BillingRejectsDecreasingAndZeroConsumption() public {
        registry.setMeterCustomer(meterId, customer);
        registry.setTariff(TARIFF_WEI_PER_WH);
        _recordReading(160, block.timestamp + 1);
        // A decreasing counter is now rejected when recorded, so it can never reach billing.
        uint256 sequence = 2;
        uint256 timestamp = block.timestamp + 2;
        bytes32 hash = registry.computeDataHash(meterId, timestamp, 220000, 1000, 220000000, 100, 1000, sequence, false);
        vm.prank(oracle);
        vm.expectRevert(EnergyRegistry.EnergyCounterDecreased.selector);
        registry.recordReading(meterId, timestamp, 220000, 1000, 220000000, 100, 1000, sequence, false, hash);
        assertEq(registry.getReadingCount(meterId), 1);

        uint256 secondMeterId = registry.registerMeter(bytes32("ESP-002"), bytes32("identity-002"));
        registry.setMeterCustomer(secondMeterId, customer);
        registry.setMeterFirmware(secondMeterId, 1);
        uint256 firstTimestamp = block.timestamp + 1;
        bytes32 firstHash = registry.computeDataHash(secondMeterId, firstTimestamp, 1, 1, 1, 50, 1, 1, false);
        vm.prank(oracle);
        registry.recordReading(secondMeterId, firstTimestamp, 1, 1, 1, 50, 1, 1, false, firstHash);
        uint256 secondTimestamp = block.timestamp + 2;
        bytes32 secondHash = registry.computeDataHash(secondMeterId, secondTimestamp, 1, 1, 1, 50, 1, 2, false);
        vm.prank(oracle);
        registry.recordReading(secondMeterId, secondTimestamp, 1, 1, 1, 50, 1, 2, false, secondHash);
        vm.expectRevert(EnergyRegistry.ZeroConsumption.selector);
        registry.createBill(secondMeterId, 0, 1, block.timestamp + 1 days);
    }

    function test_PayBillRequiresCustomerExactValueAndSinglePayment() public {
        uint256 dueDate = _prepareBill();
        uint256 billId = registry.createBill(meterId, 0, 1, dueDate);
        uint256 amountWei = 60 * TARIFF_WEI_PER_WH;

        vm.deal(stranger, amountWei);
        vm.prank(stranger);
        vm.expectRevert(EnergyRegistry.NotBillCustomer.selector);
        registry.payBill{value: amountWei}(billId);

        vm.deal(customer, amountWei);
        vm.prank(customer);
        vm.expectRevert(EnergyRegistry.IncorrectPaymentAmount.selector);
        registry.payBill{value: amountWei - 1}(billId);

        uint256 ownerBalanceBefore = registry.owner().balance;
        uint256 paidAt = block.timestamp;
        vm.expectEmit(true, true, true, true);
        emit BillPaid(billId, meterId, customer, amountWei, paidAt);
        vm.prank(customer);
        registry.payBill{value: amountWei}(billId);

        EnergyRegistry.Bill memory bill = registry.getBill(billId);
        assertTrue(bill.paid);
        assertEq(bill.paidAt, paidAt);
        assertEq(registry.owner().balance, ownerBalanceBefore + amountWei);

        vm.deal(customer, amountWei);
        vm.prank(customer);
        vm.expectRevert(EnergyRegistry.BillAlreadyPaid.selector);
        registry.payBill{value: amountWei}(billId);
    }

    function test_RecordReadingRejectsDecreasingEnergyCounter() public {
        assertEq(registry.getMeter(meterId).lastEnergyWh, 0);
        _recordReading(100, block.timestamp + 1);
        assertEq(registry.getMeter(meterId).lastEnergyWh, 100);

        uint256 timestamp = block.timestamp + 2;
        bytes32 hash = registry.computeDataHash(meterId, timestamp, 220000, 1000, 220000000, 99, 1000, 2, false);
        vm.prank(oracle);
        vm.expectRevert(EnergyRegistry.EnergyCounterDecreased.selector);
        registry.recordReading(meterId, timestamp, 220000, 1000, 220000000, 99, 1000, 2, false, hash);

        // An equal counter is a valid period without consumption.
        _recordReading(100, block.timestamp + 3);
        assertEq(registry.getReadingCount(meterId), 2);
        assertEq(registry.getMeter(meterId).lastEnergyWh, 100);
        assertEq(registry.getMeter(meterId).lastSequence, 2);
    }

    function test_RecordReadingEmitsEnergySummaryWithPreviousAndCurrent() public {
        vm.expectEmit(true, true, false, true);
        emit EnergySummaryRecorded(meterId, 1, 0, 10_000, 10_000, false);
        _recordReading(10_000, block.timestamp + 1);

        vm.warp(block.timestamp + 1 days);
        vm.expectEmit(true, true, false, true);
        emit EnergySummaryRecorded(meterId, 2, 10_000, 10_130, 130, false);
        _recordReading(10_130, block.timestamp);

        EnergyRegistry.Reading memory previous = registry.getReading(meterId, 0);
        EnergyRegistry.Reading memory current = registry.getReading(meterId, 1);
        assertEq(current.energyWh - previous.energyWh, 130);
        assertEq(registry.getMeter(meterId).lastEnergyWh, current.energyWh);
    }

    function test_DailySnapshotsWithTamperExceptionKeepEnergyAndBilling() public {
        registry.setMeterCustomer(meterId, customer);
        registry.setTariff(TARIFF_WEI_PER_WH);
        uint256 start = block.timestamp;

        vm.warp(start + 1 days);
        _recordReading(1000, start + 1 days);
        // Tamper is reported immediately, mid-period, as one extra reading.
        vm.warp(start + 1 days + 6 hours);
        vm.expectEmit(true, false, false, true);
        emit TamperDetected(meterId, start + 1 days + 6 hours);
        vm.expectEmit(true, true, false, true);
        emit EnergySummaryRecorded(meterId, 2, 1000, 1100, 100, true);
        _recordReadingWithTamper(1100, start + 1 days + 6 hours, true);
        vm.warp(start + 2 days);
        _recordReadingWithTamper(1500, start + 2 days, true);

        // The latch survives the next scheduled snapshot.
        uint256 timestamp = start + 2 days + 1;
        bytes32 hash = registry.computeDataHash(meterId, timestamp, 220000, 1000, 220000000, 1600, 1000, 4, false);
        vm.prank(oracle);
        vm.expectRevert(EnergyRegistry.TamperAlreadyDetected.selector);
        registry.recordReading(meterId, timestamp, 220000, 1000, 220000000, 1600, 1000, 4, false, hash);

        // Sum of per-reading deltas equals the cumulative difference: nothing lost or counted twice.
        uint256 count = registry.getReadingCount(meterId);
        assertEq(count, 3);
        uint256 summed;
        for (uint256 i = 1; i < count; i++) {
            summed += registry.getReading(meterId, i).energyWh - registry.getReading(meterId, i - 1).energyWh;
        }
        assertEq(summed, 500);

        uint256 billId = registry.createBill(meterId, 0, 2, block.timestamp + 1 days);
        EnergyRegistry.Bill memory bill = registry.getBill(billId);
        assertEq(bill.consumptionWh, 500);
        assertEq(bill.amountWei, 500 * TARIFF_WEI_PER_WH);
        assertEq(bill.periodStart, start + 1 days);
        assertEq(bill.periodEnd, start + 2 days);

        vm.expectRevert(EnergyRegistry.BillAlreadyExists.selector);
        registry.createBill(meterId, 0, 2, block.timestamp + 1 days);
    }
}
