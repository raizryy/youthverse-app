package com.aistudio.youthverse.rvzkmq.ui.profile

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.automirrored.filled.Logout
import androidx.compose.material.icons.filled.AdminPanelSettings
import androidx.compose.material.icons.filled.AlternateEmail
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.MarkEmailUnread
import androidx.compose.material.icons.filled.MonetizationOn
import androidx.compose.material.icons.filled.Person
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Security
import androidx.compose.material.icons.filled.Visibility
import androidx.compose.material.icons.filled.VisibilityOff
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import coil.compose.AsyncImage
import com.aistudio.youthverse.rvzkmq.data.repository.AuthRepository
import com.aistudio.youthverse.rvzkmq.data.repository.AuthValidator
import com.aistudio.youthverse.rvzkmq.data.repository.UserRepository
import com.aistudio.youthverse.rvzkmq.data.role.AdminConstants
import com.aistudio.youthverse.rvzkmq.data.role.RoleState
import com.aistudio.youthverse.rvzkmq.ui.components.YouthVerseTopBar
import com.aistudio.youthverse.rvzkmq.ui.theme.AmberGold
import com.aistudio.youthverse.rvzkmq.ui.theme.AppThemeMode
import com.aistudio.youthverse.rvzkmq.ui.theme.CyanAccent
import com.aistudio.youthverse.rvzkmq.ui.theme.SuccessGreen
import com.aistudio.youthverse.rvzkmq.ui.theme.VioletPrimary
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.launch

@Composable
fun ProfileScreen(
    userRepository: UserRepository,
    authRepository: AuthRepository? = null,
    currentThemeMode: AppThemeMode,
    onThemeChange: (AppThemeMode) -> Unit,
    onNavigateToAdmin: () -> Unit,
    onSignOut: () -> Unit,
    roleState: RoleState = RoleState.Loading,
    isVerifyingRole: Boolean = false,
    isBootstrapping: Boolean = false,
    onSwitchToAdminMode: () -> Unit = onNavigateToAdmin,
    onBootstrapInitialAdmin: () -> Unit = {},
    onNavigateToCoins: () -> Unit = {}
) {
    val coroutineScope = rememberCoroutineScope()
    val snackbarHostState = remember { SnackbarHostState() }
    var signingOut by remember { mutableStateOf(false) }
    var isUpdatingLanguage by remember { mutableStateOf(false) }
    var isSecurityBusy by remember { mutableStateOf(false) }

    var showClaimUsernameDialog by remember { mutableStateOf(false) }
    var showChangePasswordDialog by remember { mutableStateOf(false) }
    var showChangeEmailDialog by remember { mutableStateOf(false) }

    val currentUid = userRepository.getCurrentUserId()
    val profile by remember(currentUid) {
        userRepository.observeProfile().catch { emit(null) }
    }.collectAsStateWithLifecycle(initialValue = null)

    var emailVerifiedState by remember(currentUid, profile?.emailVerified) {
        mutableStateOf(authRepository?.currentUser?.isEmailVerified ?: profile?.emailVerified ?: false)
    }

    val isVerifiedAdmin = roleState is RoleState.Admin
    val canBootstrapInitialAdmin = (roleState as? RoleState.User)?.canBootstrapInitialAdmin == true
    val hasPasswordProvider = remember(currentUid, profile) { userRepository.hasPasswordProvider() }

    Scaffold(
        topBar = {
            YouthVerseTopBar(title = "Profile & Settings")
        },
        snackbarHost = { SnackbarHost(snackbarHostState) }
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .verticalScroll(rememberScrollState())
                .padding(16.dp),
            horizontalAlignment = Alignment.CenterHorizontally
        ) {
            // User Avatar
            Box(
                modifier = Modifier
                    .size(80.dp)
                    .clip(CircleShape)
                    .background(MaterialTheme.colorScheme.surfaceVariant),
                contentAlignment = Alignment.Center
            ) {
                if (!profile?.photoUrl.isNullOrBlank()) {
                    AsyncImage(
                        model = profile?.photoUrl,
                        contentDescription = "Profile Picture",
                        modifier = Modifier.fillMaxSize(),
                        contentScale = ContentScale.Crop
                    )
                } else {
                    Icon(
                        imageVector = Icons.Default.Person,
                        contentDescription = null,
                        tint = VioletPrimary,
                        modifier = Modifier.size(44.dp)
                    )
                }
            }

            Spacer(modifier = Modifier.height(12.dp))

            Text(
                text = profile?.displayName?.ifBlank { profile?.username?.ifBlank { "Reader" } ?: "Reader" } ?: "Reader",
                style = MaterialTheme.typography.titleLarge,
                fontWeight = FontWeight.Bold,
                color = MaterialTheme.colorScheme.onBackground
            )

            val handle = profile?.username?.trim().orEmpty()
            if (handle.isNotEmpty()) {
                Text(
                    text = "@$handle",
                    style = MaterialTheme.typography.labelLarge,
                    color = if (currentThemeMode == AppThemeMode.LIGHT) VioletPrimary else CyanAccent,
                    fontWeight = FontWeight.SemiBold,
                    modifier = Modifier.testTag("profile_username_text")
                )
            }

            Text(
                text = profile?.email ?: authRepository?.currentUser?.email.orEmpty(),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )

            Spacer(modifier = Modifier.height(8.dp))

            Row(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                if (isVerifiedAdmin) {
                    Surface(
                        shape = RoundedCornerShape(6.dp),
                        color = VioletPrimary.copy(alpha = 0.2f),
                        border = BorderStroke(1.dp, VioletPrimary)
                    ) {
                        Text(
                            text = "PRIMARY ADMINISTRATOR (@${AdminConstants.AUTHORIZED_ADMIN_USERNAME})",
                            style = MaterialTheme.typography.labelSmall,
                            color = if (currentThemeMode == AppThemeMode.LIGHT) VioletPrimary else CyanAccent,
                            fontWeight = FontWeight.Bold,
                            modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp)
                        )
                    }
                }

                Surface(
                    shape = RoundedCornerShape(6.dp),
                    color = if (emailVerifiedState) SuccessGreen.copy(alpha = 0.16f) else AmberGold.copy(alpha = 0.16f),
                    border = BorderStroke(
                        1.dp,
                        if (emailVerifiedState) SuccessGreen.copy(alpha = 0.5f) else AmberGold.copy(alpha = 0.5f)
                    )
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(4.dp)
                    ) {
                        Icon(
                            imageVector = if (emailVerifiedState) Icons.Default.CheckCircle else Icons.Default.MarkEmailUnread,
                            contentDescription = null,
                            tint = if (emailVerifiedState) SuccessGreen else AmberGold,
                            modifier = Modifier.size(14.dp)
                        )
                        Text(
                            text = if (emailVerifiedState) "Email Verified" else "Unverified Email",
                            style = MaterialTheme.typography.labelSmall,
                            color = if (emailVerifiedState) SuccessGreen else AmberGold,
                            fontWeight = FontWeight.SemiBold
                        )
                    }
                }
            }

            Spacer(modifier = Modifier.height(24.dp))

            // Coin Wallet Card
            Card(
                modifier = Modifier
                    .fillMaxWidth()
                    .clickable(onClick = onNavigateToCoins)
                    .testTag("profile_coins_card"),
                colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant),
                shape = RoundedCornerShape(12.dp)
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(16.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Box(
                        modifier = Modifier
                            .size(40.dp)
                            .clip(RoundedCornerShape(8.dp))
                            .background(AmberGold.copy(alpha = 0.2f)),
                        contentAlignment = Alignment.Center
                    ) {
                        Icon(
                            imageVector = Icons.Default.MonetizationOn,
                            contentDescription = null,
                            tint = AmberGold
                        )
                    }
                    Spacer(modifier = Modifier.width(16.dp))
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            text = "YouthVerse Coins",
                            style = MaterialTheme.typography.titleMedium,
                            fontWeight = FontWeight.Bold,
                            color = MaterialTheme.colorScheme.onSurface
                        )
                        Text(
                            text = "${profile?.coinBalance ?: 0L} Coins available • Top up via KBZPay / WavePay",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    }
                    Icon(
                        imageVector = Icons.AutoMirrored.Filled.KeyboardArrowRight,
                        contentDescription = null,
                        tint = AmberGold
                    )
                }
            }
            Spacer(modifier = Modifier.height(16.dp))

            // Switch to Admin Mode Card (strictly for verified Admin)
            if (isVerifiedAdmin) {
                Card(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clickable(enabled = !isVerifyingRole, onClick = onSwitchToAdminMode)
                        .testTag("switch_to_admin_mode_button"),
                    colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant),
                    shape = RoundedCornerShape(12.dp)
                ) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(16.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Box(
                            modifier = Modifier
                                .size(40.dp)
                                .clip(RoundedCornerShape(8.dp))
                                .background(VioletPrimary),
                            contentAlignment = Alignment.Center
                        ) {
                            Icon(
                                imageVector = Icons.Default.AdminPanelSettings,
                                contentDescription = null,
                                tint = Color.White
                            )
                        }
                        Spacer(modifier = Modifier.width(16.dp))
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = "Switch to Admin Mode",
                                style = MaterialTheme.typography.titleMedium,
                                fontWeight = FontWeight.Bold,
                                color = MaterialTheme.colorScheme.onSurface
                            )
                            Text(
                                text = "Manage series, chapters, users, coins, payments & settings",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant
                            )
                        }
                        if (isVerifyingRole) {
                            CircularProgressIndicator(modifier = Modifier.size(20.dp), strokeWidth = 2.dp, color = VioletPrimary)
                        } else {
                            Icon(
                                imageVector = Icons.AutoMirrored.Filled.KeyboardArrowRight,
                                contentDescription = null,
                                tint = if (currentThemeMode == AppThemeMode.LIGHT) VioletPrimary else CyanAccent
                            )
                        }
                    }
                }
                Spacer(modifier = Modifier.height(16.dp))
            } else if (canBootstrapInitialAdmin) {
                Card(
                    modifier = Modifier.fillMaxWidth(),
                    colors = CardDefaults.cardColors(containerColor = VioletPrimary.copy(alpha = 0.12f)),
                    shape = RoundedCornerShape(12.dp)
                ) {
                    Column(
                        modifier = Modifier.padding(16.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            Icon(Icons.Default.Security, contentDescription = null, tint = CyanAccent)
                            Text(
                                text = "Initial Admin Setup Available",
                                style = MaterialTheme.typography.titleMedium,
                                fontWeight = FontWeight.Bold
                            )
                        }
                        Text(
                            text = "This designated owner account (@${AdminConstants.AUTHORIZED_ADMIN_USERNAME}) can perform the one-time administrator bootstrap.",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                        Button(
                            enabled = !isBootstrapping,
                            onClick = onBootstrapInitialAdmin,
                            modifier = Modifier
                                .fillMaxWidth()
                                .testTag("bootstrap_initial_admin_button"),
                            colors = ButtonDefaults.buttonColors(containerColor = VioletPrimary)
                        ) {
                            Text(if (isBootstrapping) "Activating Admin Access…" else "Activate Initial Admin Access")
                        }
                    }
                }
                Spacer(modifier = Modifier.height(16.dp))
            }

            // Account Security & Credentials Card
            if (authRepository != null) {
                Card(
                    modifier = Modifier.fillMaxWidth(),
                    colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant),
                    shape = RoundedCornerShape(12.dp)
                ) {
                    Column(
                        modifier = Modifier.padding(16.dp),
                        verticalArrangement = Arrangement.spacedBy(10.dp)
                    ) {
                        Text(
                            text = "Account Security",
                            style = MaterialTheme.typography.titleMedium,
                            fontWeight = FontWeight.Bold,
                            color = MaterialTheme.colorScheme.onSurface
                        )

                        if (handle.isEmpty()) {
                            OutlinedButton(
                                enabled = !isSecurityBusy,
                                onClick = { showClaimUsernameDialog = true },
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .testTag("claim_username_button")
                            ) {
                                Icon(Icons.Default.AlternateEmail, contentDescription = null, modifier = Modifier.size(18.dp))
                                Spacer(modifier = Modifier.width(8.dp))
                                Text("Set Unique Username")
                            }
                        }

                        if (!emailVerifiedState) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.spacedBy(8.dp)
                            ) {
                                OutlinedButton(
                                    enabled = !isSecurityBusy,
                                    onClick = {
                                        isSecurityBusy = true
                                        coroutineScope.launch {
                                            val res = authRepository.resendEmailVerification()
                                            isSecurityBusy = false
                                            snackbarHostState.showSnackbar(
                                                res.fold(
                                                    onSuccess = { "Verification email sent. Check your inbox." },
                                                    onFailure = { authRepository.mapAuthException(it) }
                                                )
                                            )
                                        }
                                    },
                                    modifier = Modifier
                                        .weight(1f)
                                        .testTag("resend_verification_button")
                                ) {
                                    Text("Verify Email", maxLines = 1, overflow = TextOverflow.Ellipsis)
                                }

                                OutlinedButton(
                                    enabled = !isSecurityBusy,
                                    onClick = {
                                        isSecurityBusy = true
                                        coroutineScope.launch {
                                            val res = authRepository.refreshEmailVerificationStatus()
                                            isSecurityBusy = false
                                            res.onSuccess { verified ->
                                                emailVerifiedState = verified
                                                snackbarHostState.showSnackbar(
                                                    if (verified) "Email verified!" else "Still pending email verification."
                                                )
                                            }.onFailure { err ->
                                                snackbarHostState.showSnackbar(authRepository.mapAuthException(err))
                                            }
                                        }
                                    },
                                    modifier = Modifier
                                        .weight(1f)
                                        .testTag("refresh_verification_button")
                                ) {
                                    Icon(Icons.Default.Refresh, contentDescription = null, modifier = Modifier.size(16.dp))
                                    Spacer(modifier = Modifier.width(4.dp))
                                    Text("Refresh", maxLines = 1)
                                }
                            }
                        }

                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            OutlinedButton(
                                enabled = !isSecurityBusy,
                                onClick = { showChangePasswordDialog = true },
                                modifier = Modifier
                                    .weight(1f)
                                    .testTag("change_password_button")
                            ) {
                                Icon(Icons.Default.Lock, contentDescription = null, modifier = Modifier.size(16.dp))
                                Spacer(modifier = Modifier.width(6.dp))
                                Text(
                                    text = if (hasPasswordProvider) "Password" else "Set Password",
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis
                                )
                            }

                            OutlinedButton(
                                enabled = !isSecurityBusy,
                                onClick = { showChangeEmailDialog = true },
                                modifier = Modifier
                                    .weight(1f)
                                    .testTag("change_email_button")
                            ) {
                                Icon(Icons.Default.AlternateEmail, contentDescription = null, modifier = Modifier.size(16.dp))
                                Spacer(modifier = Modifier.width(6.dp))
                                Text("Change Email", maxLines = 1, overflow = TextOverflow.Ellipsis)
                            }
                        }
                    }
                }
                Spacer(modifier = Modifier.height(16.dp))
            }

            // Language Selector Card
            Card(
                modifier = Modifier.fillMaxWidth(),
                colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant),
                shape = RoundedCornerShape(12.dp)
            ) {
                Column(modifier = Modifier.padding(16.dp)) {
                    Text(
                        text = "Interface Language",
                        style = MaterialTheme.typography.titleMedium,
                        fontWeight = FontWeight.Bold,
                        color = MaterialTheme.colorScheme.onSurface
                    )
                    Spacer(modifier = Modifier.height(12.dp))
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        val isMyanmar = profile?.preferredLanguage == "my"
                        FilterChip(
                            selected = isMyanmar,
                            enabled = !isUpdatingLanguage,
                            onClick = {
                                if (!isUpdatingLanguage) {
                                    coroutineScope.launch {
                                        isUpdatingLanguage = true
                                        val res = userRepository.updateLanguage("my")
                                        isUpdatingLanguage = false
                                        if (res.isFailure) {
                                            snackbarHostState.showSnackbar("Unable to update language preference.")
                                        }
                                    }
                                }
                            },
                            label = { Text("မြန်မာ (MY)", maxLines = 1, overflow = TextOverflow.Ellipsis) },
                            modifier = Modifier.weight(1f)
                        )
                        FilterChip(
                            selected = !isMyanmar,
                            enabled = !isUpdatingLanguage,
                            onClick = {
                                if (!isUpdatingLanguage) {
                                    coroutineScope.launch {
                                        isUpdatingLanguage = true
                                        val res = userRepository.updateLanguage("en")
                                        isUpdatingLanguage = false
                                        if (res.isFailure) {
                                            snackbarHostState.showSnackbar("Unable to update language preference.")
                                        }
                                    }
                                }
                            },
                            label = { Text("English", maxLines = 1, overflow = TextOverflow.Ellipsis) },
                            modifier = Modifier.weight(1f)
                        )
                    }
                }
            }

            Spacer(modifier = Modifier.height(16.dp))

            // App Theme Selector Card
            Card(
                modifier = Modifier.fillMaxWidth(),
                colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant),
                shape = RoundedCornerShape(12.dp)
            ) {
                Column(modifier = Modifier.padding(16.dp)) {
                    Text(
                        text = "App Appearance",
                        style = MaterialTheme.typography.titleMedium,
                        fontWeight = FontWeight.Bold,
                        color = MaterialTheme.colorScheme.onSurface
                    )
                    Spacer(modifier = Modifier.height(12.dp))
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        AppThemeMode.entries.forEach { mode ->
                            FilterChip(
                                selected = currentThemeMode == mode,
                                onClick = { onThemeChange(mode) },
                                label = {
                                    Text(
                                        text = when (mode) {
                                            AppThemeMode.DARK -> "Dark"
                                            AppThemeMode.AMOLED -> "AMOLED"
                                            AppThemeMode.LIGHT -> "Light"
                                        },
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis
                                    )
                                },
                                modifier = Modifier.weight(1f)
                            )
                        }
                    }
                }
            }

            Spacer(modifier = Modifier.height(24.dp))

            // Sign Out Button
            OutlinedButton(
                onClick = {
                    if (!signingOut) {
                        signingOut = true
                        onSignOut()
                    }
                },
                enabled = !signingOut,
                modifier = Modifier
                    .fillMaxWidth()
                    .height(50.dp)
                    .testTag("sign_out_button"),
                colors = ButtonDefaults.outlinedButtonColors(contentColor = MaterialTheme.colorScheme.error)
            ) {
                Icon(imageVector = Icons.AutoMirrored.Filled.Logout, contentDescription = null)
                Spacer(modifier = Modifier.width(8.dp))
                Text(if (signingOut) "Signing out…" else "Sign Out", fontWeight = FontWeight.Bold)
            }
        }
    }

    // Claim Username Dialog
    if (showClaimUsernameDialog && authRepository != null) {
        var usernameInput by remember { mutableStateOf("") }
        var usernameError by remember { mutableStateOf<String?>(null) }
        AlertDialog(
            onDismissRequest = { if (!isSecurityBusy) showClaimUsernameDialog = false },
            title = { Text("Set Unique Username") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(
                        text = "Use 3–20 characters: letters, numbers, and underscores (_). You can use this username to sign in.",
                        style = MaterialTheme.typography.bodySmall
                    )
                    OutlinedTextField(
                        value = usernameInput,
                        onValueChange = {
                            usernameInput = it
                            usernameError = null
                        },
                        label = { Text("Username") },
                        singleLine = true,
                        isError = usernameError != null,
                        supportingText = { if (usernameError != null) Text(usernameError!!) },
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("claim_username_input")
                    )
                }
            },
            confirmButton = {
                Button(
                    enabled = !isSecurityBusy,
                    onClick = {
                        val err = AuthValidator.validateUsername(usernameInput)
                        if (err != null) {
                            usernameError = err
                            return@Button
                        }
                        isSecurityBusy = true
                        coroutineScope.launch {
                            val res = authRepository.claimUsername(usernameInput)
                            isSecurityBusy = false
                            res.onSuccess { claimed ->
                                showClaimUsernameDialog = false
                                snackbarHostState.showSnackbar("Username @$claimed saved.")
                            }.onFailure { throwable ->
                                usernameError = authRepository.mapAuthException(throwable)
                            }
                        }
                    },
                    colors = ButtonDefaults.buttonColors(containerColor = VioletPrimary)
                ) {
                    Text(if (isSecurityBusy) "Saving…" else "Save")
                }
            },
            dismissButton = {
                TextButton(enabled = !isSecurityBusy, onClick = { showClaimUsernameDialog = false }) {
                    Text("Cancel")
                }
            }
        )
    }

    // Change / Set Password Dialog
    if (showChangePasswordDialog && authRepository != null) {
        var currentPassword by remember { mutableStateOf("") }
        var newPassword by remember { mutableStateOf("") }
        var confirmPassword by remember { mutableStateOf("") }
        var showPasswords by remember { mutableStateOf(false) }
        var localError by remember { mutableStateOf<String?>(null) }

        AlertDialog(
            onDismissRequest = { if (!isSecurityBusy) showChangePasswordDialog = false },
            title = { Text(if (hasPasswordProvider) "Change Password" else "Set Account Password") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    if (hasPasswordProvider) {
                        OutlinedTextField(
                            value = currentPassword,
                            onValueChange = { currentPassword = it; localError = null },
                            label = { Text("Current Password") },
                            singleLine = true,
                            visualTransformation = if (showPasswords) VisualTransformation.None else PasswordVisualTransformation(),
                            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
                            trailingIcon = {
                                IconButton(onClick = { showPasswords = !showPasswords }) {
                                    Icon(
                                        imageVector = if (showPasswords) Icons.Default.VisibilityOff else Icons.Default.Visibility,
                                        contentDescription = "Toggle password visibility"
                                    )
                                }
                            },
                            modifier = Modifier.fillMaxWidth()
                        )
                    } else {
                        Text(
                            text = "Link an email password to your migrated account so you can log in with username or email.",
                            style = MaterialTheme.typography.bodySmall
                        )
                    }
                    OutlinedTextField(
                        value = newPassword,
                        onValueChange = { newPassword = it; localError = null },
                        label = { Text("New Password (8+ chars)") },
                        singleLine = true,
                        visualTransformation = if (showPasswords) VisualTransformation.None else PasswordVisualTransformation(),
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
                        modifier = Modifier.fillMaxWidth()
                    )
                    OutlinedTextField(
                        value = confirmPassword,
                        onValueChange = { confirmPassword = it; localError = null },
                        label = { Text("Confirm New Password") },
                        singleLine = true,
                        visualTransformation = if (showPasswords) VisualTransformation.None else PasswordVisualTransformation(),
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
                        modifier = Modifier.fillMaxWidth()
                    )
                    if (localError != null) {
                        Text(
                            text = localError!!,
                            color = MaterialTheme.colorScheme.error,
                            style = MaterialTheme.typography.bodySmall
                        )
                    }
                }
            },
            confirmButton = {
                Button(
                    enabled = !isSecurityBusy,
                    onClick = {
                        val passErr = AuthValidator.validatePasswordStrength(newPassword)
                        if (hasPasswordProvider && currentPassword.isEmpty()) {
                            localError = "Please enter your current password."
                            return@Button
                        }
                        if (passErr != null) {
                            localError = passErr
                            return@Button
                        }
                        if (newPassword != confirmPassword) {
                            localError = "Passwords do not match."
                            return@Button
                        }
                        isSecurityBusy = true
                        coroutineScope.launch {
                            val res = if (hasPasswordProvider) {
                                authRepository.changePassword(currentPassword, newPassword, confirmPassword)
                            } else {
                                authRepository.linkPasswordCredential(newPassword, confirmPassword)
                            }
                            isSecurityBusy = false
                            res.onSuccess {
                                showChangePasswordDialog = false
                                snackbarHostState.showSnackbar(
                                    if (hasPasswordProvider) "Password updated successfully." else "Password linked successfully."
                                )
                            }.onFailure { err ->
                                localError = authRepository.mapAuthException(err)
                            }
                        }
                    },
                    colors = ButtonDefaults.buttonColors(containerColor = VioletPrimary)
                ) {
                    Text(if (isSecurityBusy) "Updating…" else "Update")
                }
            },
            dismissButton = {
                TextButton(enabled = !isSecurityBusy, onClick = { showChangePasswordDialog = false }) {
                    Text("Cancel")
                }
            }
        )
    }

    // Change Email Dialog
    if (showChangeEmailDialog && authRepository != null) {
        var currentPassword by remember { mutableStateOf("") }
        var newEmail by remember { mutableStateOf("") }
        var showPass by remember { mutableStateOf(false) }
        var localError by remember { mutableStateOf<String?>(null) }

        AlertDialog(
            onDismissRequest = { if (!isSecurityBusy) showChangeEmailDialog = false },
            title = { Text("Change Email Address") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text(
                        text = "A verification link will be sent to your new email address before the change takes effect.",
                        style = MaterialTheme.typography.bodySmall
                    )
                    OutlinedTextField(
                        value = currentPassword,
                        onValueChange = { currentPassword = it; localError = null },
                        label = { Text("Current Password") },
                        singleLine = true,
                        visualTransformation = if (showPass) VisualTransformation.None else PasswordVisualTransformation(),
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
                        trailingIcon = {
                            IconButton(onClick = { showPass = !showPass }) {
                                Icon(
                                    imageVector = if (showPass) Icons.Default.VisibilityOff else Icons.Default.Visibility,
                                    contentDescription = "Toggle password visibility"
                                )
                            }
                        },
                        modifier = Modifier.fillMaxWidth()
                    )
                    OutlinedTextField(
                        value = newEmail,
                        onValueChange = { newEmail = it; localError = null },
                        label = { Text("New Email Address") },
                        singleLine = true,
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email),
                        modifier = Modifier.fillMaxWidth()
                    )
                    if (localError != null) {
                        Text(
                            text = localError!!,
                            color = MaterialTheme.colorScheme.error,
                            style = MaterialTheme.typography.bodySmall
                        )
                    }
                }
            },
            confirmButton = {
                Button(
                    enabled = !isSecurityBusy,
                    onClick = {
                        val emailErr = AuthValidator.validateEmail(newEmail)
                        if (emailErr != null) {
                            localError = emailErr
                            return@Button
                        }
                        if (currentPassword.isEmpty()) {
                            localError = "Please enter your current password."
                            return@Button
                        }
                        isSecurityBusy = true
                        coroutineScope.launch {
                            val res = authRepository.changeEmailAddress(currentPassword, newEmail)
                            isSecurityBusy = false
                            res.onSuccess {
                                val target = newEmail.trim()
                                showChangeEmailDialog = false
                                snackbarHostState.showSnackbar("Verification link sent to $target. Confirm it from your inbox.")
                            }.onFailure { err ->
                                localError = authRepository.mapAuthException(err)
                            }
                        }
                    },
                    colors = ButtonDefaults.buttonColors(containerColor = VioletPrimary)
                ) {
                    Text(if (isSecurityBusy) "Sending…" else "Send Verification")
                }
            },
            dismissButton = {
                TextButton(enabled = !isSecurityBusy, onClick = { showChangeEmailDialog = false }) {
                    Text("Cancel")
                }
            }
        )
    }
}

