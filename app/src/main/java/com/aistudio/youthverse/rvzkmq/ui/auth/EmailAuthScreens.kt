package com.aistudio.youthverse.rvzkmq.ui.auth

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.AlternateEmail
import androidx.compose.material.icons.filled.AutoStories
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Email
import androidx.compose.material.icons.filled.Info
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.Person
import androidx.compose.material.icons.filled.Visibility
import androidx.compose.material.icons.filled.VisibilityOff
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.aistudio.youthverse.rvzkmq.data.repository.AuthValidator
import com.aistudio.youthverse.rvzkmq.ui.theme.BorderDark
import com.aistudio.youthverse.rvzkmq.ui.theme.CyanAccent
import com.aistudio.youthverse.rvzkmq.ui.theme.DeepSpaceBackground
import com.aistudio.youthverse.rvzkmq.ui.theme.ElevatedSurfaceDark
import com.aistudio.youthverse.rvzkmq.ui.theme.ErrorRed
import com.aistudio.youthverse.rvzkmq.ui.theme.SuccessGreen
import com.aistudio.youthverse.rvzkmq.ui.theme.TextMutedDark
import com.aistudio.youthverse.rvzkmq.ui.theme.TextPrimaryDark
import com.aistudio.youthverse.rvzkmq.ui.theme.TextSecondaryDark
import com.aistudio.youthverse.rvzkmq.ui.theme.VioletPrimary

@Composable
fun LoginScreen(
    authState: AuthState,
    language: AuthLanguage,
    onLanguageChange: (AuthLanguage) -> Unit,
    onForgotPasswordClick: () -> Unit,
    onCreateAccountClick: () -> Unit,
    onClearError: () -> Unit,
    onSubmitSignIn: (identifier: String, password: String) -> Unit
) {
    val focusManager = LocalFocusManager.current
    var identifier by rememberSaveable { mutableStateOf("") }
    var password by rememberSaveable { mutableStateOf("") }
    var passwordVisible by rememberSaveable { mutableStateOf(false) }
    var identifierError by rememberSaveable { mutableStateOf<String?>(null) }
    var passwordError by rememberSaveable { mutableStateOf<String?>(null) }

    val isSubmitting = authState is AuthState.SigningIn || authState is AuthState.SigningUp
    val authErrorMessage = (authState as? AuthState.Error)?.message
    val isMyanmar = language == AuthLanguage.MY

    fun submit() {
        if (isSubmitting) return
        val validation = AuthValidator.validateSignInInput(identifier, password)
        identifierError = validation.identifierError
        passwordError = validation.passwordError
        if (validation.isValid) {
            focusManager.clearFocus()
            onSubmitSignIn(identifier.trim(), password)
        }
    }

    AuthScaffoldContainer(
        language = language,
        onLanguageChange = onLanguageChange,
        showBackButton = false,
        onBackClick = {},
        title = if (isMyanmar) "YouthVerse သို့ ဝင်ရောက်မည်" else "Welcome back to YouthVerse",
        subtitle = if (isMyanmar) {
            "အသုံးပြုသူအမည် သို့မဟုတ် အီးမေးလ်ဖြင့် ဝင်ရောက်ပါ"
        } else {
            "Sign in with your Username or Email address"
        },
        showBrandEmblem = true
    ) {
        if (authErrorMessage != null) {
            AuthErrorBanner(message = authErrorMessage)
            Spacer(modifier = Modifier.height(16.dp))
        }

        OutlinedTextField(
            value = identifier,
            onValueChange = {
                identifier = it
                identifierError = null
                onClearError()
            },
            label = { Text(if (isMyanmar) "အသုံးပြုသူအမည် သို့မဟုတ် အီးမေးလ်" else "Username or Email") },
            placeholder = { Text("username_or@email.com", color = TextMutedDark) },
            leadingIcon = { Icon(Icons.Default.Person, contentDescription = null, tint = CyanAccent) },
            isError = identifierError != null,
            supportingText = identifierError?.let { err -> { Text(err) } },
            singleLine = true,
            enabled = !isSubmitting,
            keyboardOptions = KeyboardOptions(
                keyboardType = KeyboardType.Email,
                imeAction = ImeAction.Next
            ),
            colors = authTextFieldColors(),
            shape = RoundedCornerShape(12.dp),
            modifier = Modifier
                .fillMaxWidth()
                .testTag("login_identifier_input")
        )

        Spacer(modifier = Modifier.height(12.dp))

        OutlinedTextField(
            value = password,
            onValueChange = {
                password = it
                passwordError = null
                onClearError()
            },
            label = { Text(if (isMyanmar) "စကားဝှက်" else "Password") },
            leadingIcon = { Icon(Icons.Default.Lock, contentDescription = null, tint = CyanAccent) },
            trailingIcon = {
                IconButton(
                    onClick = { passwordVisible = !passwordVisible },
                    modifier = Modifier.testTag("login_password_toggle")
                ) {
                    Icon(
                        imageVector = if (passwordVisible) Icons.Default.VisibilityOff else Icons.Default.Visibility,
                        contentDescription = if (passwordVisible) "Hide password" else "Show password",
                        tint = TextSecondaryDark
                    )
                }
            },
            visualTransformation = if (passwordVisible) VisualTransformation.None else PasswordVisualTransformation(),
            isError = passwordError != null,
            supportingText = passwordError?.let { err -> { Text(err) } },
            singleLine = true,
            enabled = !isSubmitting,
            keyboardOptions = KeyboardOptions(
                keyboardType = KeyboardType.Password,
                imeAction = ImeAction.Done
            ),
            keyboardActions = KeyboardActions(onDone = { submit() }),
            colors = authTextFieldColors(),
            shape = RoundedCornerShape(12.dp),
            modifier = Modifier
                .fillMaxWidth()
                .testTag("login_password_input")
        )

        Box(
            modifier = Modifier.fillMaxWidth(),
            contentAlignment = Alignment.CenterEnd
        ) {
            TextButton(
                onClick = {
                    onClearError()
                    onForgotPasswordClick()
                },
                enabled = !isSubmitting,
                modifier = Modifier.testTag("forgot_password_link")
            ) {
                Text(
                    text = if (isMyanmar) "စကားဝှက် မေ့နေပါသလား?" else "Forgot Password?",
                    color = CyanAccent,
                    fontWeight = FontWeight.SemiBold
                )
            }
        }

        Spacer(modifier = Modifier.height(12.dp))

        Button(
            onClick = { submit() },
            enabled = !isSubmitting,
            shape = RoundedCornerShape(12.dp),
            colors = ButtonDefaults.buttonColors(
                containerColor = VioletPrimary,
                contentColor = Color.White
            ),
            modifier = Modifier
                .fillMaxWidth()
                .height(52.dp)
                .testTag("login_submit_button")
        ) {
            if (isSubmitting) {
                CircularProgressIndicator(
                    modifier = Modifier.size(22.dp),
                    color = Color.White,
                    strokeWidth = 2.dp
                )
                Spacer(modifier = Modifier.width(10.dp))
                Text(
                    text = if (isMyanmar) "ဝင်ရောက်နေသည်…" else "Logging in…",
                    fontWeight = FontWeight.Bold
                )
            } else {
                Text(
                    text = if (isMyanmar) "ဝင်ရောက်မည်" else "Login",
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.Bold
                )
            }
        }

        Spacer(modifier = Modifier.height(18.dp))

        // Account Migration Guidance Banner (non-Google users / existing Gmail-linked accounts)
        Surface(
            color = ElevatedSurfaceDark.copy(alpha = 0.7f),
            shape = RoundedCornerShape(12.dp),
            border = BorderStroke(1.dp, BorderDark),
            modifier = Modifier.fillMaxWidth()
        ) {
            Row(
                modifier = Modifier.padding(12.dp),
                verticalAlignment = Alignment.Top,
                horizontalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                Icon(
                    imageVector = Icons.Default.Info,
                    contentDescription = null,
                    tint = CyanAccent,
                    modifier = Modifier.size(18.dp)
                )
                Text(
                    text = if (isMyanmar) {
                        "ယခင်က Google ဖြင့် ဝင်ရောက်ခဲ့ဖူးပါက သင်၏ Gmail ကို ထည့်ပြီး 'စကားဝှက် မေ့နေပါသလား?' မှတစ်ဆင့် စကားဝှက်သတ်မှတ်ပါ။ သင်၏ စာအုပ်စင်နှင့် ဒင်္ဂါးများ မပျောက်ဆုံးပါ။"
                    } else {
                        "Migrating from an earlier Google Sign-In? Enter your Gmail address and tap Forgot Password? to set a password — your library, history, and coins remain intact."
                    },
                    style = MaterialTheme.typography.bodySmall,
                    color = TextSecondaryDark
                )
            }
        }

        Spacer(modifier = Modifier.height(18.dp))

        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.Center,
            modifier = Modifier.fillMaxWidth()
        ) {
            Text(
                text = if (isMyanmar) "အကောင့်မရှိသေးပါသလား?" else "Don't have an account?",
                style = MaterialTheme.typography.bodyMedium,
                color = TextSecondaryDark
            )
            TextButton(
                onClick = {
                    onClearError()
                    onCreateAccountClick()
                },
                enabled = !isSubmitting,
                modifier = Modifier.testTag("go_to_sign_up_button")
            ) {
                Text(
                    text = if (isMyanmar) "အကောင့်အသစ်ဖွင့်မည်" else "Sign Up",
                    color = CyanAccent,
                    fontWeight = FontWeight.Bold
                )
            }
        }
    }
}

@Composable
fun SignUpScreen(
    authState: AuthState,
    language: AuthLanguage,
    onLanguageChange: (AuthLanguage) -> Unit,
    onBackClick: () -> Unit,
    onSignInClick: () -> Unit,
    onClearError: () -> Unit,
    onSubmitSignUp: (username: String, email: String, password: String, confirmPassword: String) -> Unit
) {
    val focusManager = LocalFocusManager.current
    var username by rememberSaveable { mutableStateOf("") }
    var email by rememberSaveable { mutableStateOf("") }
    var password by rememberSaveable { mutableStateOf("") }
    var confirmPassword by rememberSaveable { mutableStateOf("") }
    var passwordVisible by rememberSaveable { mutableStateOf(false) }
    var confirmPasswordVisible by rememberSaveable { mutableStateOf(false) }
    var usernameError by rememberSaveable { mutableStateOf<String?>(null) }
    var emailError by rememberSaveable { mutableStateOf<String?>(null) }
    var passwordError by rememberSaveable { mutableStateOf<String?>(null) }
    var confirmError by rememberSaveable { mutableStateOf<String?>(null) }

    val isSubmitting = authState is AuthState.SigningUp || authState is AuthState.SigningIn
    val authErrorMessage = (authState as? AuthState.Error)?.message
    val isMyanmar = language == AuthLanguage.MY

    fun submit() {
        if (isSubmitting) return
        val validation = AuthValidator.validateSignUpInput(username, email, password, confirmPassword)
        usernameError = validation.usernameError
        emailError = validation.emailError
        passwordError = validation.passwordError
        confirmError = validation.confirmPasswordError
        if (validation.isValid) {
            focusManager.clearFocus()
            onSubmitSignUp(username.trim(), email.trim(), password, confirmPassword)
        }
    }

    AuthScaffoldContainer(
        language = language,
        onLanguageChange = onLanguageChange,
        showBackButton = true,
        onBackClick = onBackClick,
        title = if (isMyanmar) "အကောင့်အသစ် ဖွင့်မည်" else "Create Account",
        subtitle = if (isMyanmar) {
            "အသုံးပြုသူအမည်နှင့် အီးမေးလ်ဖြင့် မှတ်ပုံတင်ပါ"
        } else {
            "Create your YouthVerse account with a unique username and email"
        }
    ) {
        if (authErrorMessage != null) {
            AuthErrorBanner(message = authErrorMessage)
            Spacer(modifier = Modifier.height(16.dp))
        }

        OutlinedTextField(
            value = username,
            onValueChange = {
                username = it
                usernameError = null
                onClearError()
            },
            label = { Text(if (isMyanmar) "အသုံးပြုသူအမည် (Username)" else "Username") },
            leadingIcon = { Icon(Icons.Default.AlternateEmail, contentDescription = null, tint = CyanAccent) },
            isError = usernameError != null,
            supportingText = {
                val hint = usernameError ?: if (isMyanmar) {
                    "စာလုံး ၃-၂၀ လုံး (အင်္ဂလိပ်စာလုံး၊ ဂဏန်းနှင့် _ သာ)"
                } else {
                    "3-20 characters: letters, numbers, and underscores (_)"
                }
                Text(hint)
            },
            singleLine = true,
            enabled = !isSubmitting,
            keyboardOptions = KeyboardOptions(
                keyboardType = KeyboardType.Ascii,
                imeAction = ImeAction.Next
            ),
            colors = authTextFieldColors(),
            shape = RoundedCornerShape(12.dp),
            modifier = Modifier
                .fillMaxWidth()
                .testTag("sign_up_username_input")
        )

        Spacer(modifier = Modifier.height(12.dp))

        OutlinedTextField(
            value = email,
            onValueChange = {
                email = it
                emailError = null
                onClearError()
            },
            label = { Text(if (isMyanmar) "အီးမေးလ် လိပ်စာ" else "Email Address") },
            leadingIcon = { Icon(Icons.Default.Email, contentDescription = null, tint = CyanAccent) },
            isError = emailError != null,
            supportingText = emailError?.let { err -> { Text(err) } },
            singleLine = true,
            enabled = !isSubmitting,
            keyboardOptions = KeyboardOptions(
                keyboardType = KeyboardType.Email,
                imeAction = ImeAction.Next
            ),
            colors = authTextFieldColors(),
            shape = RoundedCornerShape(12.dp),
            modifier = Modifier
                .fillMaxWidth()
                .testTag("sign_up_email_input")
        )

        Spacer(modifier = Modifier.height(12.dp))

        OutlinedTextField(
            value = password,
            onValueChange = {
                password = it
                passwordError = null
                onClearError()
            },
            label = { Text(if (isMyanmar) "စကားဝှက် (အနည်းဆုံး ၈ လုံး)" else "Password (min 8 characters)") },
            leadingIcon = { Icon(Icons.Default.Lock, contentDescription = null, tint = CyanAccent) },
            trailingIcon = {
                IconButton(
                    onClick = { passwordVisible = !passwordVisible },
                    modifier = Modifier.testTag("sign_up_password_toggle")
                ) {
                    Icon(
                        imageVector = if (passwordVisible) Icons.Default.VisibilityOff else Icons.Default.Visibility,
                        contentDescription = if (passwordVisible) "Hide password" else "Show password",
                        tint = TextSecondaryDark
                    )
                }
            },
            visualTransformation = if (passwordVisible) VisualTransformation.None else PasswordVisualTransformation(),
            isError = passwordError != null,
            supportingText = {
                val hint = passwordError ?: if (isMyanmar) {
                    "အနည်းဆုံး စာလုံး ${AuthValidator.MIN_PASSWORD_LENGTH} လုံး ထည့်သွင်းပါ"
                } else {
                    "Use at least ${AuthValidator.MIN_PASSWORD_LENGTH} characters"
                }
                Text(hint)
            },
            singleLine = true,
            enabled = !isSubmitting,
            keyboardOptions = KeyboardOptions(
                keyboardType = KeyboardType.Password,
                imeAction = ImeAction.Next
            ),
            colors = authTextFieldColors(),
            shape = RoundedCornerShape(12.dp),
            modifier = Modifier
                .fillMaxWidth()
                .testTag("sign_up_password_input")
        )

        Spacer(modifier = Modifier.height(12.dp))

        OutlinedTextField(
            value = confirmPassword,
            onValueChange = {
                confirmPassword = it
                confirmError = null
                onClearError()
            },
            label = { Text(if (isMyanmar) "စကားဝှက် အတည်ပြုပါ" else "Confirm Password") },
            leadingIcon = { Icon(Icons.Default.Lock, contentDescription = null, tint = CyanAccent) },
            trailingIcon = {
                IconButton(
                    onClick = { confirmPasswordVisible = !confirmPasswordVisible },
                    modifier = Modifier.testTag("sign_up_confirm_password_toggle")
                ) {
                    Icon(
                        imageVector = if (confirmPasswordVisible) Icons.Default.VisibilityOff else Icons.Default.Visibility,
                        contentDescription = if (confirmPasswordVisible) "Hide confirm password" else "Show confirm password",
                        tint = TextSecondaryDark
                    )
                }
            },
            visualTransformation = if (confirmPasswordVisible) VisualTransformation.None else PasswordVisualTransformation(),
            isError = confirmError != null,
            supportingText = confirmError?.let { err -> { Text(err) } },
            singleLine = true,
            enabled = !isSubmitting,
            keyboardOptions = KeyboardOptions(
                keyboardType = KeyboardType.Password,
                imeAction = ImeAction.Done
            ),
            keyboardActions = KeyboardActions(onDone = { submit() }),
            colors = authTextFieldColors(),
            shape = RoundedCornerShape(12.dp),
            modifier = Modifier
                .fillMaxWidth()
                .testTag("sign_up_confirm_password_input")
        )

        Spacer(modifier = Modifier.height(20.dp))

        Button(
            onClick = { submit() },
            enabled = !isSubmitting,
            shape = RoundedCornerShape(12.dp),
            colors = ButtonDefaults.buttonColors(
                containerColor = VioletPrimary,
                contentColor = Color.White
            ),
            modifier = Modifier
                .fillMaxWidth()
                .height(52.dp)
                .testTag("sign_up_submit_button")
        ) {
            if (isSubmitting) {
                CircularProgressIndicator(
                    modifier = Modifier.size(22.dp),
                    color = Color.White,
                    strokeWidth = 2.dp
                )
                Spacer(modifier = Modifier.width(10.dp))
                Text(
                    text = if (isMyanmar) "အကောင့်ဖွင့်နေသည်…" else "Creating account…",
                    fontWeight = FontWeight.Bold
                )
            } else {
                Text(
                    text = if (isMyanmar) "အကောင့်အသစ်ဖွင့်မည်" else "Create Account",
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.Bold
                )
            }
        }

        Spacer(modifier = Modifier.height(16.dp))

        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.Center,
            modifier = Modifier.fillMaxWidth()
        ) {
            Text(
                text = if (isMyanmar) "အကောင့်ရှိပြီးသားလား?" else "Already have an account?",
                style = MaterialTheme.typography.bodyMedium,
                color = TextSecondaryDark
            )
            TextButton(
                onClick = {
                    onClearError()
                    onSignInClick()
                },
                enabled = !isSubmitting,
                modifier = Modifier.testTag("go_to_login_button")
            ) {
                Text(
                    text = if (isMyanmar) "ဝင်ရောက်မည်" else "Login",
                    color = CyanAccent,
                    fontWeight = FontWeight.Bold
                )
            }
        }
    }
}

@Composable
fun ForgotPasswordScreen(
    passwordResetState: PasswordResetState,
    language: AuthLanguage,
    onLanguageChange: (AuthLanguage) -> Unit,
    onBackClick: () -> Unit,
    onClearResetState: () -> Unit,
    onSubmitReset: (identifier: String) -> Unit
) {
    val focusManager = LocalFocusManager.current
    var identifier by rememberSaveable { mutableStateOf("") }
    var identifierError by rememberSaveable { mutableStateOf<String?>(null) }

    val isSending = passwordResetState is PasswordResetState.Sending
    val isMyanmar = language == AuthLanguage.MY

    fun submit() {
        if (isSending) return
        val error = AuthValidator.validateLoginIdentifier(identifier)
        identifierError = error
        if (error == null) {
            focusManager.clearFocus()
            onSubmitReset(identifier.trim())
        }
    }

    AuthScaffoldContainer(
        language = language,
        onLanguageChange = onLanguageChange,
        showBackButton = true,
        onBackClick = onBackClick,
        title = if (isMyanmar) "စကားဝှက် ပြန်လည်သတ်မှတ်မည်" else "Reset Password",
        subtitle = if (isMyanmar) {
            "သင်၏ အသုံးပြုသူအမည် သို့မဟုတ် အီးမေးလ်ကို ထည့်သွင်းပါ"
        } else {
            "Enter your Username or registered Email address and we will send a reset link."
        }
    ) {
        when (passwordResetState) {
            is PasswordResetState.Error -> {
                AuthErrorBanner(message = passwordResetState.message)
                Spacer(modifier = Modifier.height(16.dp))
            }
            is PasswordResetState.Sent -> {
                Surface(
                    color = SuccessGreen.copy(alpha = 0.14f),
                    shape = RoundedCornerShape(12.dp),
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(bottom = 16.dp)
                        .testTag("forgot_password_success_banner")
                ) {
                    Row(
                        modifier = Modifier.padding(14.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Icon(
                            imageVector = Icons.Default.CheckCircle,
                            contentDescription = null,
                            tint = SuccessGreen,
                            modifier = Modifier.size(22.dp)
                        )
                        Spacer(modifier = Modifier.width(12.dp))
                        val msg = if (passwordResetState.isUsernameLookup) {
                            if (isMyanmar) {
                                "@${passwordResetState.targetLabel} အတွက် မှတ်ပုံတင်ထားသော အီးမေးလ်သို့ စကားဝှက်ပြန်လည်သတ်မှတ်ရန် လင့်ခ် ပေးပို့ထားပါသည်။"
                            } else {
                                "If an account exists for @${passwordResetState.targetLabel}, a password reset link has been sent to its registered email address."
                            }
                        } else {
                            if (isMyanmar) {
                                "${passwordResetState.targetLabel} သို့ စကားဝှက်ပြန်လည်သတ်မှတ်ရန် အီးမေးလ် ပေးပို့ပြီးပါပြီ။"
                            } else {
                                "Password reset email sent to ${passwordResetState.targetLabel}. Check your inbox and spam folder."
                            }
                        }
                        Text(
                            text = msg,
                            color = TextPrimaryDark,
                            style = MaterialTheme.typography.bodyMedium
                        )
                    }
                }
            }
            else -> Unit
        }

        OutlinedTextField(
            value = identifier,
            onValueChange = {
                identifier = it
                identifierError = null
                onClearResetState()
            },
            label = { Text(if (isMyanmar) "အသုံးပြုသူအမည် သို့မဟုတ် အီးမေးလ်" else "Username or Email Address") },
            leadingIcon = { Icon(Icons.Default.Person, contentDescription = null, tint = CyanAccent) },
            isError = identifierError != null,
            supportingText = identifierError?.let { err -> { Text(err) } },
            singleLine = true,
            enabled = !isSending,
            keyboardOptions = KeyboardOptions(
                keyboardType = KeyboardType.Email,
                imeAction = ImeAction.Done
            ),
            keyboardActions = KeyboardActions(onDone = { submit() }),
            colors = authTextFieldColors(),
            shape = RoundedCornerShape(12.dp),
            modifier = Modifier
                .fillMaxWidth()
                .testTag("forgot_password_identifier_input")
        )

        Spacer(modifier = Modifier.height(20.dp))

        Button(
            onClick = { submit() },
            enabled = !isSending,
            shape = RoundedCornerShape(12.dp),
            colors = ButtonDefaults.buttonColors(
                containerColor = VioletPrimary,
                contentColor = Color.White
            ),
            modifier = Modifier
                .fillMaxWidth()
                .height(52.dp)
                .testTag("forgot_password_submit_button")
        ) {
            if (isSending) {
                CircularProgressIndicator(
                    modifier = Modifier.size(22.dp),
                    color = Color.White,
                    strokeWidth = 2.dp
                )
                Spacer(modifier = Modifier.width(10.dp))
                Text(
                    text = if (isMyanmar) "ပေးပို့နေသည်…" else "Sending reset link…",
                    fontWeight = FontWeight.Bold
                )
            } else {
                Text(
                    text = if (isMyanmar) "ပြန်လည်သတ်မှတ်ရန် လင့်ခ်ပို့မည်" else "Send Reset Link",
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.Bold
                )
            }
        }

        Spacer(modifier = Modifier.height(16.dp))

        OutlinedButton(
            onClick = onBackClick,
            shape = RoundedCornerShape(12.dp),
            border = BorderStroke(1.dp, BorderDark),
            colors = ButtonDefaults.outlinedButtonColors(contentColor = CyanAccent),
            modifier = Modifier
                .fillMaxWidth()
                .height(48.dp)
                .testTag("forgot_password_back_button")
        ) {
            Text(
                text = if (isMyanmar) "အကောင့်ဝင်ရန် စာမျက်နှာသို့ ပြန်သွားမည်" else "Back to Login",
                fontWeight = FontWeight.SemiBold
            )
        }
    }
}

@Composable
private fun AuthScaffoldContainer(
    language: AuthLanguage,
    onLanguageChange: (AuthLanguage) -> Unit,
    showBackButton: Boolean,
    onBackClick: () -> Unit,
    title: String,
    subtitle: String,
    showBrandEmblem: Boolean = false,
    content: @Composable () -> Unit
) {
    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(
                Brush.verticalGradient(
                    colors = listOf(
                        DeepSpaceBackground,
                        ElevatedSurfaceDark,
                        DeepSpaceBackground
                    )
                )
            )
            .safeDrawingPadding()
            .imePadding()
    ) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 24.dp, vertical = 16.dp),
            horizontalAlignment = Alignment.CenterHorizontally
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .widthIn(max = 520.dp)
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        if (showBackButton) {
                            IconButton(
                                onClick = onBackClick,
                                modifier = Modifier
                                    .size(48.dp)
                                    .testTag("auth_back_button")
                            ) {
                                Icon(
                                    imageVector = Icons.AutoMirrored.Filled.ArrowBack,
                                    contentDescription = "Back",
                                    tint = Color.White
                                )
                            }
                            Spacer(modifier = Modifier.width(4.dp))
                        }
                        Text(
                            text = "YouthVerse",
                            style = MaterialTheme.typography.titleLarge,
                            fontWeight = FontWeight.ExtraBold,
                            color = CyanAccent
                        )
                    }

                    Row(verticalAlignment = Alignment.CenterVertically) {
                        AuthLanguage.entries.forEach { lang ->
                            FilterChip(
                                selected = language == lang,
                                onClick = { onLanguageChange(lang) },
                                label = { Text(lang.label, fontWeight = FontWeight.SemiBold) },
                                colors = FilterChipDefaults.filterChipColors(
                                    selectedContainerColor = VioletPrimary.copy(alpha = 0.25f),
                                    selectedLabelColor = CyanAccent,
                                    labelColor = TextSecondaryDark
                                ),
                                border = FilterChipDefaults.filterChipBorder(
                                    enabled = true,
                                    selected = language == lang,
                                    borderColor = BorderDark,
                                    selectedBorderColor = CyanAccent.copy(alpha = 0.6f)
                                ),
                                modifier = Modifier
                                    .padding(start = 8.dp)
                                    .testTag("auth_lang_${lang.code}")
                            )
                        }
                    }
                }

                if (showBrandEmblem) {
                    Spacer(modifier = Modifier.height(16.dp))
                    Box(
                        modifier = Modifier
                            .size(72.dp)
                            .clip(CircleShape)
                            .background(
                                Brush.radialGradient(
                                    colors = listOf(VioletPrimary, DeepSpaceBackground)
                                )
                            )
                            .align(Alignment.CenterHorizontally),
                        contentAlignment = Alignment.Center
                    ) {
                        Icon(
                            imageVector = Icons.Default.AutoStories,
                            contentDescription = "YouthVerse Logo",
                            tint = CyanAccent,
                            modifier = Modifier.size(36.dp)
                        )
                    }
                }

                Spacer(modifier = Modifier.height(20.dp))

                Text(
                    text = title,
                    style = MaterialTheme.typography.headlineMedium,
                    fontWeight = FontWeight.Bold,
                    color = Color.White
                )

                Spacer(modifier = Modifier.height(8.dp))

                Text(
                    text = subtitle,
                    style = MaterialTheme.typography.bodyMedium,
                    color = TextSecondaryDark
                )

                Spacer(modifier = Modifier.height(24.dp))

                content()
            }
        }
    }
}

@Composable
internal fun AuthErrorBanner(message: String) {
    Surface(
        color = ErrorRed.copy(alpha = 0.16f),
        shape = RoundedCornerShape(10.dp),
        modifier = Modifier
            .fillMaxWidth()
            .testTag("auth_error_banner")
    ) {
        Text(
            text = message,
            color = ErrorRed,
            style = MaterialTheme.typography.bodyMedium,
            modifier = Modifier.padding(12.dp),
            textAlign = TextAlign.Center
        )
    }
}

@Composable
private fun authTextFieldColors() = OutlinedTextFieldDefaults.colors(
    focusedBorderColor = VioletPrimary,
    unfocusedBorderColor = BorderDark,
    focusedLabelColor = CyanAccent,
    unfocusedLabelColor = TextSecondaryDark,
    cursorColor = CyanAccent,
    focusedTextColor = TextPrimaryDark,
    unfocusedTextColor = TextPrimaryDark,
    focusedSupportingTextColor = TextSecondaryDark,
    unfocusedSupportingTextColor = TextSecondaryDark,
    errorBorderColor = ErrorRed,
    errorLabelColor = ErrorRed,
    errorSupportingTextColor = ErrorRed,
    errorTextColor = TextPrimaryDark,
    disabledTextColor = TextSecondaryDark,
    disabledBorderColor = BorderDark.copy(alpha = 0.6f),
    disabledLabelColor = TextMutedDark
)
