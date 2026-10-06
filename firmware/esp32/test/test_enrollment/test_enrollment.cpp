#include <unity.h>

#include "../../src/enrollment_protocol.h"
#include "../../src/enrollment_protocol.cpp"
#include "../../src/provisioning_state.h"
#include "../../src/provisioning_state.cpp"

class FakeProvisioningStorage : public ProvisioningStateStorage {
public:
    bool read(uint8_t &value, bool &found) override {
        value = status;
        found = hasStatus;
        return readSucceeds;
    }

    bool write(uint8_t value) override {
        if (!writeSucceeds) return false;
        status = value;
        hasStatus = true;
        return true;
    }

    uint8_t status = 0;
    bool hasStatus = false;
    bool readSucceeds = true;
    bool writeSucceeds = true;
    uint8_t publicKey[32] = { 0x01, 0x02, 0x03 };
};

void test_initial_state_is_unprovisioned() {
    FakeProvisioningStorage storage;
    ProvisioningState state;

    TEST_ASSERT_TRUE(state.begin(storage));
    TEST_ASSERT_TRUE(state.isReady());
    TEST_ASSERT_FALSE(state.isProvisioned());
}

void test_provisioning_state_survives_reboot_without_changing_key() {
    FakeProvisioningStorage storage;
    ProvisioningState beforeReboot;
    TEST_ASSERT_TRUE(beforeReboot.begin(storage));
    TEST_ASSERT_TRUE(beforeReboot.markProvisioned());
    const uint8_t expectedKey[] = { 0x01, 0x02, 0x03 };

    ProvisioningState afterReboot;
    TEST_ASSERT_TRUE(afterReboot.begin(storage));
    TEST_ASSERT_TRUE(afterReboot.isProvisioned());
    TEST_ASSERT_EQUAL_UINT8_ARRAY(expectedKey, storage.publicKey, sizeof(expectedKey));
}

void test_tls_provisioning_state_survives_reboot() {
    FakeProvisioningStorage storage;
    ProvisioningState beforeReboot;
    TEST_ASSERT_TRUE(beforeReboot.begin(storage));
    TEST_ASSERT_TRUE(beforeReboot.markProvisioned());
    TEST_ASSERT_TRUE(beforeReboot.markTlsProvisioned());

    ProvisioningState afterReboot;
    TEST_ASSERT_TRUE(afterReboot.begin(storage));
    TEST_ASSERT_TRUE(afterReboot.isProvisioned());
    TEST_ASSERT_TRUE(afterReboot.isTlsProvisioned());
}

void test_tls_state_cannot_skip_ed25519_provisioning() {
    FakeProvisioningStorage storage;
    ProvisioningState state;
    TEST_ASSERT_TRUE(state.begin(storage));
    TEST_ASSERT_FALSE(state.markTlsProvisioned());
    TEST_ASSERT_FALSE(state.isTlsProvisioned());
}

void test_failed_persistence_does_not_mark_provisioned() {
    FakeProvisioningStorage storage;
    storage.writeSucceeds = false;
    ProvisioningState state;
    TEST_ASSERT_TRUE(state.begin(storage));
    TEST_ASSERT_FALSE(state.markProvisioned());
    TEST_ASSERT_FALSE(state.isProvisioned());
}

void test_enrollment_payload_contains_public_identity_only() {
    const std::string token(64, 'a');
    const std::string publicKey = "0x" + std::string(64, '1');
    const std::string proof = "0x" + std::string(128, '2');
    const std::string csr = "-----BEGIN CERTIFICATE REQUEST-----\npublic csr bytes\n-----END CERTIFICATE REQUEST-----";
    const std::string payload = buildEnrollmentPayload(1, "ESP32-001", publicKey, token, proof, csr);

    TEST_ASSERT_TRUE(payload.find("\"deviceId\":\"ESP32-001\"") != std::string::npos);
    TEST_ASSERT_TRUE(payload.find("\"meterId\":1") != std::string::npos);
    TEST_ASSERT_TRUE(payload.find("\"publicKey\":\"" + publicKey + "\"") != std::string::npos);
    TEST_ASSERT_TRUE(payload.find("\"enrollmentToken\":\"" + token + "\"") != std::string::npos);
    TEST_ASSERT_TRUE(payload.find("\"proof\":\"" + proof + "\"") != std::string::npos);
    TEST_ASSERT_TRUE(payload.find("\"tlsCsr\":\"-----BEGIN CERTIFICATE REQUEST-----\\u000apublic csr bytes") != std::string::npos);
    TEST_ASSERT_TRUE(payload.find("privateKey") == std::string::npos);
}

void test_canonical_enrollment_and_token_normalization() {
    std::string normalized;
    TEST_ASSERT_TRUE(normalizeEnrollmentToken(std::string(64, 'A'), normalized));
    TEST_ASSERT_EQUAL_STRING(std::string(64, 'a').c_str(), normalized.c_str());
    TEST_ASSERT_FALSE(normalizeEnrollmentToken("short", normalized));

    const std::string canonical = canonicalEnrollment(1, "ESP32-001", "0xABCDEF", std::string(64, 'A'));
    TEST_ASSERT_EQUAL_STRING(
        "tcc-enrollment-v1\nmeterId=1\ndeviceId=ESP32-001\npublicKey=0xabcdef\nenrollmentToken=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        canonical.c_str());

    const std::string canonicalV2 = canonicalEnrollment(1, "ESP32-001", "0xABCDEF", std::string(64, 'A'), "deadbeef");
    TEST_ASSERT_EQUAL_STRING(
        "tcc-enrollment-v2\nmeterId=1\ndeviceId=ESP32-001\npublicKey=0xabcdef\nenrollmentToken=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\ntlsCsrSha256=deadbeef",
        canonicalV2.c_str());
}

int main() {
    UNITY_BEGIN();
    RUN_TEST(test_initial_state_is_unprovisioned);
    RUN_TEST(test_provisioning_state_survives_reboot_without_changing_key);
    RUN_TEST(test_tls_provisioning_state_survives_reboot);
    RUN_TEST(test_tls_state_cannot_skip_ed25519_provisioning);
    RUN_TEST(test_failed_persistence_does_not_mark_provisioned);
    RUN_TEST(test_enrollment_payload_contains_public_identity_only);
    RUN_TEST(test_canonical_enrollment_and_token_normalization);
    return UNITY_END();
}
