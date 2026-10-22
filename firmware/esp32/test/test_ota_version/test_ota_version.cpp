#include <unity.h>

#include "ota_version.h"
#include "../../src/ota_version.cpp"

void test_encodes_semver_like_the_contract_and_the_dapp() {
    TEST_ASSERT_EQUAL_UINT32(10000, encodeVersion("1.0.0"));
    TEST_ASSERT_EQUAL_UINT32(10100, encodeVersion("1.1.0"));
    TEST_ASSERT_EQUAL_UINT32(10203, encodeVersion("1.2.3"));
    TEST_ASSERT_EQUAL_UINT32(999999999, encodeVersion("99999.99.99"));
    TEST_ASSERT_TRUE(encodeVersion("1.9.9") < encodeVersion("1.10.0"));
}

void test_malformed_or_out_of_range_versions_encode_to_zero() {
    TEST_ASSERT_EQUAL_UINT32(0, encodeVersion("0.0.0"));
    TEST_ASSERT_EQUAL_UINT32(0, encodeVersion("1.100.0"));
    TEST_ASSERT_EQUAL_UINT32(0, encodeVersion("1.0.100"));
    TEST_ASSERT_EQUAL_UINT32(0, encodeVersion("1.0"));
    TEST_ASSERT_EQUAL_UINT32(0, encodeVersion("1.0.1-beta"));
    TEST_ASSERT_EQUAL_UINT32(0, encodeVersion(""));
    TEST_ASSERT_EQUAL_UINT32(0, encodeVersion(nullptr));
}

void test_installs_upgrade_and_commanded_downgrade() {
    TEST_ASSERT_TRUE(shouldInstallFirmware(10000, 10100, 1, 1, 0));
    // Rollback comandado pela distribuidora: build mais antigo, mesmo nível de segurança.
    TEST_ASSERT_TRUE(shouldInstallFirmware(10100, 10000, 1, 1, 0));
}

void test_never_reinstalls_or_goes_below_the_security_floor() {
    TEST_ASSERT_FALSE(shouldInstallFirmware(10100, 10100, 2, 1, 0));
    TEST_ASSERT_FALSE(shouldInstallFirmware(10100, 0, 2, 1, 0));
    // Anti-rollback: o dispositivo recusa mesmo que o Oracle a ofereça.
    TEST_ASSERT_FALSE(shouldInstallFirmware(10200, 10000, 1, 2, 0));
    TEST_ASSERT_FALSE(shouldInstallFirmware(10000, 10300, 1, 2, 0));
}

void test_never_retries_a_version_that_was_rolled_back() {
    TEST_ASSERT_FALSE(shouldInstallFirmware(10000, 10100, 1, 1, 10100));
    // Uma correção mais nova publicada pela distribuidora é instalada normalmente.
    TEST_ASSERT_TRUE(shouldInstallFirmware(10000, 10101, 1, 1, 10100));
}

void setUp() {}
void tearDown() {}

void test_retry_delay_grows_from_ten_minutes_up_to_six_hours() {
    TEST_ASSERT_EQUAL_UINT32(600, otaRetryDelaySeconds(0));
    TEST_ASSERT_EQUAL_UINT32(600, otaRetryDelaySeconds(1));
    TEST_ASSERT_EQUAL_UINT32(1200, otaRetryDelaySeconds(2));
    TEST_ASSERT_EQUAL_UINT32(2400, otaRetryDelaySeconds(3));
    TEST_ASSERT_EQUAL_UINT32(19200, otaRetryDelaySeconds(6));
    TEST_ASSERT_EQUAL_UINT32(21600, otaRetryDelaySeconds(7));
    TEST_ASSERT_EQUAL_UINT32(21600, otaRetryDelaySeconds(4000000000u));
}

void test_retry_waits_only_for_the_version_that_failed() {
    const uint32_t now = 1800000000;
    TEST_ASSERT_FALSE(otaRetryDue(10100, 10100, now + 1, now));
    TEST_ASSERT_TRUE(otaRetryDue(10100, 10100, now, now));
    TEST_ASSERT_TRUE(otaRetryDue(10100, 10100, now - 1, now));
    // Uma nova versão alvo não herda a espera da anterior.
    TEST_ASSERT_TRUE(otaRetryDue(10200, 10100, now + 600, now));
    TEST_ASSERT_TRUE(otaRetryDue(10100, 0, 0, now));
}

int main() {
    UNITY_BEGIN();
    RUN_TEST(test_encodes_semver_like_the_contract_and_the_dapp);
    RUN_TEST(test_malformed_or_out_of_range_versions_encode_to_zero);
    RUN_TEST(test_installs_upgrade_and_commanded_downgrade);
    RUN_TEST(test_never_reinstalls_or_goes_below_the_security_floor);
    RUN_TEST(test_never_retries_a_version_that_was_rolled_back);
    RUN_TEST(test_retry_delay_grows_from_ten_minutes_up_to_six_hours);
    RUN_TEST(test_retry_waits_only_for_the_version_that_failed);
    return UNITY_END();
}
