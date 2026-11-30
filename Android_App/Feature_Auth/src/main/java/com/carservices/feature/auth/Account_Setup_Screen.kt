package com.carservices.feature.auth

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Lock
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.carservices.core.designsystem.AppLanguage
import com.carservices.core.designsystem.CarPrimaryButton
import com.carservices.core.designsystem.CarTextField
import com.carservices.core.designsystem.LocalAppLanguage

@Composable
fun AccountSetupScreen(viewModel: SetupViewModel, onDone: () -> Unit, onCancel: () -> Unit) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    val arabic = LocalAppLanguage.current == AppLanguage.Arabic
    fun label(en: String, ar: String) = if (arabic) ar else en

    LaunchedEffect(Unit) { if (viewModel.expired) onCancel() }
    LaunchedEffect(state.step) { if (state.step == SetupStep.Done) onDone() }
    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(24.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        Text(label("Set up your account", "إعداد حسابك"), style = MaterialTheme.typography.headlineSmall)
        errorText(state.errorCode, arabic)?.let { Text(it, color = MaterialTheme.colorScheme.error) }
        when (state.step) {
            SetupStep.Password -> {
                Text(label(
                    "Use at least ${viewModel.minLength} characters and three of these: lowercase letters, uppercase letters, numbers, or symbols. Avoid common passwords and your username.",
                    "استخدم ${viewModel.minLength} أحرف على الأقل وثلاثة من الأنواع التالية: حروف صغيرة، حروف كبيرة، أرقام، أو رموز. تجنّب كلمات المرور الشائعة واسم المستخدم.",
                ))
                CarTextField(state.currentPassword, viewModel::onCurrent, label("Current password", "كلمة المرور الحالية"), Icons.Outlined.Lock, isPassword = true)
                CarTextField(state.newPassword, viewModel::onNew, label("New password", "كلمة المرور الجديدة"), Icons.Outlined.Lock, isPassword = true)
                CarTextField(state.confirmPassword, viewModel::onConfirm, label("Confirm password", "تأكيد كلمة المرور"), Icons.Outlined.Lock, isPassword = true)
                CarPrimaryButton(label("Change password", "تغيير كلمة المرور"), viewModel::savePassword, loading = state.loading)
            }
            SetupStep.TwoStepIntro -> {
                Text(label("Set up a time-based code in your authenticator app.", "أضف رمزًا مؤقتًا في تطبيق المصادقة."))
                CarPrimaryButton(label("Get setup key", "عرض مفتاح الإعداد"), viewModel::startTwoStep, loading = state.loading)
            }
            SetupStep.TwoStepCode -> {
                Text(label("Enter this key in your authenticator app, then enter the six-digit code it generates.",
                    "أدخل هذا المفتاح في تطبيق المصادقة ثم اكتب الرمز المكوّن من ستة أرقام."))
                Text(state.secret.orEmpty())
                CarTextField(state.code, viewModel::onCode, label("Six-digit code", "رمز من ستة أرقام"), Icons.Outlined.Lock, isPassword = true)
                CarPrimaryButton(label("Enable verification", "تفعيل التحقق"), viewModel::enableTwoStep, loading = state.loading)
            }
            SetupStep.RecoveryCodes -> {
                Text(label("Store these recovery codes somewhere safe. Each code works once.",
                    "احفظ رموز الاسترداد في مكان آمن. يعمل كل رمز مرة واحدة."))
                state.recoveryCodes.forEach { Text(it) }
                CarPrimaryButton(label("I saved my codes", "لقد حفظت الرموز"), viewModel::finish)
            }
            SetupStep.Done -> Unit
        }
        if (state.step != SetupStep.RecoveryCodes && state.step != SetupStep.Done) {
            TextButton(onClick = { viewModel.cancel(); onCancel() }, enabled = !state.loading) {
                Text(label("Back to sign-in", "العودة إلى تسجيل الدخول"))
            }
        }
    }
}
