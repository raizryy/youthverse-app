package com.aistudio.youthverse.rvzkmq.ui.admin

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Security
import androidx.compose.material.icons.filled.VerifiedUser
import androidx.compose.material.icons.filled.Visibility
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.aistudio.youthverse.rvzkmq.data.model.AppSettings
import com.aistudio.youthverse.rvzkmq.data.repository.AdminRepository
import com.aistudio.youthverse.rvzkmq.data.role.AdminConstants
import com.aistudio.youthverse.rvzkmq.data.role.RoleState
import com.aistudio.youthverse.rvzkmq.ui.components.CategoryChip
import com.aistudio.youthverse.rvzkmq.ui.components.YouthVerseTopBar
import com.aistudio.youthverse.rvzkmq.ui.theme.AmberGold
import com.aistudio.youthverse.rvzkmq.ui.theme.CyanAccent
import com.aistudio.youthverse.rvzkmq.ui.theme.SuccessGreen
import com.aistudio.youthverse.rvzkmq.ui.theme.VioletPrimary
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.launch

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun AdminSettingsScreen(
    roleState: RoleState.Admin,
    adminRepository: AdminRepository,
    onSwitchToUserMode: () -> Unit,
    onRefreshVerification: () -> Unit
) {
    val scope = rememberCoroutineScope()
    val snackbarHostState = remember { SnackbarHostState() }
    val remoteSettings by remember {
        adminRepository.observeAppSettingsForAdmin().catch { emit(AppSettings()) }
    }.collectAsStateWithLifecycle(initialValue = AppSettings())

    var kbzName by remember(remoteSettings) { mutableStateOf(remoteSettings.kbzPayAccountName) }
    var kbzPhone by remember(remoteSettings) { mutableStateOf(remoteSettings.kbzPayPhone) }
    var kbzEnabled by remember(remoteSettings) { mutableStateOf(remoteSettings.kbzPayEnabled) }
    var waveName by remember(remoteSettings) { mutableStateOf(remoteSettings.wavePayAccountName) }
    var wavePhone by remember(remoteSettings) { mutableStateOf(remoteSettings.wavePayPhone) }
    var waveEnabled by remember(remoteSettings) { mutableStateOf(remoteSettings.wavePayEnabled) }
    var contactInfo by remember(remoteSettings) { mutableStateOf(remoteSettings.paymentContactInfo) }
    var defaultCoinCost by remember(remoteSettings) { mutableStateOf(remoteSettings.defaultChapterCoinCost.toString()) }
    var selectedLanguages by remember(remoteSettings) { mutableStateOf(remoteSettings.supportedLanguages.toSet()) }
    var selectedCategories by remember(remoteSettings) { mutableStateOf(remoteSettings.enabledCategories.toSet()) }
    var maintenanceMode by remember(remoteSettings) { mutableStateOf(remoteSettings.maintenanceMode) }
    var isSaving by remember { mutableStateOf(false) }

    Scaffold(
        snackbarHost = { SnackbarHost(snackbarHostState) },
        topBar = { YouthVerseTopBar(title = "Admin Settings") }
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .verticalScroll(rememberScrollState())
                .padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp)
        ) {
            // Security Verification & Mode Switch Card
            Card(
                modifier = Modifier.fillMaxWidth(),
                colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant),
                shape = RoundedCornerShape(12.dp)
            ) {
                Column(
                    modifier = Modifier.padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp)
                ) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Icon(Icons.Default.VerifiedUser, contentDescription = null, tint = SuccessGreen)
                        Text(
                            text = if (roleState.isInitialAdmin) "Verified Primary Administrator" else "Verified Administrator",
                            style = MaterialTheme.typography.titleMedium,
                            fontWeight = FontWeight.Bold
                        )
                    }
                    Text(
                        text = "Username: @${AdminConstants.AUTHORIZED_ADMIN_USERNAME} (${AdminConstants.AUTHORIZED_ADMIN_EMAIL})\nUID: ${roleState.uid}\nClaims: admin=true, role=admin • Server Check: ${if (roleState.serverVerified) "PASSED" else "PENDING"}",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Button(
                            onClick = onSwitchToUserMode,
                            colors = ButtonDefaults.buttonColors(containerColor = CyanAccent, contentColor = Color.Black),
                            modifier = Modifier
                                .weight(1f)
                                .testTag("switch_to_user_mode_button")
                        ) {
                            Icon(Icons.Default.Visibility, contentDescription = null, modifier = Modifier.size(18.dp))
                            Spacer(modifier = Modifier.width(6.dp))
                            Text("User Mode", fontWeight = FontWeight.Bold)
                        }
                        OutlinedButton(
                            onClick = onRefreshVerification,
                            modifier = Modifier.weight(1f)
                        ) {
                            Icon(Icons.Default.Security, contentDescription = null, modifier = Modifier.size(18.dp))
                            Spacer(modifier = Modifier.width(6.dp))
                            Text("Re-Verify")
                        }
                    }
                }
            }

            // KBZPay Account Settings
            Card(
                modifier = Modifier.fillMaxWidth(),
                colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant),
                shape = RoundedCornerShape(12.dp)
            ) {
                Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text("KBZPay Configuration", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                        Switch(checked = kbzEnabled, onCheckedChange = { kbzEnabled = it })
                    }
                    OutlinedTextField(
                        value = kbzName,
                        onValueChange = { kbzName = it },
                        label = { Text("KBZPay Account Name") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth()
                    )
                    OutlinedTextField(
                        value = kbzPhone,
                        onValueChange = { kbzPhone = it },
                        label = { Text("KBZPay Phone Number") },
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Phone),
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth()
                    )
                }
            }

            // WavePay Account Settings
            Card(
                modifier = Modifier.fillMaxWidth(),
                colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant),
                shape = RoundedCornerShape(12.dp)
            ) {
                Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text("WavePay Configuration", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                        Switch(checked = waveEnabled, onCheckedChange = { waveEnabled = it })
                    }
                    OutlinedTextField(
                        value = waveName,
                        onValueChange = { waveName = it },
                        label = { Text("WavePay Account Name") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth()
                    )
                    OutlinedTextField(
                        value = wavePhone,
                        onValueChange = { wavePhone = it },
                        label = { Text("WavePay Phone Number") },
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Phone),
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth()
                    )
                }
            }

            // Platform & Coin Defaults
            Card(
                modifier = Modifier.fillMaxWidth(),
                colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant),
                shape = RoundedCornerShape(12.dp)
            ) {
                Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    Text("Platform & Monetization", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                    OutlinedTextField(
                        value = contactInfo,
                        onValueChange = { contactInfo = it },
                        label = { Text("Payment Support Contact Info") },
                        modifier = Modifier.fillMaxWidth()
                    )
                    OutlinedTextField(
                        value = defaultCoinCost,
                        onValueChange = { defaultCoinCost = it.filter { ch -> ch.isDigit() } },
                        label = { Text("Default Premium Chapter Coin Cost") },
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth()
                    )

                    Text("Supported Languages", fontWeight = FontWeight.SemiBold)
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        listOf("my", "en").forEach { lang ->
                            val selected = selectedLanguages.contains(lang)
                            CategoryChip(
                                label = lang.uppercase(),
                                isSelected = selected,
                                onClick = {
                                    val updated = if (selected && selectedLanguages.size > 1) selectedLanguages - lang else selectedLanguages + lang
                                    selectedLanguages = updated
                                }
                            )
                        }
                    }

                    Text("Enabled Categories", fontWeight = FontWeight.SemiBold)
                    FlowRow(
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        listOf("NOVEL", "MANGA", "MANHWA", "MANHUA", "LIGHT_NOVEL").forEach { cat ->
                            val selected = selectedCategories.contains(cat)
                            CategoryChip(
                                label = cat,
                                isSelected = selected,
                                onClick = {
                                    val updated = if (selected && selectedCategories.size > 1) selectedCategories - cat else selectedCategories + cat
                                    selectedCategories = updated
                                }
                            )
                        }
                    }

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text("Maintenance Mode", fontWeight = FontWeight.Bold, color = AmberGold)
                            Text("Displays maintenance notice in User Mode", style = MaterialTheme.typography.bodySmall)
                        }
                        Switch(checked = maintenanceMode, onCheckedChange = { maintenanceMode = it })
                    }
                }
            }

            Button(
                enabled = !isSaving,
                onClick = {
                    isSaving = true
                    scope.launch {
                        val updated = AppSettings(
                            kbzPayAccountName = kbzName.trim(),
                            kbzPayPhone = kbzPhone.trim(),
                            kbzPayEnabled = kbzEnabled,
                            wavePayAccountName = waveName.trim(),
                            wavePayPhone = wavePhone.trim(),
                            wavePayEnabled = waveEnabled,
                            paymentContactInfo = contactInfo.trim(),
                            defaultChapterCoinCost = (defaultCoinCost.toLongOrNull() ?: 20L).coerceAtLeast(1L),
                            supportedLanguages = selectedLanguages.toList(),
                            enabledCategories = selectedCategories.toList(),
                            maintenanceMode = maintenanceMode
                        )
                        val res = adminRepository.updateAppSettings(updated)
                        isSaving = false
                        if (res.isSuccess) {
                            snackbarHostState.showSnackbar("App & payment settings saved")
                        } else {
                            snackbarHostState.showSnackbar(res.exceptionOrNull()?.message ?: "Failed to save settings")
                        }
                    }
                },
                modifier = Modifier
                    .fillMaxWidth()
                    .height(52.dp)
                    .testTag("save_admin_settings_button"),
                colors = ButtonDefaults.buttonColors(containerColor = VioletPrimary)
            ) {
                if (isSaving) {
                    CircularProgressIndicator(modifier = Modifier.size(22.dp), color = Color.White)
                } else {
                    Text("Save Configuration", fontWeight = FontWeight.Bold)
                }
            }
        }
    }
}
