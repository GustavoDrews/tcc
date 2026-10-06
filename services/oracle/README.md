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
ORACLE_ENROLLMENT_TOKEN_PATH=./data/enrollment-tokens.json
ORACLE_ENROLLMENT_TOKEN_TTL_SECONDS=900
```

`ORACLE_PRIVATE_KEY` is never logged or returned. The wallet address is printed at startup.

### Fonte de verdade da identidade

`EnergyRegistry` is the permanent source of truth for `meterId`, `deviceId`, Ed25519 `publicKey`, and active status. The owner registers a meter/device ID; an authorized Oracle writes its first public key using `provisionDevice`. Oracle reads the current meter directly from the contract for every enrollment and reading. It does not keep an identity registry or cache.

`deviceIdentity` is an existing administrative field and is not the Ed25519 public key. The contract's `publicKey == bytes32(0)` means `UNPROVISIONED`; a nonzero key means `PROVISIONED`. Provisioning is immutable through this interface. To change identity in development, deploy a fresh contract and enroll a fresh device identity.

Enrollment tokens are temporary bootstrap credentials, not a device registry. The CLI stores only SHA-256 token hashes, meter IDs and expiration timestamps in `services/oracle/data/enrollment-tokens.json`; the directory is ignored by Git. Default validity is 900 seconds. Creating a new token for a meter invalidates its previous pending token. The token is removed after the confirmed on-chain provisioning transaction.

Numeric reading fields may be JSON safe integers or decimal strings. Decimal strings are recommended for values that may exceed JavaScript's safe integer range.

The request includes `meterId`; Oracle verifies that the presented `deviceId` matches the meter's on-chain `bytes32` value. A device ID is a label, not an authenticator: readings are accepted only when their Ed25519 signature verifies against the on-chain public key and the meter is active and provisioned.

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

The owner must authorize that address. The owner must also register a meter and configure authorized firmware before readings can be recorded. Use the exact device ID expected by firmware:

```sh
cast send "$ENERGY_REGISTRY_ADDRESS" \
  "authorizeOracle(address)" "$ORACLE_ADDRESS" \
  --private-key "$ANVIL_OWNER_KEY" --rpc-url http://127.0.0.1:8545

cast send "$ENERGY_REGISTRY_ADDRESS" \
  "registerMeter(bytes32,bytes32)" \
  "$(cast format-bytes32-string ESP-001)" "$(cast format-bytes32-string identity-001)" \
  --private-key "$ANVIL_OWNER_KEY" --rpc-url http://127.0.0.1:8545

cast send "$ENERGY_REGISTRY_ADDRESS" \
  "registerFirmware(uint256,bytes32,uint256)" 1 \
  "$(cast format-bytes32-string firmware-1)" 1 \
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

### Enroll an ESP32

With the Oracle running and its account authorized, create a one-time token:

```sh
npm run enrollment:create -- --meter-id 1
```

The command rejects missing, inactive or already-provisioned meters. It prints a 256-bit token once. In the ESP32 Serial Monitor, send `e:<token>` followed by Enter. The device sends `deviceId`, `meterId`, its existing Ed25519 public key, token and an Ed25519 proof of possession to `POST /enrollment` over verified HTTPS. Private key is never sent. Oracle checks token/expiry, on-chain meter state and device ID, proof signature and Oracle authorization, then calls `provisionDevice`; token is consumed after the receipt succeeds. Firmware stores `PROVISIONED` in NVS only after HTTP 201 and reuses the same key after reboot.

Use a newly deployed development contract and deliberately erased ESP32 NVS to reset a prototype. Both sides must be reset together; clearing the device key while retaining its on-chain registration makes enrollment with the new key correctly fail. There is no production identity-reset operation.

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

The integration suite uses the real Anvil RPC, deploys `EnergyRegistry`, configures meters and firmware, starts HTTPS with ephemeral certificates, verifies one-time enrollment and on-chain identity, then verifies reading receipts, events, hash and stored reading:

```sh
cd ../../contracts
forge build
cd ../services/oracle
npm run test:integration
```

Anvil must already be running on `http://127.0.0.1:8545`. The integration test uses Anvil's first two default private keys and does not modify contract source files.

The integration suite also verifies expired/reused token rejection, key replacement rejection, plain HTTP rejection and an untrusted CA failure before the request reaches Oracle. Plain `http://` is not supported.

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

Development uses a local CA and LAN certificate. Production requires trusted certificate issuance and key protection. Enrollment establishes an on-chain Ed25519 identity, but does not protect against physical private-key extraction or malicious firmware. This stage does not implement mTLS, Secure Boot, Flash Encryption, secure OTA, anti-rollback or secure-element storage. The identity/provisioning flow leaves room for a future client certificate without implementing mTLS now.
