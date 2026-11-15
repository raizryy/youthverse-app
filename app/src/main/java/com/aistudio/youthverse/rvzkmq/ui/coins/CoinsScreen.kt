package com.aistudio.youthverse.rvzkmq.ui.coins

import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.CloudUpload
import androidx.compose.material.icons.filled.MonetizationOn
import androidx.compose.material.icons.filled.ReceiptLong
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.aistudio.youthverse.rvzkmq.data.model.AppSettings
import com.aistudio.youthverse.rvzkmq.data.model.CoinPackage
import com.aistudio.youthverse.rvzkmq.data.model.PaymentOrder
import com.aistudio.youthverse.rvzkmq.data.remote.CloudinaryService
import com.aistudio.youthverse.rvzkmq.data.repository.CoinsRepository
import com.aistudio.youthverse.rvzkmq.data.repository.UserRepository
import com.aistudio.youthverse.rvzkmq.ui.components.CategoryChip
import com.aistudio.youthverse.rvzkmq.ui.components.EmptyStateView
import com.aistudio.youthverse.rvzkmq.ui.components.YouthVerseTopBar
import com.aistudio.youthverse.rvzkmq.ui.theme.AmberGold
import com.aistudio.youthverse.rvzkmq.ui.theme.CyanAccent
import com.aistudio.youthverse.rvzkmq.ui.theme.ErrorRed
import com.aistudio.youthverse.rvzkmq.ui.theme.SuccessGreen
import com.aistudio.youthverse.rvzkmq.ui.theme.VioletPrimary
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.launch

@Composable
fun CoinsScreen(
    userRepository: UserRepository,
    coinsRepository: CoinsRepository
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val snackbarHostState = remember { SnackbarHostState() }
    val cloudinaryService = remember { CloudinaryService() }

    val uid = userRepository.getCurrentUserId() ?: ""
    val profile by remember(uid) {
        userRepository.observeProfile().catch { emit(null) }
    }.collectAsStateWithLifecycle(initialValue = null)
    val packages by remember {
        coinsRepository.observeActiveCoinPackages().catch { emit(emptyList()) }
    }.collectAsStateWithLifecycle(initialValue = emptyList())
    val settings by remember {
        coinsRepository.observeAppSettings().catch { emit(AppSettings()) }
    }.collectAsStateWithLifecycle(initialValue = AppSettings())
    val orders by remember(uid) {
        if (uid.isNotBlank()) coinsRepository.observeUserOrders(uid).catch { emit(emptyList()) }
        else flowOf(emptyList())
    }.collectAsStateWithLifecycle(initialValue = emptyList())

    var selectedPackage by remember { mutableStateOf<CoinPackage?>(null) }
    var paymentMethod by remember { mutableStateOf("KBZPAY") }
    var referenceId by remember { mutableStateOf("") }
    var receiptUrl by remember { mutableStateOf("") }
    var isUploadingReceipt by remember { mutableStateOf(false) }
    var isSubmitting by remember { mutableStateOf(false) }

    val receiptPicker = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.PickVisualMedia()
    ) { uri: Uri? ->
        if (uri != null) {
            scope.launch {
                isUploadingReceipt = true
                val res = cloudinaryService.uploadPaymentReceipt(context, uri)
                isUploadingReceipt = false
                res.onSuccess { receiptUrl = it }
                    .onFailure { snackbarHostState.showSnackbar("Receipt upload failed: ${it.message}") }
            }
        }
    }

    Scaffold(
        snackbarHost = { SnackbarHost(snackbarHostState) },
        topBar = { YouthVerseTopBar(title = "YouthVerse Coins") }
    ) { padding ->
        LazyColumn(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp)
        ) {
            // Wallet Balance Card
            item {
                Card(
                    modifier = Modifier.fillMaxWidth(),
                    colors = CardDefaults.cardColors(containerColor = VioletPrimary.copy(alpha = 0.2f)),
                    shape = RoundedCornerShape(16.dp)
                ) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(20.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Column {
                            Text("Available Coin Balance", style = MaterialTheme.typography.labelLarge)
                            Spacer(modifier = Modifier.height(4.dp))
                            Text(
                                text = "${profile?.coinBalance ?: 0L} Coins",
                                style = MaterialTheme.typography.headlineMedium,
                                fontWeight = FontWeight.ExtraBold,
                                color = AmberGold,
                                modifier = Modifier.testTag("user_coin_balance")
                            )
                        }
                        Icon(
                            imageVector = Icons.Default.MonetizationOn,
                            contentDescription = null,
                            tint = AmberGold,
                            modifier = Modifier.size(44.dp)
                        )
                    }
                }
            }

            // Payment Account Instructions Card
            if (settings.kbzPayEnabled || settings.wavePayEnabled) {
                item {
                    Card(
                        modifier = Modifier.fillMaxWidth(),
                        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant),
                        shape = RoundedCornerShape(12.dp)
                    ) {
                        Column(
                            modifier = Modifier.padding(14.dp),
                            verticalArrangement = Arrangement.spacedBy(6.dp)
                        ) {
                            Text("Top-Up Payment Accounts", fontWeight = FontWeight.Bold)
                            if (settings.kbzPayEnabled && settings.kbzPayPhone.isNotBlank()) {
                                Text(
                                    text = "KBZPay: ${settings.kbzPayPhone} (${settings.kbzPayAccountName.ifBlank { "Official" }})",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = CyanAccent
                                )
                            }
                            if (settings.wavePayEnabled && settings.wavePayPhone.isNotBlank()) {
                                Text(
                                    text = "WavePay: ${settings.wavePayPhone} (${settings.wavePayAccountName.ifBlank { "Official" }})",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = AmberGold
                                )
                            }
                            if (settings.paymentContactInfo.isNotBlank()) {
                                Text(
                                    text = settings.paymentContactInfo,
                                    style = MaterialTheme.typography.labelSmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant
                                )
                            }
                        }
                    }
                }
            }

            item {
                Text("Select a Coin Package", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
            }

            if (packages.isEmpty()) {
                item {
                    EmptyStateView(
                        icon = Icons.Default.MonetizationOn,
                        title = "No Packages Available",
                        subtitle = "Administrators will publish KBZPay & WavePay coin packages soon."
                    )
                }
            } else {
                items(packages, key = { it.id }) { pkg ->
                    Card(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable {
                                selectedPackage = pkg
                                referenceId = ""
                                receiptUrl = ""
                            }
                            .testTag("coin_package_${pkg.id}"),
                        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant),
                        shape = RoundedCornerShape(12.dp)
                    ) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(14.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Column {
                                Text(pkg.name, fontWeight = FontWeight.Bold, style = MaterialTheme.typography.titleMedium)
                                Text(
                                    text = if (pkg.bonusCoins > 0) "${pkg.coins} + ${pkg.bonusCoins} Bonus Coins" else "${pkg.coins} Coins",
                                    color = AmberGold,
                                    style = MaterialTheme.typography.bodySmall
                                )
                            }
                            Button(
                                onClick = {
                                    selectedPackage = pkg
                                    referenceId = ""
                                    receiptUrl = ""
                                },
                                colors = ButtonDefaults.buttonColors(containerColor = VioletPrimary)
                            ) {
                                Text("${pkg.priceMmk} MMK", fontWeight = FontWeight.Bold)
                            }
                        }
                    }
                }
            }

            item {
                Spacer(modifier = Modifier.height(6.dp))
                Text("My Payment Orders (${orders.size})", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
            }

            if (orders.isEmpty()) {
                item {
                    EmptyStateView(
                        icon = Icons.Default.ReceiptLong,
                        title = "No Top-Up Orders Yet",
                        subtitle = "Select a coin package above to submit a KBZPay or WavePay order."
                    )
                }
            } else {
                items(orders, key = { it.id }) { order ->
                    UserOrderCard(order)
                }
            }
        }
    }

    if (selectedPackage != null) {
        val pkg = selectedPackage!!
        AlertDialog(
            onDismissRequest = { if (!isSubmitting && !isUploadingReceipt) selectedPackage = null },
            title = { Text("Purchase ${pkg.name}") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text(
                        text = "Amount: ${pkg.priceMmk} MMK -> ${pkg.coins + pkg.bonusCoins} Coins",
                        color = AmberGold,
                        fontWeight = FontWeight.Bold
                    )
                    Text("Payment Method:", style = MaterialTheme.typography.labelMedium)
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        if (settings.kbzPayEnabled) {
                            CategoryChip(
                                label = "KBZPAY",
                                isSelected = paymentMethod == "KBZPAY",
                                onClick = { paymentMethod = "KBZPAY" }
                            )
                        }
                        if (settings.wavePayEnabled) {
                            CategoryChip(
                                label = "WAVEPAY",
                                isSelected = paymentMethod == "WAVEPAY",
                                onClick = { paymentMethod = "WAVEPAY" }
                            )
                        }
                    }
                    OutlinedTextField(
                        value = referenceId,
                        onValueChange = { referenceId = it },
                        label = { Text("Transaction / Reference ID *") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth()
                    )
                    OutlinedButton(
                        enabled = !isUploadingReceipt && !isSubmitting,
                        onClick = {
                            receiptPicker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
                        },
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        if (isUploadingReceipt) {
                            CircularProgressIndicator(modifier = Modifier.size(18.dp))
                        } else {
                            Icon(Icons.Default.CloudUpload, contentDescription = null, modifier = Modifier.size(18.dp))
                            Spacer(modifier = Modifier.width(6.dp))
                            Text(if (receiptUrl.isBlank()) "Upload Receipt Screenshot (Optional)" else "Receipt Attached")
                        }
                    }
                }
            },
            confirmButton = {
                Button(
                    enabled = !isSubmitting && !isUploadingReceipt,
                    onClick = {
                        isSubmitting = true
                        scope.launch {
                            val res = coinsRepository.submitPaymentOrder(
                                selectedPackage = pkg,
                                paymentMethod = paymentMethod,
                                referenceId = referenceId,
                                receiptImageUrl = receiptUrl
                            )
                            isSubmitting = false
                            res.onSuccess {
                                selectedPackage = null
                                snackbarHostState.showSnackbar("Payment order submitted for admin verification")
                            }.onFailure { err ->
                                snackbarHostState.showSnackbar(err.message ?: "Unable to submit order")
                            }
                        }
                    },
                    colors = ButtonDefaults.buttonColors(containerColor = VioletPrimary)
                ) {
                    Text(if (isSubmitting) "Submitting…" else "Submit Order")
                }
            },
            dismissButton = {
                TextButton(
                    enabled = !isSubmitting && !isUploadingReceipt,
                    onClick = { selectedPackage = null }
                ) { Text("Cancel") }
            }
        )
    }
}

@Composable
private fun UserOrderCard(order: PaymentOrder) {
    val statusColor = when (order.status) {
        "APPROVED" -> SuccessGreen
        "REJECTED" -> ErrorRed
        else -> AmberGold
    }
    Card(
        modifier = Modifier.fillMaxWidth(),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant),
        shape = RoundedCornerShape(10.dp)
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(12.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Column(modifier = Modifier.weight(1f)) {
                Text("${order.packageName} (${order.coinsGranted} Coins)", fontWeight = FontWeight.Bold)
                Text(
                    text = "${order.paymentMethod} • ${order.amountMmk} MMK • Ref: ${order.referenceId}",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
                if (order.reviewNote.isNotBlank()) {
                    Text(order.reviewNote, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
            Surface(shape = RoundedCornerShape(4.dp), color = statusColor.copy(alpha = 0.2f)) {
                Text(
                    text = order.status,
                    color = statusColor,
                    style = MaterialTheme.typography.labelSmall,
                    fontWeight = FontWeight.Bold,
                    modifier = Modifier.padding(horizontal = 8.dp, vertical = 2.dp)
                )
            }
        }
    }
}
