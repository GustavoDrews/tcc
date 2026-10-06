# Oracle MVP

Backend service that receives an energy reading over HTTPS and publishes it to the existing `EnergyRegistry` contract.

Flow:

```text
HTTPS POST /readings -> validation -> viem -> EnergyRegistry -> Anvil/EVM
```

The service verifies Ed25519 signatures from registered ESP32 devices before contacting the contract.
It still does not implement database storage, mTLS, OTA, or dApps.

## Requirements

- Node.js 24 or compatible modern Node.js
- npm
- Foundry (`forge` and `anvil`)
- An authorized Oracle wallet funded with native gas

The service uses the ABI generated in `packages/abi`. The Solidity contract remains the source of truth.

## Install

From this directory:

```sh
npm install
```

## Configuration

Copy `.env.example` to `.env` and set:

```dotenv
ORACLE_RPC_URL=http://127.0.0.1:8545
ORACLE_PRIVATE_KEY=0x...
ENERGY_REGISTRY_ADDRESS=0x...
ORACLE_PORT=3001
ORACLE_BIND_HOST=0.0.0.0
TLS_CERT_PATH=./certs/server.crt
TLS_KEY_PATH=./certs/server.key
ORACLE_DEVICE_REGISTRY_PATH=./devices.json
```

`ORACLE_PRIVATE_KEY` is never logged or returned. The wallet address is printed at startup.

Copy `devices.example.json` to `devices.json` and replace its public key with the key printed by the ESP32.
The registry contains no private keys and maps `deviceId` to `meterId` and Ed25519 public key.

Numeric reading fields may be JSON safe integers or decimal strings. Decimal strings are recommended for values that may exceed JavaScript's safe integer range.

The request includes `meterId` because the current contract has no `deviceId -> meterId` lookup. `deviceId` is encoded as UTF-8 into 32 bytes and must match the registered meter.

The endpoint is HTTPS only. The server certificate must contain a SAN matching every address used by the ESP32. If the LAN IP changes, regenerate the certificate with a new `CERT_SAN` value.

Generate a local CA and server certificate with OpenSSL:

```sh
CERT_SAN='IP:192.168.0.110,DNS:oracle.local' ./scripts/generate-dev-certs.sh
```

The script refuses to overwrite existing certificates. CA and server private keys remain ignored by Git. Copy only public `certs/ca.crt` into the firmware trust anchor.

## Local Anvil workflow

Start Anvil in one terminal:

```sh
anvil
```

Use the owner private key printed by Anvil for deployment and administrative calls. From `contracts/`, deploy the unchanged contract:

```sh
forge script script/Deploy.s.sol \
  --broadcast \
  --rpc-url http://127.0.0.1:8545 \
  --private-key "$ANVIL_OWNER_KEY"
```

Set the deployed address in `ENERGY_REGISTRY_ADDRESS`. Set Oracle private key to a different funded Anvil account. Print its address with:

```sh
cast wallet address --private-key "$ORACLE_PRIVATE_KEY"
```

The owner must authorize that address. The owner must also register a meter and configure authorized firmware before readings can be recorded:

```sh
cast send "$ENERGY_REGISTRY_ADDRESS" \
  "authorizeOracle(address)" "$ORACLE_ADDRESS" \
  --private-key "$ANVIL_OWNER_KEY" --rpc-url http://127.0.0.1:8545

cast send "$ENERGY_REGISTRY_ADDRESS" \
  "registerMeter(bytes32,bytes32)" \
  "$(cast to-bytes32 ESP-001)" "$(cast to-bytes32 identity-001)" \
  --private-key "$ANVIL_OWNER_KEY" --rpc-url http://127.0.0.1:8545

cast send "$ENERGY_REGISTRY_ADDRESS" \
  "registerFirmware(uint256,bytes32,uint256)" 1 \
  "$(cast to-bytes32 firmware-1)" 1 \
  --private-key "$ANVIL_OWNER_KEY" --rpc-url http://127.0.0.1:8545

cast send "$ENERGY_REGISTRY_ADDRESS" \
  "authorizeFirmware(uint256)" 1 \
  --private-key "$ANVIL_OWNER_KEY" --rpc-url http://127.0.0.1:8545

cast send "$ENERGY_REGISTRY_ADDRESS" \
  "setMeterFirmware(uint256,uint256)" 1 1 \
  --private-key "$ANVIL_OWNER_KEY" --rpc-url http://127.0.0.1:8545
```

Then start the service:

```sh
cp .env.example .env
# edit .env with deployed address and keys
npm run dev
```

Expected startup logs include HTTPS bind address, Oracle wallet and contract address, never private keys.

## Submit reading

```sh
curl --cacert ./certs/ca.crt -i -X POST https://127.0.0.1:3001/readings \
  -H 'Content-Type: application/json' \
  -d '{
    "meterId": 1,
    "deviceId": "ESP-001",
    "sequence": 1,
    "timestamp": 1791234567,
    "voltageMv": 220000,
    "currentMa": 1250,
    "activePowerMw": 270000,
    "energyWh": 12543,
    "powerFactor": 981,
    "tamperDetected": false,
    "signature": "0x<64-byte Ed25519 signature>"
  }'
```

Oracle reconstructs canonical bytes, hashes with SHA-256, verifies signature, then computes the contract's
`keccak256(abi.encode(...))` data hash. Requests with unknown devices, altered fields, invalid signatures,
or reused sequences are rejected before blockchain submission.

Successful response is HTTP 201:

```json
{
  "success": true,
  "transactionHash": "0x...",
  "deviceId": "ESP-001",
  "sequence": "1"
}
```

The timestamp must be greater than the meter's previous timestamp and no more than five minutes ahead of the chain timestamp. `powerFactor` must be from 0 through 1000.

## Verify on-chain

```sh
cast call "$ENERGY_REGISTRY_ADDRESS" \
  "getLatestReading(uint256)" 1 \
  --rpc-url http://127.0.0.1:8545

cast logs --rpc-url http://127.0.0.1:8545 \
  --address "$ENERGY_REGISTRY_ADDRESS" \
  'ReadingRecorded(uint256,uint256,uint256,bytes32,bool)'
```

The returned reading must contain the submitted values. `ReadingRecorded` contains meter ID, sequence, timestamp, canonical data hash, and tamper state.

## Tests

Validation tests run without a blockchain:

```sh
npm test
```

The integration suite uses the real Anvil RPC, deploys `EnergyRegistry`, configures a meter and firmware, starts the HTTPS server with ephemeral certificates, and verifies the receipt, event, hash, and stored reading:

```sh
cd ../../contracts
forge build
cd ../services/oracle
npm run test:integration
```

Anvil must already be running on `http://127.0.0.1:8545`. The integration test uses Anvil's first two default private keys and does not modify contract source files.

The integration suite also verifies that an untrusted CA fails the TLS handshake before `POST /readings` reaches the Oracle. Plain `http://` on port `3001` is not supported.

## Troubleshooting

- `Missing required configuration`: check `.env` names and start command directory.
- `EnergyRegistry has no bytecode`: deployment address is wrong or belongs to another network.
- `Oracle wallet ... is not authorized`: call `authorizeOracle` from the contract owner.
- `meter is inactive` or `meter has no firmware configured`: activate the meter and complete firmware registration/authorization/association.
- `InvalidMeter()`: use an existing `meterId`.
- `SequenceNotIncreasing()` or `TimestampInvalid()`: send strictly increasing sequence and timestamp values.
- `PowerFactorInvalid()`: use a value from 0 through 1000.
- `DataHashMismatch()`: the service computes the hash; check that request fields match the contract ABI and units.

## TLS model and limitations

TLS authenticates the Oracle server and protects confidentiality and transport integrity. Ed25519 plus canonical serialization and SHA-256 authenticate the device measurement itself. TLS does not replace device signatures.

Development uses a local CA and LAN certificate. Production requires trusted certificate issuance, key protection and rotation. This stage does not implement mTLS, secure enrollment, Secure Boot, Flash Encryption, secure OTA, anti-rollback or physical private-key protection.
