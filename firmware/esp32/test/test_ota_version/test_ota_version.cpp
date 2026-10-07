#include <unity.h>

#include "ota_version.h"
#include "../../src/ota_version.cpp"

void test_newer_versions() {
    TEST_ASSERT_TRUE(isNewerVersion("1.0.0", "1.0.1"));
    TEST_ASSERT_TRUE(isNewerVersion("1.9.9", "1.10.0"));
    TEST_ASSERT_TRUE(isNewerVersion("1.0.0", "2.0.0"));
}

void test_equal_or_older_not_updated() {
    TEST_ASSERT_FALSE(isNewerVersion("1.0.1", "1.0.1"));
    TEST_ASSERT_FALSE(isNewerVersion("1.0.1", "1.0.0"));
}

void test_malformed_rejected() {
    TEST_ASSERT_FALSE(isNewerVersion("1.0.0", "1.0"));
    TEST_ASSERT_FALSE(isNewerVersion("1.0.0", "1.0.1-beta"));
    TEST_ASSERT_FALSE(isNewerVersion("1.0.0", ""));
    TEST_ASSERT_FALSE(isNewerVersion("1.0.0", nullptr));
}

void setUp() {}
void tearDown() {}

int main() {
    UNITY_BEGIN();
    RUN_TEST(test_newer_versions);
    RUN_TEST(test_equal_or_older_not_updated);
    RUN_TEST(test_malformed_rejected);
    return UNITY_END();
}
