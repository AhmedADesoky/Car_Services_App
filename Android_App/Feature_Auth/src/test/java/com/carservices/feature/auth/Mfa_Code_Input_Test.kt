package com.carservices.feature.auth

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class MfaCodeInputTest {
    @Test
    fun normalizesLocalizedAuthenticatorDigitsForTheServer() {
        val code = normalizeMfaInput("١٢٣ ۴۵۶", allowRecoveryCode = false)

        assertEquals("123456", code)
        assertTrue(isValidMfaInput(code, allowRecoveryCode = false))
    }

    @Test
    fun recognizesSignInRecoveryCodesWithOrWithoutSeparator() {
        val code = normalizeMfaInput("abcd-ef٢٣", allowRecoveryCode = true)

        assertEquals("ABCD-EF23", code)
        assertTrue(isValidMfaInput(code, allowRecoveryCode = true))
        assertTrue(isValidMfaInput("ABCDEF23", allowRecoveryCode = true))
    }

    @Test
    fun rejectsIncompleteSignInAndEnrollmentCodes() {
        assertFalse(isValidMfaInput("ABC-DEF23", allowRecoveryCode = true))
        assertFalse(isValidMfaInput("12345", allowRecoveryCode = true))
        assertFalse(isValidMfaInput("ABCD-EF23", allowRecoveryCode = false))
    }
}
