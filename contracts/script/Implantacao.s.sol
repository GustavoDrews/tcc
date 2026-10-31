// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.13;

import {Script} from "forge-std/Script.sol";
import {RegistroEnergia} from "../src/RegistroEnergia.sol";

contract ImplantacaoScript is Script {
    function run() external returns (RegistroEnergia registro) {
        vm.startBroadcast();
        registro = new RegistroEnergia();
        vm.stopBroadcast();
    }
}
