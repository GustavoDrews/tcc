# Oracle MVP

Backend service that receives readings over mandatory mTLS and publishes them to the existing `EnergyRegistry` contract. Initial enrollment uses a separate HTTPS bootstrap listener.

Flow:

```text
HTTPS + mTLS POST /readings -> on-chain identity -> Ed25519 -> viem -> EnergyRegistry
HTTPS POST /enrollment (bootstrap) -> token + Ed25519 proof + TLS CSR
```

The service verifies Ed25519 signatures from registered ESP32 devices before contacting the contract.
It still does not implement database storage, OTA, or dApps.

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
ORACLE_ENROLLMENT_PORT=3002
ORACLE_BIND_HOST=0.0.0.0
TLS_CERT_PATH=./certs/server.crt
TLS_KEY_PATH=./certs/server.key
TLS_CLIENT_CA_PATH=./certs/client-ca.crt
ORACLE_ENROLLMENT_TOKEN_PATH=./data/enrollment-tokens.json
ORACLE_ENROLLMENT_TOKEN_TTL_SECONDS=900
ORACLE_ENROLLMENT_CSR_DIR=./data/client-csrs
# Optional: how long a request waits for the receipt before answering 504 (the transaction is kept).
ORACLE_TRANSACTION_TIMEOUT_MS=30000
```

`ORACLE_PRIVATE_KEY` is never logged or returned. The wallet address is printed at startup.

### Fonte de verdade da identidade

`EnergyRegistry` is the permanent source of truth for `meterId`, `deviceId`, Ed25519 `publicKey`, and active status. The owner registers a meter/device ID; an authorized Oracle writes its first public key using `provisionDevice`. Oracle reads the current meter directly from the contract for every enrollment and reading. It does not keep an identity registry or cache.

`deviceIdentity` is an existing administrative field and is not the Ed25519 public key. The contract's `publicKey == bytes32(0)` means `UNPROVISIONED`; a nonzero key means `PROVISIONED`. Provisioning is immutable through this interface. To change identity in development, deploy a fresh contract and enroll a fresh device identity.

Enrollment tokens are temporary bootstrap credentials, not a device registry. The CLI stores only SHA-256 token hashes, meter IDs and expiration timestamps in `services/oracle/data/enrollment-tokens.json`; the directory is ignored by Git. Default validity is 900 seconds. Creating a new token for a meter invalidates its previous pending token. The token is removed after the confirmed on-chain provisioning transaction.

Numeric reading fields may be JSON safe integers or decimal strings. Decimal strings are recommended for values that may exceed JavaScript's safe integer range.

The request includes `meterId`; Oracle verifies that the presented `deviceId` matches the meter's on-chain `bytes32` value. A device ID is a label, not an authenticator: readings are accepted only when their Ed25519 signature verifies against the on-chain public key and the meter is active and provisioned.

`ORACLE_PORT` is the readings listener and requires a trusted client certificate on every connection. `ORACLE_ENROLLMENT_PORT` is a distinct server-authenticated HTTPS bootstrap listener restricted to `/enrollment`; it does not accept readings. Use distinct port values.

The Oracle presents the existing Server CA-signed certificate. Its SAN must match every ESP32 address; if the LAN IP changes, regenerate with a new `CERT_SAN` value. The ESP32 trusts Server CA. Oracle trusts only the separate public Client CA at `TLS_CLIENT_CA_PATH`.

Generate a local CA and server certificate with OpenSSL:

```sh
CERT_SAN='IP:192.168.0.110,DNS:oracle.local' ./scripts/generate-dev-certs.sh
```

The script refuses to overwrite existing certificates. Server CA and server private keys remain ignored by Git. Copy only public `certs/ca.crt` into the firmware trust anchor. Generate Client CA once on an administrator workstation:

```sh
CLIENT_CA_OUTPUT_DIR="$HOME/.local/share/tcc-client-ca" npm run tls:client-ca
install -m 644 "$HOME/.local/share/tcc-client-ca/client-ca.crt" ./certs/client-ca.crt
```

The Client CA private key stays under `$HOME/.local/share/tcc-client-ca` on the administrator workstation; never copy it to Oracle runtime, firmware, contract, or Git. Copy only public `client-ca.crt` to Oracle runtime.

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

With both Oracle listeners running and its account authorized, create a one-time token:

```sh
npm run enrollment:create -- --meter-id 1
```

The command rejects missing, inactive or already-provisioned meters. It prints a 256-bit token once. In the ESP32 Serial Monitor, send `e:<token>` followed by Enter. The ESP32 creates and persists its separate P-256 TLS private key, generates a CSR with `CN=<deviceId>` and URI SAN `urn:tcc:device:<deviceId>`, then sends CSR, `deviceId`, `meterId`, Ed25519 public key, token and proof over the bootstrap HTTPS listener. Neither private key is sent. Ed25519 enrollment proof uses transcript version `tcc-enrollment-v2` and includes SHA-256 of the exact CSR. Oracle verifies token, CSR signature/SAN, chain identity and proof, then provisions Ed25519 on-chain and stores the public CSR in ignored `data/client-csrs/` with restrictive permissions.

Sign CSR offline on the administrator workstation, not in Oracle runtime:

```sh
CLIENT_CA_DIR="$HOME/.local/share/tcc-client-ca" npm run tls:sign-client-csr -- ./data/client-csrs/meter-1.csr ESP-001 /tmp/ESP-001.crt
```

The signer verifies CSR self-signature and exact URI SAN, issues a clientAuth certificate with Client CA and prints a `c:<base64-certificate>` import command. Send that public certificate command in Serial Monitor. Firmware checks the certificate public key matches its persisted TLS private key and its CN matches configured device ID, then stores certificate and `TLS_PROVISIONED` in NVS. The server enforces URI SAN identity on every reading request.

If chain enrollment completed but certificate issuance/import failed, mint a replacement token without changing the on-chain Ed25519 identity:

```sh
npm run enrollment:create -- --meter-id 1 --tls-only
```

Send `e:<token>` again. Oracle requires the same on-chain Ed25519 public key and a fresh valid CSR proof; no second `provisionDevice` transaction occurs. The client certificate is never used for enrollment bootstrap.

Use a newly deployed development contract and deliberately erased ESP32 NVS to reset a prototype. Both sides must be reset together; clearing the device key while retaining its on-chain registration makes enrollment with the new key correctly fail. There is no production identity-reset operation.

## Submit reading

```sh
# TEST_CLIENT_KEY belongs to a separate administrative test client, never the ESP32.
curl --cacert ./certs/ca.crt --cert "$TEST_CLIENT_CERT" --key "$TEST_CLIENT_KEY" \
  -i -X POST https://127.0.0.1:3001/readings \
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
  "status": "recorded",
  "transactionHash": "0x...",
  "deviceId": "ESP-001",
  "sequence": "1"
}
```

Resending the exact reading that is already the latest confirmed one (same meter, `sequence` and `dataHash`) returns HTTP 200 with `"status": "already-recorded"` and `"transactionHash": null`, without a new transaction. This is the only conflict treated as success; the Oracle re-reads `getMeter`/`getLatestReading` on-chain before answering, so it also holds after an Oracle restart.

| Status | Meaning | Device action |
|---|---|---|
| 201 / 200 | Confirmed on-chain | done |
| 502 / 504 | Unknown outcome (RPC error, receipt not seen within `ORACLE_TRANSACTION_TIMEOUT_MS`); the transaction may still be mined | resend the same payload |
| 409 | Different reading with the same `sequence`, `sequence` behind the confirmed state, non-increasing timestamp, decreasing `energyWh` | drop the payload |
| 422 | Identity/signature/validation error or contract revert (error name in `error`) | drop the payload |

While a submitted transaction is still pending, a resend of the same reading waits on that transaction instead of broadcasting another (per-process, best effort; correctness comes from the on-chain re-read). Full protocol: [`docs/protocol/esp32-oracle.md`](../../docs/protocol/esp32-oracle.md#respostas-do-oracle-e-reenvio).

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

Unit tests run without a blockchain (validation, Ed25519, enrollment, and `test/reconciliation.test.ts`, which injects a fake viem client to cover receipt timeouts, retries while a transaction is pending, a transaction dropped by the node, sequence conflicts and revert classification):

```sh
npm test
```

`npm test` never loads the Anvil suite. The integration suite uses a real Anvil RPC, deploys `EnergyRegistry`, configures meters and firmware, starts separate bootstrap and mTLS listeners with distinct ephemeral CAs, verifies CSR enrollment, client certificate rejection cases, TLS-only reenrollment, then verifies reading receipts/events/hash:

```sh
cd ../../contracts && forge build && cd ../services/oracle
anvil --port 18545 --silent &
ORACLE_RPC_URL=http://127.0.0.1:18545 npm run test:integration
```

Use a dedicated, ephemeral Anvil: the suite advances chain time and switches automine off to produce a real confirmation timeout. It fails (never skips) when the node is unreachable. It uses Anvil's first two default private keys and does not modify contract source files. CI runs it in `.github/workflows/ci.yml`.

The suite also verifies missing, untrusted, expired, unknown-device and malformed-identity client certificates; payload identity mismatch; invalid Ed25519; expired/reused token; key replacement; plain HTTP bootstrap rejection; sequence and tamper behavior. Readings without a trusted client certificate fail during TLS before HTTP reaches the route.

Periodic-summary scenario (meter `ESP-004`): five daily summaries with exactly one Oracle transaction each and exact energy conservation over `EnergySummaryRecorded`; an exact resend acknowledged with 200 by a fresh Oracle instance; older/conflicting resends rejected with 409; decreasing counter rejected before any transaction; a real receipt timeout (automine off) answered with 504 twice with a single transaction in the mempool, then 200 once mined; an immediate tamper reading mid-period with the latch kept afterwards; revoked firmware rejected with 422; and a bill created from two daily snapshots.

## Troubleshooting

- `Missing required configuration`: check `.env` names and start command directory.
- `EnergyRegistry has no bytecode`: deployment address is wrong or belongs to another network.
- `Oracle wallet ... is not authorized`: call `authorizeOracle` from the contract owner.
- `meter is inactive` or `meter has no firmware configured`: activate the meter and complete firmware registration/authorization/association.
- `InvalidMeter()`: use an existing `meterId`.
- `SequenceNotIncreasing()` or `TimestampInvalid()`: send strictly increasing sequence and timestamp values.
- `energy counter decreased` / `EnergyCounterDecreased()`: the device counter is below `Meter.lastEnergyWh` on-chain (for example, device NVS restored from an older backup).
- `transaction confirmation timed out`: not a failure; resend the same reading. Tune `ORACLE_TRANSACTION_TIMEOUT_MS` (default `30000`) for slower networks.
- `PowerFactorInvalid()`: use a value from 0 through 1000.
- `DataHashMismatch()`: the service computes the hash; check that request fields match the contract ABI and units.

## TLS model and limitations

TLS authenticates the Oracle server and protects confidentiality/transport integrity. mTLS additionally authenticates the ESP32 TLS key against Client CA. Its certificate URI SAN maps to `deviceId`; Oracle resolves that ID in `EnergyRegistry`, requires an active/provisioned meter, matches payload identity, then independently verifies Ed25519 against the on-chain application public key. Sequence and tamper checks remain unchanged.

Server CA and Client CA are separate trust domains. Oracle runtime receives only the public Client CA certificate; its private key stays with the administrative signer. The TLS private key is distinct from Ed25519 and persists in ESP32 NVS. NVS is not hardware-backed: physical extraction of either device private key, malicious firmware, Secure Boot, Flash Encryption, OTA/anti-rollback, secure element, automated rotation and industrial PKI remain out of scope. mTLS does not protect keys at rest.
