package com.carservices.feature.auth

private val totpPattern = Regex("[0-9]{6}")
private val recoveryPattern = Regex("[A-Z0-9]{4}-?[A-Z0-9]{4}")

internal fun normalizeMfaInput(input: String, allowRecoveryCode: Boolean): String = input.uppercase()
    .mapNotNull { character ->
        character.digitToIntOrNull()?.let { '0' + it }
            ?: character.takeIf { allowRecoveryCode && (it in 'A'..'Z' || it == '-') }
    }
    .take(if (allowRecoveryCode) 9 else 6)
    .joinToString("")

internal fun isValidMfaInput(code: String, allowRecoveryCode: Boolean): Boolean =
    totpPattern.matches(code) || (allowRecoveryCode && recoveryPattern.matches(code))
