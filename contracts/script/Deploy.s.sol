// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.13;

import {Script} from "forge-std/Script.sol";
import {EnergyRegistry} from "../src/EnergyRegistry.sol";

contract DeployScript is Script {
    function run() external returns (EnergyRegistry registry) {
        vm.startBroadcast();
        registry = new EnergyRegistry();
        vm.stopBroadcast();
    }
}
