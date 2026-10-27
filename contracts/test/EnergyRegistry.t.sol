// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.13;

import {Test, Vm} from "forge-std/Test.sol";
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
    event BillCancelled(
        uint256 indexed billId,
        uint256 indexed meterId,
        address indexed customer,
        uint256 amountWei,
        uint256 startReadingIndex,
        uint256 endReadingIndex,
        string reason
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
    event TamperCleared(uint256 indexed meterId, uint256 timestamp, string reason);
    event MeterReportIntervalUpdated(uint256 indexed meterId, uint256 intervalSeconds);
    event FirmwareUpdateProposed(uint256 indexed meterId, uint256 indexed version, uint256 enforceableAt);
    event FirmwareUpdateApproved(uint256 indexed meterId, uint256 indexed version, address indexed customer);
    event FirmwareUpdateRejected(uint256 indexed meterId, uint256 indexed version, address indexed customer);
    event FirmwareUpdateEnforced(uint256 indexed meterId, uint256 indexed version, address indexed executor);
    event RunningFirmwareReported(
        uint256 indexed meterId, uint256 indexed version, bytes32 imageHash, bool matchesRegistered
    );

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
        registry.registerFirmware(1, bytes32("firmware-1"), 1, "Release notes");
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

    function test_ClearTamperReleasesLatchAndKeepsHistory() public {
        _recordReadingWithTamper(100, block.timestamp + 1, true);

        vm.expectEmit(true, false, false, true);
        emit TamperCleared(meterId, block.timestamp, "OS 123: lacre conferido");
        registry.clearTamper(meterId, "OS 123: lacre conferido");

        assertFalse(registry.getMeter(meterId).tamperDetected);
        assertTrue(registry.getReading(meterId, 0).tamperDetected);
        _recordReadingWithTamper(200, block.timestamp + 2, false);
        assertEq(registry.getReadingCount(meterId), 2);
    }

    function test_TamperLatchesAgainAfterClear() public {
        _recordReadingWithTamper(100, block.timestamp + 1, true);
        registry.clearTamper(meterId, "vistoria ok");

        vm.expectEmit(true, false, false, true);
        emit TamperDetected(meterId, block.timestamp + 2);
        _recordReadingWithTamper(200, block.timestamp + 2, true);
        assertTrue(registry.getMeter(meterId).tamperDetected);

        uint256 timestamp = block.timestamp + 3;
        bytes32 hash = registry.computeDataHash(meterId, timestamp, 220000, 1000, 220000000, 300, 1000, 3, false);
        vm.prank(oracle);
        vm.expectRevert(EnergyRegistry.TamperAlreadyDetected.selector);
        registry.recordReading(meterId, timestamp, 220000, 1000, 220000000, 300, 1000, 3, false, hash);
    }

    function test_ClearTamperRejectsInvalidCalls() public {
        vm.expectRevert(EnergyRegistry.TamperNotDetected.selector);
        registry.clearTamper(meterId, "vistoria ok");

        _recordReadingWithTamper(100, block.timestamp + 1, true);
        vm.prank(oracle);
        vm.expectRevert(EnergyRegistry.NotOwner.selector);
        registry.clearTamper(meterId, "vistoria ok");

        vm.expectRevert(EnergyRegistry.EmptyTamperClearReason.selector);
        registry.clearTamper(meterId, "");

        vm.expectRevert(EnergyRegistry.InvalidMeter.selector);
        registry.clearTamper(999, "vistoria ok");
        assertTrue(registry.getMeter(meterId).tamperDetected);
    }

    function test_FirmwareSecurityVersionCannotRegress() public {
        registry.registerFirmware(2, bytes32("firmware-2"), 2, "Release notes");
        registry.authorizeFirmware(2);
        registry.setMeterFirmware(meterId, 2);
        registry.registerFirmware(3, bytes32("firmware-3"), 1, "Release notes");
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
        registry.registerFirmware(1, bytes32("different"), 1, "Release notes");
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

        // O primeiro cliente assume as leituras de instalação, mesmo associado depois delas.
        registry.setMeterCustomer(meterId, customer);
        assertEq(registry.customerSinceReadingIndex(meterId), 0);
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
        // Um contador decrescente é rejeitado já no registro da leitura, então nunca chega ao faturamento.
        uint256 sequence = 2;
        uint256 timestamp = block.timestamp + 2;
        bytes32 hash = registry.computeDataHash(meterId, timestamp, 220000, 1000, 220000000, 100, 1000, sequence, false);
        vm.prank(oracle);
        vm.expectRevert(EnergyRegistry.EnergyCounterDecreased.selector);
        registry.recordReading(meterId, timestamp, 220000, 1000, 220000000, 100, 1000, sequence, false, hash);
        assertEq(registry.getReadingCount(meterId), 1);

        uint256 secondMeterId = registry.registerMeter(bytes32("ESP-002"), bytes32("identity-002"));
        registry.setMeterFirmware(secondMeterId, 1);
        registry.setMeterCustomer(secondMeterId, customer);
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

        // Contador igual é um período válido sem consumo.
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
        // O tamper é reportado imediatamente, no meio do período, como uma leitura extra.
        vm.warp(start + 1 days + 6 hours);
        vm.expectEmit(true, false, false, true);
        emit TamperDetected(meterId, start + 1 days + 6 hours);
        vm.expectEmit(true, true, false, true);
        emit EnergySummaryRecorded(meterId, 2, 1000, 1100, 100, true);
        _recordReadingWithTamper(1100, start + 1 days + 6 hours, true);
        vm.warp(start + 2 days);
        _recordReadingWithTamper(1500, start + 2 days, true);

        // O latch persiste na próxima leitura periódica.
        uint256 timestamp = start + 2 days + 1;
        bytes32 hash = registry.computeDataHash(meterId, timestamp, 220000, 1000, 220000000, 1600, 1000, 4, false);
        vm.prank(oracle);
        vm.expectRevert(EnergyRegistry.TamperAlreadyDetected.selector);
        registry.recordReading(meterId, timestamp, 220000, 1000, 220000000, 1600, 1000, 4, false, hash);

        // A soma dos deltas por leitura é igual à diferença cumulativa: nada se perde nem é contado duas vezes.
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

    function test_SetMeterReportInterval() public {
        assertEq(registry.reportIntervalSeconds(meterId), 0);

        vm.expectEmit(true, false, false, true);
        emit MeterReportIntervalUpdated(meterId, 300);
        registry.setMeterReportInterval(meterId, 300);
        assertEq(registry.reportIntervalSeconds(meterId), 300);

        registry.setMeterReportInterval(meterId, registry.MIN_REPORT_INTERVAL());
        registry.setMeterReportInterval(meterId, registry.MAX_REPORT_INTERVAL());

        // Zero restaura o período compilado no firmware.
        registry.setMeterReportInterval(meterId, 0);
        assertEq(registry.reportIntervalSeconds(meterId), 0);
    }

    function test_SetMeterReportIntervalRejectsInvalidInput() public {
        uint256 minimum = registry.MIN_REPORT_INTERVAL();
        uint256 maximum = registry.MAX_REPORT_INTERVAL();

        vm.expectRevert(EnergyRegistry.ReportIntervalInvalid.selector);
        registry.setMeterReportInterval(meterId, minimum - 1);

        vm.expectRevert(EnergyRegistry.ReportIntervalInvalid.selector);
        registry.setMeterReportInterval(meterId, maximum + 1);

        vm.expectRevert(EnergyRegistry.InvalidMeter.selector);
        registry.setMeterReportInterval(999, 300);

        vm.prank(stranger);
        vm.expectRevert(EnergyRegistry.NotOwner.selector);
        registry.setMeterReportInterval(meterId, 300);
    }

    function test_ReportRunningFirmware() public {
        assertEq(registry.runningFirmwareVersion(meterId), 0);

        vm.expectEmit(true, true, false, true);
        emit RunningFirmwareReported(meterId, 1, bytes32("firmware-1"), true);
        vm.prank(oracle);
        registry.reportRunningFirmware(meterId, 1, bytes32("firmware-1"));
        assertEq(registry.runningFirmwareVersion(meterId), 1);
        assertEq(registry.runningFirmwareHash(meterId), bytes32("firmware-1"));
        assertFalse(registry.isRunningFirmwareDivergent(meterId));

        // Uma versão revogada ainda pode ser relatada: registrar que ela está em execução é o fato auditável.
        registry.revokeFirmware(1);
        vm.prank(oracle);
        registry.reportRunningFirmware(meterId, 1, bytes32("firmware-1"));
        assertEq(registry.runningFirmwareVersion(meterId), 1);
    }

    function test_RunningFirmwareHashNotInformedDoesNotBlock() public {
        vm.expectEmit(true, true, false, true);
        emit RunningFirmwareReported(meterId, 1, bytes32(0), false);
        vm.prank(oracle);
        registry.reportRunningFirmware(meterId, 1, bytes32(0));

        assertEq(registry.runningFirmwareHash(meterId), bytes32(0));
        assertFalse(registry.isRunningFirmwareDivergent(meterId));
        _recordReading(10, block.timestamp);
        assertEq(registry.getReadingCount(meterId), 1);
    }

    function test_DivergentRunningFirmwareBlocksReadingsUntilMatchingReport() public {
        _recordReading(10, block.timestamp);

        vm.expectEmit(true, true, false, true);
        emit RunningFirmwareReported(meterId, 1, bytes32("unpublished-build"), false);
        vm.prank(oracle);
        registry.reportRunningFirmware(meterId, 1, bytes32("unpublished-build"));
        assertTrue(registry.isRunningFirmwareDivergent(meterId));

        uint256 timestamp = block.timestamp + 1;
        bytes32 dataHash = registry.computeDataHash(meterId, timestamp, 220000, 1000, 220000000, 20, 1000, 2, false);
        vm.prank(oracle);
        vm.expectRevert(EnergyRegistry.RunningFirmwareMismatch.selector);
        registry.recordReading(meterId, timestamp, 220000, 1000, 220000000, 20, 1000, 2, false, dataHash);

        // A leitura extra de violação também é recusada: código desconhecido não publica.
        bytes32 tamperHash = registry.computeDataHash(meterId, timestamp, 220000, 1000, 220000000, 20, 1000, 2, true);
        vm.prank(oracle);
        vm.expectRevert(EnergyRegistry.RunningFirmwareMismatch.selector);
        registry.recordReading(meterId, timestamp, 220000, 1000, 220000000, 20, 1000, 2, true, tamperHash);

        // Um relato que confere (por exemplo, depois do OTA para a build publicada) libera o medidor; o histórico fica.
        vm.prank(oracle);
        registry.reportRunningFirmware(meterId, 1, bytes32("firmware-1"));
        assertFalse(registry.isRunningFirmwareDivergent(meterId));
        _recordReading(20, timestamp);
        assertEq(registry.getReadingCount(meterId), 2);
        assertEq(registry.getLatestReading(meterId).energyWh, 20);
    }

    function test_RunningFirmwareHashIsComparedWithTheReportedVersion() public {
        registry.registerFirmware(2, bytes32("firmware-2"), 1, "Release notes 2");

        // O hash da versão 1 relatado como versão 2 diverge: a comparação é com o registro da versão informada.
        vm.prank(oracle);
        registry.reportRunningFirmware(meterId, 2, bytes32("firmware-1"));
        assertTrue(registry.isRunningFirmwareDivergent(meterId));

        vm.prank(oracle);
        registry.reportRunningFirmware(meterId, 2, bytes32("firmware-2"));
        assertFalse(registry.isRunningFirmwareDivergent(meterId));
    }

    function test_ReportRunningFirmwareRejectsInvalidInput() public {
        vm.prank(stranger);
        vm.expectRevert(EnergyRegistry.OracleNotAuthorized.selector);
        registry.reportRunningFirmware(meterId, 1, bytes32("firmware-1"));

        vm.prank(oracle);
        vm.expectRevert(EnergyRegistry.FirmwareNotFound.selector);
        registry.reportRunningFirmware(meterId, 999, bytes32("firmware-1"));

        vm.prank(oracle);
        vm.expectRevert(EnergyRegistry.InvalidMeter.selector);
        registry.reportRunningFirmware(999, 1, bytes32("firmware-1"));

        registry.pause();
        vm.prank(oracle);
        vm.expectRevert(EnergyRegistry.ContractPaused.selector);
        registry.reportRunningFirmware(meterId, 1, bytes32("firmware-1"));
    }

    function testFuzz_SetMeterReportIntervalAcceptsOnlyZeroOrTheBounds(uint256 intervalSeconds) public {
        bool valid = intervalSeconds == 0
            || (intervalSeconds >= registry.MIN_REPORT_INTERVAL() && intervalSeconds <= registry.MAX_REPORT_INTERVAL());
        if (!valid) vm.expectRevert(EnergyRegistry.ReportIntervalInvalid.selector);
        registry.setMeterReportInterval(meterId, intervalSeconds);
        if (valid) assertEq(registry.reportIntervalSeconds(meterId), intervalSeconds);
    }

    // ---- Não sobreposição de cobranças (B1) ----
    // Uma cobrança (início, fim) cobra os segmentos de consumo entre as leituras de índice início e fim, ou seja,
    // o intervalo semiaberto [início, fim). Intervalos adjacentes compartilham só a leitura de fronteira.

    function _recordReadingFor(uint256 targetMeterId, uint256 energyWh, uint256 timestamp) private {
        uint256 sequence = registry.getReadingCount(targetMeterId) + 1;
        bytes32 dataHash = registry.computeDataHash(
            targetMeterId, timestamp, 220000, 1000, 220000000, energyWh, 1000, sequence, false
        );
        vm.prank(oracle);
        registry.recordReading(
            targetMeterId, timestamp, 220000, 1000, 220000000, energyWh, 1000, sequence, false, dataHash
        );
    }

    /// @dev Cliente, tarifa e `count` leituras com contador crescente (100 Wh por segmento) no medidor informado.
    function _prepareBillableReadings(uint256 targetMeterId, uint256 count) private returns (uint256 dueDate) {
        registry.setMeterCustomer(targetMeterId, customer);
        registry.setTariff(TARIFF_WEI_PER_WH);
        for (uint256 i = 0; i < count; i++) {
            _recordReadingFor(targetMeterId, 1000 + i * 100, block.timestamp + 1 + i);
        }
        dueDate = block.timestamp + 1 days;
    }

    function _expectOverlapRejected(uint256 start, uint256 end, uint256 dueDate) private {
        vm.expectRevert(EnergyRegistry.BillAlreadyExists.selector);
        registry.createBill(meterId, start, end, dueDate);
    }

    function test_BillOverlapRejectsExactDuplicate() public {
        uint256 dueDate = _prepareBillableReadings(meterId, 5);
        registry.createBill(meterId, 0, 2, dueDate);
        _expectOverlapRejected(0, 2, dueDate);
    }

    function test_BillOverlapRejectsPartialOverlap() public {
        uint256 dueDate = _prepareBillableReadings(meterId, 5);
        registry.createBill(meterId, 0, 2, dueDate);
        _expectOverlapRejected(1, 3, dueDate);
    }

    function test_BillOverlapRejectsOverlapAtStart() public {
        uint256 dueDate = _prepareBillableReadings(meterId, 5);
        registry.createBill(meterId, 2, 4, dueDate);
        // Começa antes do período existente e termina dentro dele.
        _expectOverlapRejected(1, 3, dueDate);
    }

    function test_BillOverlapRejectsOverlapAtEnd() public {
        uint256 dueDate = _prepareBillableReadings(meterId, 5);
        registry.createBill(meterId, 1, 3, dueDate);
        // Começa dentro do período existente e termina depois dele.
        _expectOverlapRejected(2, 4, dueDate);
    }

    function test_BillOverlapRejectsEnclosingPeriod() public {
        uint256 dueDate = _prepareBillableReadings(meterId, 5);
        registry.createBill(meterId, 1, 2, dueDate);
        _expectOverlapRejected(0, 3, dueDate);
    }

    function test_BillOverlapRejectsContainedPeriod() public {
        uint256 dueDate = _prepareBillableReadings(meterId, 5);
        registry.createBill(meterId, 0, 4, dueDate);
        _expectOverlapRejected(1, 2, dueDate);
    }

    function test_BillOverlapAllowsAdjacentAndOutOfOrderPeriods() public {
        uint256 dueDate = _prepareBillableReadings(meterId, 6);
        // Fora de ordem: o período posterior é cobrado antes, deixando uma lacuna em (2, 3).
        uint256 later = registry.createBill(meterId, 3, 5, dueDate);
        uint256 earlier = registry.createBill(meterId, 0, 2, dueDate);
        // A lacuna é adjacente aos dois períodos (compartilha só as leituras 2 e 3) e continua faturável.
        uint256 gap = registry.createBill(meterId, 2, 3, dueDate);

        assertEq(registry.getBill(later).consumptionWh, 200);
        assertEq(registry.getBill(earlier).consumptionWh, 200);
        assertEq(registry.getBill(gap).consumptionWh, 100);
        // Os três cobrem exatamente o consumo total, sem sobra nem duplicidade.
        assertEq(registry.getReading(meterId, 5).energyWh - registry.getReading(meterId, 0).energyWh, 500);
    }

    function test_BillOverlapIsScopedPerMeter() public {
        uint256 secondMeterId = registry.registerMeter(bytes32("ESP-002"), bytes32("identity-002"));
        registry.setMeterFirmware(secondMeterId, 1);
        uint256 dueDate = _prepareBillableReadings(meterId, 3);
        _prepareBillableReadings(secondMeterId, 3);

        registry.createBill(meterId, 0, 2, dueDate);
        uint256 otherMeterBill = registry.createBill(secondMeterId, 0, 2, dueDate);
        assertEq(registry.getBill(otherMeterBill).meterId, secondMeterId);
        _expectOverlapRejected(0, 2, dueDate);
    }

    function test_BillOverlapSurvivesTariffAndCustomerChanges() public {
        uint256 dueDate = _prepareBillableReadings(meterId, 5);
        registry.createBill(meterId, 0, 2, dueDate);

        // O consumo já cobrado continua cobrado mesmo com nova tarifa.
        registry.setTariff(TARIFF_WEI_PER_WH * 2);
        _expectOverlapRejected(1, 3, dueDate);
        registry.createBill(meterId, 2, 4, dueDate);

        // Novo cliente: só as leituras a partir da entrada dele (índice 4, a última antes da troca) são cobráveis.
        _changeCustomer(meterId, stranger);
        vm.expectRevert(EnergyRegistry.ReadingsBeforeCustomerPeriod.selector);
        registry.createBill(meterId, 1, 3, dueDate);
        _recordReadingFor(meterId, 2000, block.timestamp + 10);
        uint256 billId = registry.createBill(meterId, 4, 5, dueDate);
        EnergyRegistry.Bill memory bill = registry.getBill(billId);
        assertEq(bill.customer, stranger);
        assertEq(bill.tariffWeiPerWh, TARIFF_WEI_PER_WH * 2);
    }

    function test_BillOverlapRejectionLeavesStateUnchanged() public {
        uint256 dueDate = _prepareBillableReadings(meterId, 5);
        registry.createBill(meterId, 0, 2, dueDate);
        uint256 nextBillIdBefore = registry.nextBillId();

        _expectOverlapRejected(1, 3, dueDate);

        assertEq(registry.nextBillId(), nextBillIdBefore);
        assertEq(registry.getBillIdsForMeter(meterId).length, 1);
        assertEq(registry.getBillIdsForCustomer(customer).length, 1);
        // O intervalo rejeitado não ficou marcado: depois do período existente, (2, 3) é aceito normalmente.
        registry.createBill(meterId, 2, 3, dueDate);
        assertEq(registry.getBillIdsForMeter(meterId).length, 2);
    }

    function testFuzz_BillOverlapRule(uint256 a, uint256 b, uint256 c, uint256 d) public {
        uint256 dueDate = _prepareBillableReadings(meterId, 6);
        a = bound(a, 0, 4);
        b = bound(b, a + 1, 5);
        c = bound(c, 0, 4);
        d = bound(d, c + 1, 5);
        registry.createBill(meterId, a, b, dueDate);

        bool overlaps = c < b && a < d;
        if (overlaps) vm.expectRevert(EnergyRegistry.BillAlreadyExists.selector);
        registry.createBill(meterId, c, d, dueDate);
        assertEq(registry.getBillIdsForMeter(meterId).length, overlaps ? 1 : 2);
    }

    function test_BillOverlapGapFillAfterAppendsIsStillChecked() public {
        uint256 dueDate = _prepareBillableReadings(meterId, 8);
        registry.createBill(meterId, 2, 4, dueDate);
        registry.createBill(meterId, 4, 6, dueDate);

        // Começa antes do maior índice já cobrado (6): passa pela varredura e esbarra em (2, 4).
        _expectOverlapRejected(0, 3, dueDate);
        // A lacuna (0, 2) é legítima.
        registry.createBill(meterId, 0, 2, dueDate);
        // Preencher a lacuna não reduz o ponteiro: (5, 7) ainda se sobrepõe a (4, 6).
        _expectOverlapRejected(5, 7, dueDate);
        // Depois de tudo o que já foi cobrado: aceito sem varredura.
        registry.createBill(meterId, 6, 7, dueDate);
        assertEq(registry.getBillIdsForMeter(meterId).length, 4);
    }

    function test_BillOverlapCountsPaidBills() public {
        uint256 dueDate = _prepareBillableReadings(meterId, 5);
        uint256 billId = registry.createBill(meterId, 1, 3, dueDate);
        uint256 amountWei = registry.getBill(billId).amountWei;
        vm.deal(customer, amountWei);
        vm.prank(customer);
        registry.payBill{value: amountWei}(billId);
        assertTrue(registry.getBill(billId).paid);

        // Consumo já pago não pode ser cobrado de novo, nem parcialmente.
        _expectOverlapRejected(0, 2, dueDate);
        _expectOverlapRejected(2, 4, dueDate);
    }

    function testFuzz_BillOverlapRuleThreeBillsAnyOrder(uint256[6] memory bounds) public {
        uint256 dueDate = _prepareBillableReadings(meterId, 8);
        uint256[3] memory starts;
        uint256[3] memory ends;
        bool[3] memory accepted;
        for (uint256 k = 0; k < 3; k++) {
            starts[k] = bound(bounds[2 * k], 0, 6);
            ends[k] = bound(bounds[2 * k + 1], starts[k] + 1, 7);
            // Modelo de referência: aceita só se não se sobrepõe a nenhuma cobrança aceita antes.
            bool overlaps = false;
            for (uint256 j = 0; j < k; j++) {
                if (accepted[j] && starts[k] < ends[j] && starts[j] < ends[k]) overlaps = true;
            }
            if (overlaps) vm.expectRevert(EnergyRegistry.BillAlreadyExists.selector);
            registry.createBill(meterId, starts[k], ends[k], dueDate);
            accepted[k] = !overlaps;
        }
    }

    // ---- Cancelamento de cobranças (SC-5, sem estorno) ----
    // Só o owner cancela, só cobrança não paga; o registro fica (cancelled = true) e o intervalo volta a ser faturável.

    // Slots de armazenamento privados, conferidos com `forge inspect EnergyRegistry storageLayout`. Lidos com
    // vm.load para provar que o cancelamento mantém as estruturas de controle de período coerentes.
    uint256 private constant BILLED_READING_PERIODS_SLOT = 14;
    uint256 private constant BILLED_UNTIL_READING_INDEX_SLOT = 21;

    function _billedUntil(uint256 targetMeterId) private view returns (uint256) {
        return
            uint256(vm.load(address(registry), keccak256(abi.encode(targetMeterId, BILLED_UNTIL_READING_INDEX_SLOT))));
    }

    function _periodMarked(uint256 targetMeterId, uint256 start, uint256 end) private view returns (bool) {
        bytes32 periodKey = keccak256(abi.encode(targetMeterId, start, end));
        return uint256(vm.load(address(registry), keccak256(abi.encode(periodKey, BILLED_READING_PERIODS_SLOT)))) != 0;
    }

    function _payBill(uint256 billId) private {
        uint256 amountWei = registry.getBill(billId).amountWei;
        vm.deal(customer, amountWei);
        vm.prank(customer);
        registry.payBill{value: amountWei}(billId);
    }

    function test_CancelBillByOwnerKeepsHistoryAndEmitsReason() public {
        uint256 dueDate = _prepareBillableReadings(meterId, 3);
        uint256 billId = registry.createBill(meterId, 0, 2, dueDate);
        EnergyRegistry.Bill memory before = registry.getBill(billId);

        vm.expectEmit(true, true, true, true);
        emit BillCancelled(billId, meterId, customer, before.amountWei, 0, 2, "Tarifa errada");
        registry.cancelBill(billId, "Tarifa errada");

        EnergyRegistry.Bill memory bill = registry.getBill(billId);
        assertTrue(bill.cancelled);
        assertFalse(bill.paid);
        // Todo o resto do registro permanece igual (histórico).
        assertEq(bill.id, before.id);
        assertEq(bill.customer, before.customer);
        assertEq(bill.startReadingIndex, 0);
        assertEq(bill.endReadingIndex, 2);
        assertEq(bill.consumptionWh, before.consumptionWh);
        assertEq(bill.amountWei, before.amountWei);
        assertEq(bill.createdAt, before.createdAt);
        assertEq(registry.getBillIdsForMeter(meterId).length, 1);
        assertEq(registry.getBillIdsForCustomer(customer).length, 1);
        assertFalse(_periodMarked(meterId, 0, 2));
        assertEq(_billedUntil(meterId), 0);
    }

    function test_CancelBillRequiresOwner() public {
        uint256 dueDate = _prepareBillableReadings(meterId, 3);
        uint256 billId = registry.createBill(meterId, 0, 2, dueDate);

        vm.prank(stranger);
        vm.expectRevert(EnergyRegistry.NotOwner.selector);
        registry.cancelBill(billId, "motivo");
        vm.prank(customer);
        vm.expectRevert(EnergyRegistry.NotOwner.selector);
        registry.cancelBill(billId, "motivo");
        assertFalse(registry.getBill(billId).cancelled);
    }

    function test_CancelBillRejectsMissingCancelledPaidAndEmptyReason() public {
        uint256 dueDate = _prepareBillableReadings(meterId, 4);
        uint256 open = registry.createBill(meterId, 0, 1, dueDate);
        uint256 paid = registry.createBill(meterId, 1, 2, dueDate);
        _payBill(paid);

        vm.expectRevert(EnergyRegistry.BillNotFound.selector);
        registry.cancelBill(999, "motivo");
        vm.expectRevert(EnergyRegistry.BillNotFound.selector);
        registry.cancelBill(0, "motivo");

        vm.expectRevert(EnergyRegistry.EmptyCancelReason.selector);
        registry.cancelBill(open, "");

        // Paga não cancela: o ETH já foi repassado e cancelar daria a entender um estorno que não existe.
        vm.expectRevert(EnergyRegistry.BillAlreadyPaid.selector);
        registry.cancelBill(paid, "motivo");
        assertFalse(registry.getBill(paid).cancelled);
        assertTrue(_periodMarked(meterId, 1, 2));

        registry.cancelBill(open, "motivo");
        vm.expectRevert(EnergyRegistry.BillAlreadyCancelled.selector);
        registry.cancelBill(open, "outro motivo");
    }

    function test_CancelledBillCannotBePaid() public {
        uint256 dueDate = _prepareBillableReadings(meterId, 3);
        uint256 billId = registry.createBill(meterId, 0, 2, dueDate);
        uint256 amountWei = registry.getBill(billId).amountWei;
        registry.cancelBill(billId, "Leitura inconsistente");

        uint256 ownerBalanceBefore = registry.owner().balance;
        vm.deal(customer, amountWei);
        vm.prank(customer);
        vm.expectRevert(EnergyRegistry.BillAlreadyCancelled.selector);
        registry.payBill{value: amountWei}(billId);
        assertEq(registry.owner().balance, ownerBalanceBefore);
        assertEq(customer.balance, amountWei);
        assertFalse(registry.getBill(billId).paid);
    }

    function test_CancelledPeriodCanBeBilledAgainWithCorrectedValues() public {
        uint256 dueDate = _prepareBillableReadings(meterId, 3);
        uint256 wrong = registry.createBill(meterId, 0, 2, dueDate);
        registry.cancelBill(wrong, "Tarifa errada");

        registry.setTariff(TARIFF_WEI_PER_WH * 2);
        uint256 corrected = registry.createBill(meterId, 0, 2, dueDate + 1 days);

        assertTrue(corrected != wrong);
        EnergyRegistry.Bill memory oldBill = registry.getBill(wrong);
        EnergyRegistry.Bill memory newBill = registry.getBill(corrected);
        assertTrue(oldBill.cancelled);
        assertEq(oldBill.tariffWeiPerWh, TARIFF_WEI_PER_WH);
        assertFalse(newBill.cancelled);
        assertEq(newBill.tariffWeiPerWh, TARIFF_WEI_PER_WH * 2);
        assertEq(newBill.amountWei, 200 * TARIFF_WEI_PER_WH * 2);
        assertEq(newBill.dueDate, dueDate + 1 days);
        assertEq(registry.getBillIdsForMeter(meterId).length, 2);
        assertTrue(_periodMarked(meterId, 0, 2));
        assertEq(_billedUntil(meterId), 2);

        // A nova cobrança bloqueia o intervalo de novo e pode ser paga normalmente.
        _expectOverlapRejected(0, 2, dueDate);
        _expectOverlapRejected(1, 2, dueDate);
        _payBill(corrected);
        assertTrue(registry.getBill(corrected).paid);
    }

    function test_CancelBillDoesNotReleaseOtherActiveBills() public {
        uint256 dueDate = _prepareBillableReadings(meterId, 6);
        uint256 first = registry.createBill(meterId, 0, 2, dueDate);
        uint256 second = registry.createBill(meterId, 2, 4, dueDate);
        uint256 third = registry.createBill(meterId, 4, 5, dueDate);

        // Cancela a do meio: as vizinhas continuam bloqueando, inclusive parcialmente.
        registry.cancelBill(second, "motivo");
        assertTrue(_periodMarked(meterId, 0, 2));
        assertFalse(_periodMarked(meterId, 2, 4));
        assertTrue(_periodMarked(meterId, 4, 5));
        assertEq(_billedUntil(meterId), 5);
        _expectOverlapRejected(1, 3, dueDate);
        _expectOverlapRejected(3, 5, dueDate);
        _expectOverlapRejected(0, 2, dueDate);
        // O trecho liberado é exatamente (2, 4), adjacente às duas vizinhas.
        uint256 refill = registry.createBill(meterId, 2, 4, dueDate);
        assertEq(registry.getBill(refill).consumptionWh, 200);
        assertFalse(registry.getBill(first).cancelled);
        assertFalse(registry.getBill(third).cancelled);
    }

    function test_CancelLastBillLowersWatermarkToActiveBills() public {
        uint256 dueDate = _prepareBillableReadings(meterId, 6);
        registry.createBill(meterId, 0, 2, dueDate);
        uint256 last = registry.createBill(meterId, 2, 5, dueDate);
        assertEq(_billedUntil(meterId), 5);

        registry.cancelBill(last, "motivo");
        // A marca d'água volta ao fim da maior cobrança ativa: o refaturamento a partir dali não precisa de varredura.
        assertEq(_billedUntil(meterId), 2);
        registry.createBill(meterId, 2, 3, dueDate);
        assertEq(_billedUntil(meterId), 3);
        _expectOverlapRejected(1, 3, dueDate);
    }

    function test_CancelOnlyBillResetsWatermark() public {
        uint256 dueDate = _prepareBillableReadings(meterId, 4);
        uint256 billId = registry.createBill(meterId, 1, 3, dueDate);
        registry.cancelBill(billId, "motivo");
        assertEq(_billedUntil(meterId), 0);
        // Intervalo maior que o cancelado, cobrindo-o: aceito porque nada ativo resta.
        registry.createBill(meterId, 0, 3, dueDate);
    }

    function test_CancelBillIsScopedPerMeter() public {
        uint256 secondMeterId = registry.registerMeter(bytes32("ESP-002"), bytes32("identity-002"));
        registry.setMeterFirmware(secondMeterId, 1);
        uint256 dueDate = _prepareBillableReadings(meterId, 3);
        _prepareBillableReadings(secondMeterId, 3);
        uint256 billA = registry.createBill(meterId, 0, 2, dueDate);
        registry.createBill(secondMeterId, 0, 2, dueDate);

        registry.cancelBill(billA, "motivo");
        assertEq(_billedUntil(secondMeterId), 2);
        assertTrue(_periodMarked(secondMeterId, 0, 2));
        vm.expectRevert(EnergyRegistry.BillAlreadyExists.selector);
        registry.createBill(secondMeterId, 0, 2, dueDate);
        registry.createBill(meterId, 0, 2, dueDate);
    }

    function test_CancelBillBoundaryAndRepeatedCycles() public {
        uint256 dueDate = _prepareBillableReadings(meterId, 3);
        // Cancelar e recriar várias vezes nunca deixa duas cobranças ativas no mesmo intervalo.
        uint256 billId = registry.createBill(meterId, 0, 2, dueDate);
        for (uint256 i = 0; i < 3; i++) {
            registry.cancelBill(billId, "ciclo");
            billId = registry.createBill(meterId, 0, 2, dueDate);
            _expectOverlapRejected(0, 2, dueDate);
            _expectOverlapRejected(0, 1, dueDate);
            _expectOverlapRejected(1, 2, dueDate);
        }
        uint256[] memory ids = registry.getBillIdsForMeter(meterId);
        uint256 active = 0;
        for (uint256 i = 0; i < ids.length; i++) {
            if (!registry.getBill(ids[i]).cancelled) active++;
        }
        assertEq(ids.length, 4);
        assertEq(active, 1);
        // Recancelar uma antiga continua proibido e não mexe na ativa.
        vm.expectRevert(EnergyRegistry.BillAlreadyCancelled.selector);
        registry.cancelBill(ids[0], "de novo");
        assertTrue(_periodMarked(meterId, 0, 2));
    }

    /// @dev Sequência aleatória de criar/cancelar/pagar contra um modelo em memória das cobranças ativas. A cada
    ///      passo, o contrato aceita uma cobrança só se ela não sobrepõe nenhuma ativa, e as estruturas de
    ///      controle (chave exata e marca d'água) refletem exatamente as cobranças ativas.
    function testFuzz_CancelBillKeepsBillingConsistent(uint256 seed) public {
        uint256 readingCount = 7;
        uint256 dueDate = _prepareBillableReadings(meterId, readingCount);
        uint256[] memory ids = new uint256[](24);
        uint256 billCount = 0;

        for (uint256 step = 0; step < 24; step++) {
            uint256 r = uint256(keccak256(abi.encode(seed, step)));
            if (r % 3 == 0 && billCount > 0) {
                uint256 billId = ids[(r >> 8) % billCount];
                EnergyRegistry.Bill memory bill = registry.getBill(billId);
                if (bill.cancelled) vm.expectRevert(EnergyRegistry.BillAlreadyCancelled.selector);
                else if (bill.paid) vm.expectRevert(EnergyRegistry.BillAlreadyPaid.selector);
                registry.cancelBill(billId, "fuzz");
            } else if (r % 7 == 1 && billCount > 0) {
                uint256 billId = ids[(r >> 8) % billCount];
                EnergyRegistry.Bill memory bill = registry.getBill(billId);
                if (!bill.paid && !bill.cancelled) _payBill(billId);
            } else {
                uint256 start = (r >> 16) % (readingCount - 1);
                uint256 end = start + 1 + ((r >> 32) % (readingCount - 1 - start));
                bool overlaps = false;
                for (uint256 i = 0; i < billCount; i++) {
                    EnergyRegistry.Bill memory existing = registry.getBill(ids[i]);
                    if (!existing.cancelled && start < existing.endReadingIndex && existing.startReadingIndex < end) {
                        overlaps = true;
                    }
                }
                if (overlaps) {
                    vm.expectRevert(EnergyRegistry.BillAlreadyExists.selector);
                    registry.createBill(meterId, start, end, dueDate);
                } else {
                    ids[billCount++] = registry.createBill(meterId, start, end, dueDate);
                }
            }

            uint256 expectedUntil = 0;
            for (uint256 i = 0; i < billCount; i++) {
                EnergyRegistry.Bill memory bill = registry.getBill(ids[i]);
                if (!bill.cancelled && bill.endReadingIndex > expectedUntil) expectedUntil = bill.endReadingIndex;
                // Uma chave exata pode ser reutilizada por uma cobrança posterior: vale o estado da ativa, se houver.
                bool activeSamePeriod = false;
                for (uint256 j = 0; j < billCount; j++) {
                    EnergyRegistry.Bill memory other = registry.getBill(ids[j]);
                    if (
                        !other.cancelled && other.startReadingIndex == bill.startReadingIndex
                            && other.endReadingIndex == bill.endReadingIndex
                    ) activeSamePeriod = true;
                }
                assertEq(_periodMarked(meterId, bill.startReadingIndex, bill.endReadingIndex), activeSamePeriod);
            }
            assertEq(_billedUntil(meterId), expectedUntil);
        }
    }

    function test_CancelBillGasGrowsWithMeterBills() public {
        uint256 count = 100;
        uint256 dueDate = _prepareBillableReadings(meterId, count + 1);
        for (uint256 i = 0; i < count; i++) {
            registry.createBill(meterId, i, i + 1, dueDate);
        }
        uint256 gasBefore = gasleft();
        registry.cancelBill(count, "ultima");
        uint256 used = gasBefore - gasleft();
        emit log_named_uint("gas cancelBill com 100 cobrancas", used);
        // Teto folgado: varredura de 100 cobranças, ordem de 1 milhão de gás.
        assertLt(used, 1_500_000);
    }

    // ---- Consentimento do cliente ----

    /// @dev Troca de cliente com a anuência do cliente atual (sem esperar o aviso).
    function _changeCustomer(uint256 targetMeterId, address newCustomer) private {
        registry.proposeMeterCustomer(targetMeterId, newCustomer);
        vm.prank(registry.customerForMeter(targetMeterId));
        registry.acceptMeterCustomerChange(targetMeterId, newCustomer);
    }

    function _registerAuthorized(uint256 version, uint256 securityVersion) private {
        registry.registerFirmware(version, keccak256(abi.encode(version)), securityVersion, "Release notes");
        registry.authorizeFirmware(version);
    }

    function test_RegisterFirmwareStoresDescriptionAndRejectsInvalidOnes() public {
        registry.registerFirmware(10100, bytes32("fw"), 1, "Leitura mais estavel");
        assertEq(registry.getFirmware(10100).description, "Leitura mais estavel");

        vm.expectRevert(EnergyRegistry.DescriptionInvalid.selector);
        registry.registerFirmware(10200, bytes32("fw"), 1, "");

        bytes memory tooLong = new bytes(registry.MAX_DESCRIPTION_LENGTH() + 1);
        vm.expectRevert(EnergyRegistry.DescriptionInvalid.selector);
        registry.registerFirmware(10200, bytes32("fw"), 1, string(tooLong));
    }

    function test_DirectChangesRequireConsentOnceACustomerIsAssigned() public {
        _registerAuthorized(2, 1);
        registry.setMeterCustomer(meterId, customer);

        vm.expectRevert(EnergyRegistry.CustomerConsentRequired.selector);
        registry.setMeterFirmware(meterId, 2);
        vm.expectRevert(EnergyRegistry.CustomerConsentRequired.selector);
        registry.setMeterReportInterval(meterId, 300);
    }

    function test_ProposalsRequireACustomer() public {
        _registerAuthorized(2, 1);
        vm.expectRevert(EnergyRegistry.CustomerNotAssigned.selector);
        registry.proposeMeterFirmware(meterId, 2);
        vm.expectRevert(EnergyRegistry.CustomerNotAssigned.selector);
        registry.proposeMeterReportInterval(meterId, 300);
    }

    function test_CustomerApprovesFirmwareProposal() public {
        _registerAuthorized(2, 1);
        registry.setMeterCustomer(meterId, customer);

        vm.expectEmit(true, true, false, true);
        emit FirmwareUpdateProposed(meterId, 2, 0);
        registry.proposeMeterFirmware(meterId, 2);
        // A proposta sozinha não altera nada do que o dispositivo recebe.
        assertEq(registry.getMeter(meterId).firmwareVersion, 1);
        assertEq(registry.getFirmwareProposal(meterId).version, 2);

        vm.prank(stranger);
        vm.expectRevert(EnergyRegistry.NotMeterCustomer.selector);
        registry.approveMeterFirmware(meterId, 2);

        vm.expectEmit(true, true, true, false);
        emit FirmwareUpdateApproved(meterId, 2, customer);
        vm.prank(customer);
        registry.approveMeterFirmware(meterId, 2);
        assertEq(registry.getMeter(meterId).firmwareVersion, 2);
        assertEq(registry.getFirmwareProposal(meterId).version, 0);

        vm.prank(customer);
        vm.expectRevert(EnergyRegistry.NoPendingProposal.selector);
        registry.approveMeterFirmware(meterId, 2);
    }

    function test_CustomerRejectsFirmwareProposal() public {
        _registerAuthorized(2, 1);
        registry.setMeterCustomer(meterId, customer);
        registry.proposeMeterFirmware(meterId, 2);

        // Nem a distribuidora nem terceiros podem decidir pelo cliente.
        vm.expectRevert(EnergyRegistry.NotMeterCustomer.selector);
        registry.rejectMeterFirmware(meterId, 2);

        vm.expectEmit(true, true, true, false);
        emit FirmwareUpdateRejected(meterId, 2, customer);
        vm.prank(customer);
        registry.rejectMeterFirmware(meterId, 2);
        assertEq(registry.getMeter(meterId).firmwareVersion, 1);
        assertEq(registry.getFirmwareProposal(meterId).version, 0);

        // Uma proposta comum nunca se torna aplicável sem aprovação.
        registry.proposeMeterFirmware(meterId, 2);
        vm.warp(block.timestamp + 365 days);
        vm.expectRevert(EnergyRegistry.NoticePeriodNotElapsed.selector);
        registry.enforceMeterFirmware(meterId);
    }

    function test_SecurityUpdateCannotBeRefusedAndAppliesAfterNotice() public {
        _registerAuthorized(2, 2);
        registry.setMeterCustomer(meterId, customer);
        uint256 enforceableAt = block.timestamp + registry.SECURITY_UPDATE_NOTICE();

        vm.expectEmit(true, true, false, true);
        emit FirmwareUpdateProposed(meterId, 2, enforceableAt);
        registry.proposeMeterFirmware(meterId, 2);

        vm.prank(customer);
        vm.expectRevert(EnergyRegistry.SecurityUpdateMandatory.selector);
        registry.rejectMeterFirmware(meterId, 2);

        vm.warp(enforceableAt - 1);
        vm.prank(stranger);
        vm.expectRevert(EnergyRegistry.NoticePeriodNotElapsed.selector);
        registry.enforceMeterFirmware(meterId);

        vm.warp(enforceableAt);
        vm.expectEmit(true, true, true, false);
        emit FirmwareUpdateEnforced(meterId, 2, stranger);
        vm.prank(stranger);
        registry.enforceMeterFirmware(meterId);
        assertEq(registry.getMeter(meterId).firmwareVersion, 2);
    }

    function test_CustomerMayApproveSecurityUpdateBeforeNotice() public {
        _registerAuthorized(2, 2);
        registry.setMeterCustomer(meterId, customer);
        registry.proposeMeterFirmware(meterId, 2);
        vm.prank(customer);
        registry.approveMeterFirmware(meterId, 2);
        assertEq(registry.getMeter(meterId).firmwareVersion, 2);
    }

    function test_ProposalRulesAndRevalidationOnApproval() public {
        registry.setMeterCustomer(meterId, customer);
        vm.expectRevert(EnergyRegistry.FirmwareAlreadyActive.selector);
        registry.proposeMeterFirmware(meterId, 1);

        registry.registerFirmware(2, bytes32("fw-2"), 1, "Release notes");
        vm.expectRevert(EnergyRegistry.FirmwareNotAuthorized.selector);
        registry.proposeMeterFirmware(meterId, 2);

        vm.prank(stranger);
        vm.expectRevert(EnergyRegistry.NotOwner.selector);
        registry.proposeMeterFirmware(meterId, 2);

        // Revogada entre a proposta e a aprovação: a aprovação revalida e falha.
        registry.authorizeFirmware(2);
        registry.proposeMeterFirmware(meterId, 2);
        registry.revokeFirmware(2);
        vm.prank(customer);
        vm.expectRevert(EnergyRegistry.FirmwareNotAuthorized.selector);
        registry.approveMeterFirmware(meterId, 2);
        assertEq(registry.getMeter(meterId).firmwareVersion, 1);
    }

    function test_DecisionsBindToTheProposalTheCustomerSaw() public {
        _registerAuthorized(2, 1);
        _registerAuthorized(3, 1);
        registry.setMeterCustomer(meterId, customer);

        // O cliente vê a proposta da versão 2; a distribuidora a troca pela 3 antes da decisão ser minerada.
        registry.proposeMeterFirmware(meterId, 2);
        registry.proposeMeterFirmware(meterId, 3);
        vm.startPrank(customer);
        vm.expectRevert(EnergyRegistry.ProposalChanged.selector);
        registry.approveMeterFirmware(meterId, 2);
        vm.expectRevert(EnergyRegistry.ProposalChanged.selector);
        registry.rejectMeterFirmware(meterId, 2);
        vm.stopPrank();
        assertEq(registry.getMeter(meterId).firmwareVersion, 1);
        assertEq(registry.getFirmwareProposal(meterId).version, 3);

        registry.proposeMeterReportInterval(meterId, 300);
        registry.proposeMeterReportInterval(meterId, 600);
        vm.startPrank(customer);
        vm.expectRevert(EnergyRegistry.ProposalChanged.selector);
        registry.approveMeterReportInterval(meterId, 300);
        vm.expectRevert(EnergyRegistry.ProposalChanged.selector);
        registry.rejectMeterReportInterval(meterId, 300);

        // A decisão sobre o que está de fato pendente continua valendo.
        registry.approveMeterFirmware(meterId, 3);
        registry.approveMeterReportInterval(meterId, 600);
        vm.stopPrank();
        assertEq(registry.getMeter(meterId).firmwareVersion, 3);
        assertEq(registry.reportIntervalSeconds(meterId), 600);
    }

    function test_ReportIntervalProposalApproveRejectAndCancel() public {
        registry.setMeterCustomer(meterId, customer);

        vm.expectRevert(EnergyRegistry.ReportIntervalInvalid.selector);
        registry.proposeMeterReportInterval(meterId, 30);

        registry.proposeMeterReportInterval(meterId, 300);
        assertEq(registry.reportIntervalSeconds(meterId), 0);
        vm.prank(customer);
        registry.rejectMeterReportInterval(meterId, 300);
        assertEq(registry.reportIntervalSeconds(meterId), 0);
        assertFalse(registry.getIntervalProposal(meterId).exists);

        registry.proposeMeterReportInterval(meterId, 300);
        vm.prank(stranger);
        vm.expectRevert(EnergyRegistry.NotMeterCustomer.selector);
        registry.approveMeterReportInterval(meterId, 300);
        vm.prank(customer);
        registry.approveMeterReportInterval(meterId, 300);
        assertEq(registry.reportIntervalSeconds(meterId), 300);

        // Propor 0 (voltar ao padrão do firmware) também exige aprovação; o owner pode retirar a proposta.
        registry.proposeMeterReportInterval(meterId, 0);
        _registerAuthorized(2, 1);
        registry.proposeMeterFirmware(meterId, 2);
        vm.prank(stranger);
        vm.expectRevert(EnergyRegistry.NotOwner.selector);
        registry.cancelMeterProposals(meterId);
        registry.cancelMeterProposals(meterId);
        assertFalse(registry.getIntervalProposal(meterId).exists);
        assertEq(registry.getFirmwareProposal(meterId).version, 0);
        vm.prank(customer);
        vm.expectRevert(EnergyRegistry.NoPendingProposal.selector);
        registry.approveMeterReportInterval(meterId, 0);
    }

    // ---- Troca de cliente cancela propostas pendentes (B4) ----

    address private constant NEW_CUSTOMER = address(0xFACE);
    bytes32 private constant PROPOSALS_CANCELLED_TOPIC = keccak256("MeterProposalsCancelled(uint256)");

    /// @dev Associa ou troca o cliente e devolve quantas vezes `MeterProposalsCancelled` foi emitido.
    function _setCustomerCountingCancellations(address newCustomer) private returns (uint256 cancellations) {
        vm.recordLogs();
        address current = registry.customerForMeter(meterId);
        if (current == address(0) || current == newCustomer) registry.setMeterCustomer(meterId, newCustomer);
        else _changeCustomer(meterId, newCustomer);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].topics[0] == PROPOSALS_CANCELLED_TOPIC) cancellations++;
        }
    }

    function test_CustomerChangeCancelsBothPendingProposalsOnce() public {
        registry.setMeterReportInterval(meterId, 3600);
        _registerAuthorized(2, 1);
        registry.setMeterCustomer(meterId, customer);
        registry.proposeMeterFirmware(meterId, 2);
        registry.proposeMeterReportInterval(meterId, 600);

        assertEq(_setCustomerCountingCancellations(NEW_CUSTOMER), 1);
        assertEq(registry.customerForMeter(meterId), NEW_CUSTOMER);
        assertEq(registry.getFirmwareProposal(meterId).version, 0);
        assertFalse(registry.getIntervalProposal(meterId).exists);
        // A troca não altera o firmware ativo nem o período vigente.
        assertEq(registry.getMeter(meterId).firmwareVersion, 1);
        assertEq(registry.reportIntervalSeconds(meterId), 3600);

        // Ninguém aprova a proposta cancelada: nem o cliente novo, nem o antigo.
        vm.startPrank(NEW_CUSTOMER);
        vm.expectRevert(EnergyRegistry.NoPendingProposal.selector);
        registry.approveMeterFirmware(meterId, 2);
        vm.expectRevert(EnergyRegistry.NoPendingProposal.selector);
        registry.rejectMeterFirmware(meterId, 2);
        vm.expectRevert(EnergyRegistry.NoPendingProposal.selector);
        registry.approveMeterReportInterval(meterId, 600);
        vm.stopPrank();
        vm.prank(customer);
        vm.expectRevert(EnergyRegistry.NotMeterCustomer.selector);
        registry.approveMeterFirmware(meterId, 2);
        assertEq(registry.getMeter(meterId).firmwareVersion, 1);
    }

    function test_CustomerChangeCancelsFirmwareProposalAlone() public {
        _registerAuthorized(2, 1);
        registry.setMeterCustomer(meterId, customer);
        registry.proposeMeterFirmware(meterId, 2);

        assertEq(_setCustomerCountingCancellations(NEW_CUSTOMER), 1);
        assertEq(registry.getFirmwareProposal(meterId).version, 0);
    }

    function test_CustomerChangeCancelsIntervalProposalAlone() public {
        registry.setMeterCustomer(meterId, customer);
        registry.proposeMeterReportInterval(meterId, 600);

        assertEq(_setCustomerCountingCancellations(NEW_CUSTOMER), 1);
        assertFalse(registry.getIntervalProposal(meterId).exists);
        assertEq(registry.reportIntervalSeconds(meterId), 0);
    }

    function test_CustomerAssignmentWithoutProposalsEmitsNoCancellation() public {
        // Primeira associação e troca sem propostas pendentes: nenhum cancelamento.
        assertEq(_setCustomerCountingCancellations(customer), 0);
        assertEq(_setCustomerCountingCancellations(NEW_CUSTOMER), 0);
        assertEq(registry.customerForMeter(meterId), NEW_CUSTOMER);
    }

    function test_CustomerChangeCancelsSecurityUpdateAndRestartsNotice() public {
        _registerAuthorized(2, 2);
        registry.setMeterCustomer(meterId, customer);
        registry.proposeMeterFirmware(meterId, 2);
        uint256 originalEnforceableAt = registry.getFirmwareProposal(meterId).enforceableAt;

        assertEq(_setCustomerCountingCancellations(NEW_CUSTOMER), 1);

        // Mesmo depois do prazo original, a proposta cancelada não pode ser aplicada.
        vm.warp(originalEnforceableAt + 1);
        vm.prank(stranger);
        vm.expectRevert(EnergyRegistry.NoPendingProposal.selector);
        registry.enforceMeterFirmware(meterId);
        assertEq(registry.getMeter(meterId).firmwareVersion, 1);

        // Nova proposta para o cliente atual: o aviso de 7 dias recomeça a contar agora.
        registry.proposeMeterFirmware(meterId, 2);
        uint256 newEnforceableAt = registry.getFirmwareProposal(meterId).enforceableAt;
        assertEq(newEnforceableAt, block.timestamp + registry.SECURITY_UPDATE_NOTICE());
        vm.warp(newEnforceableAt - 1);
        vm.prank(stranger);
        vm.expectRevert(EnergyRegistry.NoticePeriodNotElapsed.selector);
        registry.enforceMeterFirmware(meterId);
        vm.warp(newEnforceableAt);
        vm.prank(stranger);
        registry.enforceMeterFirmware(meterId);
        assertEq(registry.getMeter(meterId).firmwareVersion, 2);
    }

    function test_ReassigningSameCustomerKeepsProposalsAndNotice() public {
        _registerAuthorized(2, 2);
        registry.setMeterCustomer(meterId, customer);
        registry.proposeMeterFirmware(meterId, 2);
        registry.proposeMeterReportInterval(meterId, 600);
        EnergyRegistry.FirmwareProposal memory before = registry.getFirmwareProposal(meterId);

        vm.warp(block.timestamp + 1 days);
        assertEq(_setCustomerCountingCancellations(customer), 0);

        EnergyRegistry.FirmwareProposal memory afterReassign = registry.getFirmwareProposal(meterId);
        assertEq(afterReassign.version, before.version);
        assertEq(afterReassign.proposedAt, before.proposedAt);
        assertEq(afterReassign.enforceableAt, before.enforceableAt);
        assertTrue(registry.getIntervalProposal(meterId).exists);
    }

    function test_NewCustomerApprovesFreshProposalsAfterChange() public {
        _registerAuthorized(2, 1);
        registry.setMeterCustomer(meterId, customer);
        registry.proposeMeterFirmware(meterId, 2);
        _changeCustomer(meterId, NEW_CUSTOMER);

        registry.proposeMeterFirmware(meterId, 2);
        registry.proposeMeterReportInterval(meterId, 600);
        vm.startPrank(NEW_CUSTOMER);
        registry.approveMeterFirmware(meterId, 2);
        registry.approveMeterReportInterval(meterId, 600);
        vm.stopPrank();
        assertEq(registry.getMeter(meterId).firmwareVersion, 2);
        assertEq(registry.reportIntervalSeconds(meterId), 600);
    }

    // ---- Cobrança restrita ao período do cliente (SC-4) ----

    function test_BillCannotChargeNewCustomerForPreviousCustomerConsumption() public {
        uint256 dueDate = _prepareBillableReadings(meterId, 3);
        assertEq(registry.customerSinceReadingIndex(meterId), 0);

        // Troca de titular com leituras 1 e 2 ainda não cobradas: elas pertencem ao cliente anterior.
        _changeCustomer(meterId, NEW_CUSTOMER);
        assertEq(registry.customerSinceReadingIndex(meterId), 2);
        vm.expectRevert(EnergyRegistry.ReadingsBeforeCustomerPeriod.selector);
        registry.createBill(meterId, 0, 2, dueDate);
        vm.expectRevert(EnergyRegistry.ReadingsBeforeCustomerPeriod.selector);
        registry.createBill(meterId, 1, 2, dueDate);

        // Do índice de entrada em diante, o consumo é do novo cliente.
        _recordReadingFor(meterId, 2000, block.timestamp + 10);
        uint256 billId = registry.createBill(meterId, 2, 3, dueDate);
        assertEq(registry.getBill(billId).customer, NEW_CUSTOMER);
        assertEq(registry.getBill(billId).consumptionWh, 2000 - 1200);
    }

    function test_ReassigningSameCustomerKeepsBillableReadings() public {
        uint256 dueDate = _prepareBillableReadings(meterId, 3);
        registry.setMeterCustomer(meterId, customer);
        assertEq(registry.customerSinceReadingIndex(meterId), 0);
        registry.createBill(meterId, 0, 2, dueDate);
    }

    function test_CustomerChangeAfterNoticeKeepsNoticeReadingsWithPreviousCustomer() public {
        _prepareBillableReadings(meterId, 2);
        registry.proposeMeterCustomer(meterId, NEW_CUSTOMER);
        // Leituras aceitas durante o aviso ainda são do cliente atual: a entrada do novo só é fixada quando a troca vale.
        _recordReadingFor(meterId, 1500, block.timestamp + 10);
        assertEq(registry.customerSinceReadingIndex(meterId), 0);
        vm.warp(block.timestamp + registry.CUSTOMER_CHANGE_NOTICE());
        registry.applyMeterCustomerChange(meterId);
        assertEq(registry.customerSinceReadingIndex(meterId), 2);

        uint256 dueDate = block.timestamp + 1 days;
        vm.expectRevert(EnergyRegistry.ReadingsBeforeCustomerPeriod.selector);
        registry.createBill(meterId, 0, 2, dueDate);
        _recordReadingFor(meterId, 1800, block.timestamp + 10);
        uint256 billId = registry.createBill(meterId, 2, 3, dueDate);
        assertEq(registry.getBill(billId).customer, NEW_CUSTOMER);
        assertEq(registry.getBill(billId).consumptionWh, 300);
    }

    // ---- Troca de cliente com aviso público (SC-2) ----

    function test_OwnerCannotSwapCustomerSilentlyToApproveItsOwnProposal() public {
        _registerAuthorized(2, 1);
        registry.setMeterCustomer(meterId, customer);

        // O desvio antigo: associar uma carteira da distribuidora, aprovar e devolver o medidor no mesmo bloco.
        vm.expectRevert(EnergyRegistry.CustomerChangeRequiresNotice.selector);
        registry.setMeterCustomer(meterId, address(this));

        registry.proposeMeterCustomer(meterId, address(this));
        assertEq(registry.customerForMeter(meterId), customer);
        vm.expectRevert(EnergyRegistry.CustomerChangeNoticeNotElapsed.selector);
        registry.applyMeterCustomerChange(meterId);
        // Durante o aviso, o cliente atual continua sendo o único que decide.
        registry.proposeMeterFirmware(meterId, 2);
        vm.expectRevert(EnergyRegistry.NotMeterCustomer.selector);
        registry.approveMeterFirmware(meterId, 2);
        assertEq(registry.getMeter(meterId).firmwareVersion, 1);
    }

    function test_CustomerChangeAppliesAfterNoticeOrWithCurrentCustomerConsent() public {
        registry.setMeterCustomer(meterId, customer);
        uint256 effectiveAt = block.timestamp + registry.CUSTOMER_CHANGE_NOTICE();
        registry.proposeMeterCustomer(meterId, NEW_CUSTOMER);
        EnergyRegistry.CustomerChange memory change = registry.getCustomerChange(meterId);
        assertEq(change.customer, NEW_CUSTOMER);
        assertEq(change.effectiveAt, effectiveAt);

        vm.warp(effectiveAt - 1);
        vm.prank(stranger);
        vm.expectRevert(EnergyRegistry.CustomerChangeNoticeNotElapsed.selector);
        registry.applyMeterCustomerChange(meterId);

        vm.warp(effectiveAt);
        vm.prank(stranger);
        registry.applyMeterCustomerChange(meterId);
        assertEq(registry.customerForMeter(meterId), NEW_CUSTOMER);
        assertEq(registry.getCustomerChange(meterId).customer, address(0));

        // Com a anuência do cliente atual, a troca vale na hora; só ele pode aceitar.
        registry.proposeMeterCustomer(meterId, customer);
        vm.prank(customer);
        vm.expectRevert(EnergyRegistry.NotMeterCustomer.selector);
        registry.acceptMeterCustomerChange(meterId, customer);
        // A aceitação fica presa à carteira que o cliente viu: uma troca substituída não é aceita por engano.
        vm.prank(NEW_CUSTOMER);
        vm.expectRevert(EnergyRegistry.ProposalChanged.selector);
        registry.acceptMeterCustomerChange(meterId, stranger);
        vm.prank(NEW_CUSTOMER);
        registry.acceptMeterCustomerChange(meterId, customer);
        assertEq(registry.customerForMeter(meterId), customer);
    }

    function test_CustomerChangeRulesAndCancellation() public {
        vm.expectRevert(EnergyRegistry.CustomerNotAssigned.selector);
        registry.proposeMeterCustomer(meterId, customer);

        registry.setMeterCustomer(meterId, customer);
        // Reafirmar o cliente atual continua permitido e sem efeito.
        registry.setMeterCustomer(meterId, customer);
        vm.expectRevert(EnergyRegistry.ZeroAddress.selector);
        registry.proposeMeterCustomer(meterId, address(0));
        vm.expectRevert(EnergyRegistry.CustomerChangeRequiresNotice.selector);
        registry.proposeMeterCustomer(meterId, customer);
        vm.prank(stranger);
        vm.expectRevert(EnergyRegistry.NotOwner.selector);
        registry.proposeMeterCustomer(meterId, NEW_CUSTOMER);

        vm.expectRevert(EnergyRegistry.NoPendingCustomerChange.selector);
        registry.cancelMeterCustomerChange(meterId);
        vm.prank(customer);
        vm.expectRevert(EnergyRegistry.NoPendingCustomerChange.selector);
        registry.acceptMeterCustomerChange(meterId, NEW_CUSTOMER);

        registry.proposeMeterCustomer(meterId, NEW_CUSTOMER);
        vm.prank(stranger);
        vm.expectRevert(EnergyRegistry.NotOwner.selector);
        registry.cancelMeterCustomerChange(meterId);
        registry.cancelMeterCustomerChange(meterId);
        vm.warp(block.timestamp + registry.CUSTOMER_CHANGE_NOTICE());
        vm.expectRevert(EnergyRegistry.NoPendingCustomerChange.selector);
        registry.applyMeterCustomerChange(meterId);
        assertEq(registry.customerForMeter(meterId), customer);
    }

    // ---- Substituição de versão revogada (SC-3) ----

    function test_RevokedActiveVersionReplacementIsMandatoryAndUnblocksReadings() public {
        _registerAuthorized(2, 1);
        registry.setMeterCustomer(meterId, customer);
        _recordReading(10, block.timestamp);

        // A versão ativa é revogada: leituras passam a ser rejeitadas até o medidor mudar de versão.
        registry.revokeFirmware(1);
        uint256 blockedAt = block.timestamp + 1;
        bytes32 dataHash = registry.computeDataHash(meterId, blockedAt, 220000, 1000, 220000000, 20, 1000, 2, false);
        vm.prank(oracle);
        vm.expectRevert(EnergyRegistry.FirmwareNotAuthorized.selector);
        registry.recordReading(meterId, blockedAt, 220000, 1000, 220000000, 20, 1000, 2, false, dataHash);

        // A substituta tem o mesmo securityVersion, mas é obrigatória: recusar deixaria o medidor sem saída.
        uint256 enforceableAt = block.timestamp + registry.SECURITY_UPDATE_NOTICE();
        vm.expectEmit(true, true, false, true);
        emit FirmwareUpdateProposed(meterId, 2, enforceableAt);
        registry.proposeMeterFirmware(meterId, 2);
        vm.prank(customer);
        vm.expectRevert(EnergyRegistry.SecurityUpdateMandatory.selector);
        registry.rejectMeterFirmware(meterId, 2);

        vm.warp(enforceableAt - 1);
        vm.prank(stranger);
        vm.expectRevert(EnergyRegistry.NoticePeriodNotElapsed.selector);
        registry.enforceMeterFirmware(meterId);

        vm.warp(enforceableAt);
        vm.prank(stranger);
        registry.enforceMeterFirmware(meterId);
        assertEq(registry.getMeter(meterId).firmwareVersion, 2);
        _recordReading(20, block.timestamp);
        assertEq(registry.getReadingCount(meterId), 2);
    }

    function test_ReplacementOfAuthorizedVersionStaysOptional() public {
        _registerAuthorized(2, 1);
        registry.setMeterCustomer(meterId, customer);
        // Com a versão ativa ainda liberada, a mesma proposta continua dependendo da aprovação do cliente.
        registry.proposeMeterFirmware(meterId, 2);
        assertEq(registry.getFirmwareProposal(meterId).enforceableAt, 0);
        vm.prank(customer);
        registry.rejectMeterFirmware(meterId, 2);
        assertEq(registry.getMeter(meterId).firmwareVersion, 1);
    }

    function test_CustomerMayApproveRevokedVersionReplacementBeforeNotice() public {
        _registerAuthorized(2, 1);
        registry.setMeterCustomer(meterId, customer);
        registry.revokeFirmware(1);
        registry.proposeMeterFirmware(meterId, 2);
        vm.prank(customer);
        registry.approveMeterFirmware(meterId, 2);
        assertEq(registry.getMeter(meterId).firmwareVersion, 2);
    }
}
