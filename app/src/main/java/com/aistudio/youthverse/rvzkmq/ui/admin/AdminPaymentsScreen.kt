package com.aistudio.youthverse.rvzkmq.ui.admin

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import coil.compose.AsyncImage
import com.aistudio.youthverse.rvzkmq.data.model.CoinPackage
import com.aistudio.youthverse.rvzkmq.data.model.CoinTransaction
import com.aistudio.youthverse.rvzkmq.data.model.PaymentOrder
import com.aistudio.youthverse.rvzkmq.data.repository.AdminRepository
import com.aistudio.youthverse.rvzkmq.ui.components.CategoryChip
import com.aistudio.youthverse.rvzkmq.ui.components.EmptyStateView
import com.aistudio.youthverse.rvzkmq.ui.components.YouthVerseTopBar
import com.aistudio.youthverse.rvzkmq.ui.theme.AmberGold
import com.aistudio.youthverse.rvzkmq.ui.theme.CyanAccent
import com.aistudio.youthverse.rvzkmq.ui.theme.ErrorRed
import com.aistudio.youthverse.rvzkmq.ui.theme.SuccessGreen
import com.aistudio.youthverse.rvzkmq.ui.theme.VioletPrimary
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.launch

@Composable
fun AdminPaymentsScreen(
    adminRepository: AdminRepository
) {
    val scope = rememberCoroutineScope()
    val snackbarHostState = remember { SnackbarHostState() }

    val orders by remember {
        adminRepository.observeAllOrdersForAdmin().catch { emit(emptyList()) }
    }.collectAsStateWithLifecycle(initialValue = emptyList())
    val packages by remember {
        adminRepository.observeAllCoinPackagesForAdmin().catch { emit(emptyList()) }
    }.collectAsStateWithLifecycle(initialValue = emptyList())
    val transactions by remember {
        adminRepository.observeAllTransactionsForAdmin().catch { emit(emptyList()) }
    }.collectAsStateWithLifecycle(initialValue = emptyList())

    var selectedSection by remember { mutableIntStateOf(0) } // 0 Orders, 1 Packages, 2 Transactions
    var orderFilter by remember { mutableStateOf("PENDING") }
    var receiptPreviewUrl by remember { mutableStateOf<String?>(null) }
    var reviewTarget by remember { mutableStateOf<Pair<PaymentOrder, Boolean>?>(null) } // true=approve, false=reject
    var editingPackage by remember { mutableStateOf<CoinPackage?>(null) }
    var showCreatePackage by remember { mutableStateOf(false) }
    var isProcessing by remember { mutableStateOf(false) }

    val filteredOrders = remember(orders, orderFilter) {
        orders.filter { order ->
            when (orderFilter) {
                "PENDING", "APPROVED", "REJECTED" -> order.status == orderFilter
                "KBZPAY", "WAVEPAY" -> order.paymentMethod == orderFilter
                else -> true
            }
        }
    }

    Scaffold(
        snackbarHost = { SnackbarHost(snackbarHostState) },
        topBar = { YouthVerseTopBar(title = "Payments & Coins") },
        floatingActionButton = {
            if (selectedSection == 1) {
                FloatingActionButton(
                    onClick = { showCreatePackage = true },
                    containerColor = VioletPrimary,
                    contentColor = Color.White
                ) {
                    Icon(Icons.Default.Add, contentDescription = "Add Coin Package")
                }
            }
        }
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
        ) {
            TabRow(selectedTabIndex = selectedSection) {
                Tab(
                    selected = selectedSection == 0,
                    onClick = { selectedSection = 0 },
                    text = { Text("Orders (${orders.count { it.status == "PENDING" }})") }
                )
                Tab(
                    selected = selectedSection == 1,
                    onClick = { selectedSection = 1 },
                    text = { Text("Packages (${packages.size})") }
                )
                Tab(
                    selected = selectedSection == 2,
                    onClick = { selectedSection = 2 },
                    text = { Text("Ledger") }
                )
            }

            when (selectedSection) {
                0 -> {
                    LazyColumn(
                        modifier = Modifier.fillMaxSize(),
                        contentPadding = PaddingValues(16.dp),
                        verticalArrangement = Arrangement.spacedBy(12.dp)
                    ) {
                        item {
                            LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                items(listOf("PENDING", "ALL", "APPROVED", "REJECTED", "KBZPAY", "WAVEPAY")) { f ->
                                    CategoryChip(
                                        label = f,
                                        isSelected = orderFilter == f,
                                        onClick = { orderFilter = f }
                                    )
                                }
                            }
                        }

                        if (filteredOrders.isEmpty()) {
                            item {
                                EmptyStateView(
                                    icon = Icons.Default.ReceiptLong,
                                    title = "No Payment Orders",
                                    subtitle = "KBZPay and WavePay top-up orders appear here."
                                )
                            }
                        } else {
                            items(filteredOrders, key = { it.id }) { order ->
                                OrderAdminCard(
                                    order = order,
                                    actionsEnabled = !isProcessing,
                                    onPreviewReceipt = { url -> receiptPreviewUrl = url },
                                    onApprove = { if (!isProcessing) reviewTarget = order to true },
                                    onReject = { if (!isProcessing) reviewTarget = order to false }
                                )
                            }
                        }
                    }
                }
                1 -> {
                    LazyColumn(
                        modifier = Modifier.fillMaxSize(),
                        contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 16.dp, bottom = 88.dp),
                        verticalArrangement = Arrangement.spacedBy(12.dp)
                    ) {
                        if (packages.isEmpty()) {
                            item {
                                EmptyStateView(
                                    icon = Icons.Default.MonetizationOn,
                                    title = "No Coin Packages",
                                    subtitle = "Add KBZPay/WavePay coin packages for readers to purchase.",
                                    actionButtonText = "Add Package",
                                    onActionClick = { showCreatePackage = true }
                                )
                            }
                        } else {
                            items(packages, key = { it.id }) { pkg ->
                                Card(
                                    modifier = Modifier.fillMaxWidth(),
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
                                        Column(modifier = Modifier.weight(1f)) {
                                            Text(pkg.name, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                                            Text(
                                                text = "${pkg.coins} + ${pkg.bonusCoins} Bonus Coins • ${pkg.priceMmk} MMK",
                                                style = MaterialTheme.typography.bodySmall,
                                                color = AmberGold
                                            )
                                            Text(
                                                text = if (pkg.active) "ACTIVE" else "HIDDEN",
                                                style = MaterialTheme.typography.labelSmall,
                                                color = if (pkg.active) SuccessGreen else MaterialTheme.colorScheme.onSurfaceVariant
                                            )
                                        }
                                        Row {
                                            IconButton(onClick = { editingPackage = pkg }) {
                                                Icon(Icons.Default.Edit, contentDescription = "Edit Package", tint = CyanAccent)
                                            }
                                            IconButton(onClick = {
                                                scope.launch {
                                                    adminRepository.deleteCoinPackage(pkg.id)
                                                        .onFailure { snackbarHostState.showSnackbar(it.message ?: "Delete failed") }
                                                }
                                            }) {
                                                Icon(Icons.Default.Delete, contentDescription = "Delete Package", tint = ErrorRed)
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
                else -> {
                    LazyColumn(
                        modifier = Modifier.fillMaxSize(),
                        contentPadding = PaddingValues(16.dp),
                        verticalArrangement = Arrangement.spacedBy(10.dp)
                    ) {
                        if (transactions.isEmpty()) {
                            item {
                                EmptyStateView(
                                    icon = Icons.Default.History,
                                    title = "No Transactions Recorded",
                                    subtitle = "Approved orders, coin adjustments, and chapter unlocks are logged here."
                                )
                            }
                        } else {
                            items(transactions, key = { it.id }) { tx ->
                                TransactionLedgerCard(tx)
                            }
                        }
                    }
                }
            }
        }
    }

    if (receiptPreviewUrl != null) {
        AlertDialog(
            onDismissRequest = { receiptPreviewUrl = null },
            title = { Text("Payment Receipt") },
            text = {
                AsyncImage(
                    model = receiptPreviewUrl,
                    contentDescription = "Payment Receipt Screenshot",
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(340.dp)
                        .clip(RoundedCornerShape(8.dp)),
                    contentScale = ContentScale.Fit
                )
            },
            confirmButton = {
                TextButton(onClick = { receiptPreviewUrl = null }) { Text("Close") }
            }
        )
    }

    if (reviewTarget != null) {
        val (order, isApprove) = reviewTarget!!
        var note by remember { mutableStateOf(if (isApprove) "Verified ${order.paymentMethod} transaction" else "") }
        AlertDialog(
            onDismissRequest = { if (!isProcessing) reviewTarget = null },
            title = { Text(if (isApprove) "Approve Order & Credit Coins?" else "Reject Payment Order?") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text(
                        text = if (isApprove) {
                            "Approve ${order.coinsGranted} Coins for ${order.userEmail.ifBlank { order.userId }} (${order.amountMmk} MMK via ${order.paymentMethod}, Ref: ${order.referenceId})?"
                        } else {
                            "Reject order Ref: ${order.referenceId}? No coins will be credited."
                        }
                    )
                    OutlinedTextField(
                        value = note,
                        onValueChange = { note = it },
                        label = { Text(if (isApprove) "Approval Note" else "Rejection Reason *") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth()
                    )
                }
            },
            confirmButton = {
                Button(
                    enabled = !isProcessing,
                    onClick = {
                        if (isProcessing) return@Button
                        if (!isApprove && note.isBlank()) return@Button
                        isProcessing = true
                        scope.launch {
                            val res = if (isApprove) {
                                adminRepository.approvePaymentOrder(order.id, note.trim())
                            } else {
                                adminRepository.rejectPaymentOrder(order.id, note.trim())
                            }
                            isProcessing = false
                            reviewTarget = null
                            if (res.isSuccess) {
                                snackbarHostState.showSnackbar(if (isApprove) "Order approved and coins credited" else "Order rejected")
                            } else {
                                snackbarHostState.showSnackbar(res.exceptionOrNull()?.message ?: "Action failed")
                            }
                        }
                    },
                    colors = ButtonDefaults.buttonColors(containerColor = if (isApprove) SuccessGreen else ErrorRed)
                ) {
                    Text(if (isProcessing) "Processing…" else if (isApprove) "Approve" else "Reject")
                }
            },
            dismissButton = {
                TextButton(enabled = !isProcessing, onClick = { reviewTarget = null }) { Text("Cancel") }
            }
        )
    }

    if (showCreatePackage || editingPackage != null) {
        val initial = editingPackage
        CoinPackageEditorDialog(
            initial = initial,
            onDismiss = {
                showCreatePackage = false
                editingPackage = null
            },
            onSave = { pkg ->
                scope.launch {
                    val res = adminRepository.upsertCoinPackage(pkg)
                    if (res.isSuccess) {
                        showCreatePackage = false
                        editingPackage = null
                        snackbarHostState.showSnackbar("Coin package saved")
                    } else {
                        snackbarHostState.showSnackbar(res.exceptionOrNull()?.message ?: "Failed to save package")
                    }
                }
            }
        )
    }
}

@Composable
private fun OrderAdminCard(
    order: PaymentOrder,
    actionsEnabled: Boolean = true,
    onPreviewReceipt: (String) -> Unit,
    onApprove: () -> Unit,
    onReject: () -> Unit
) {
    val statusColor = when (order.status) {
        "APPROVED" -> SuccessGreen
        "REJECTED" -> ErrorRed
        else -> AmberGold
    }
    Card(
        modifier = Modifier.fillMaxWidth(),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant),
        shape = RoundedCornerShape(12.dp)
    ) {
        Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text("${order.packageName} • ${order.coinsGranted} Coins", fontWeight = FontWeight.Bold)
                    Text(
                        text = "${order.amountMmk} MMK • ${order.paymentMethod}",
                        style = MaterialTheme.typography.bodySmall,
                        color = CyanAccent
                    )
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

            Text(
                text = "User: ${order.userEmail.ifBlank { order.userId }}\nRef ID: ${order.referenceId}",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )

            if (order.receiptImageUrl.isNotBlank()) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    modifier = Modifier.clickable { onPreviewReceipt(order.receiptImageUrl) }
                ) {
                    Icon(Icons.Default.Image, contentDescription = null, tint = CyanAccent, modifier = Modifier.size(16.dp))
                    Spacer(modifier = Modifier.width(6.dp))
                    Text("Tap to view receipt screenshot", color = CyanAccent, style = MaterialTheme.typography.labelMedium)
                }
            }

            if (order.status == "PENDING") {
                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedButton(enabled = actionsEnabled, onClick = onReject, modifier = Modifier.weight(1f)) {
                        Text("Reject", color = ErrorRed)
                    }
                    Button(
                        enabled = actionsEnabled,
                        onClick = onApprove,
                        colors = ButtonDefaults.buttonColors(containerColor = SuccessGreen),
                        modifier = Modifier.weight(1f)
                    ) {
                        Text("Approve")
                    }
                }
            } else if (order.reviewNote.isNotBlank()) {
                Text(
                    text = "Note: ${order.reviewNote}",
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
            }
        }
    }
}

@Composable
private fun TransactionLedgerCard(tx: CoinTransaction) {
    val isPositive = tx.amountCoins > 0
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
                Text(tx.type, fontWeight = FontWeight.Bold, style = MaterialTheme.typography.bodyMedium)
                Text(
                    text = tx.note.ifBlank { tx.userId },
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
                Text(
                    text = "Balance: ${tx.balanceBefore} -> ${tx.balanceAfter}",
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
            }
            Text(
                text = if (isPositive) "+${tx.amountCoins}" else "${tx.amountCoins}",
                color = if (isPositive) SuccessGreen else if (tx.amountCoins < 0) AmberGold else MaterialTheme.colorScheme.onSurfaceVariant,
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.Bold
            )
        }
    }
}

@Composable
private fun CoinPackageEditorDialog(
    initial: CoinPackage?,
    onDismiss: () -> Unit,
    onSave: (CoinPackage) -> Unit
) {
    var name by remember { mutableStateOf(initial?.name ?: "") }
    var coins by remember { mutableStateOf(initial?.coins?.takeIf { it > 0 }?.toString() ?: "100") }
    var bonusCoins by remember { mutableStateOf(initial?.bonusCoins?.toString() ?: "0") }
    var priceMmk by remember { mutableStateOf(initial?.priceMmk?.takeIf { it > 0 }?.toString() ?: "3000") }
    var active by remember { mutableStateOf(initial?.active ?: true) }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(if (initial == null) "Create Coin Package" else "Edit Coin Package") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedTextField(value = name, onValueChange = { name = it }, label = { Text("Package Name *") }, singleLine = true)
                OutlinedTextField(
                    value = coins,
                    onValueChange = { coins = it.filter { c -> c.isDigit() } },
                    label = { Text("Base Coins *") },
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                    singleLine = true
                )
                OutlinedTextField(
                    value = bonusCoins,
                    onValueChange = { bonusCoins = it.filter { c -> c.isDigit() } },
                    label = { Text("Bonus Coins") },
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                    singleLine = true
                )
                OutlinedTextField(
                    value = priceMmk,
                    onValueChange = { priceMmk = it.filter { c -> c.isDigit() } },
                    label = { Text("Price (MMK) *") },
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                    singleLine = true
                )
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Checkbox(checked = active, onCheckedChange = { active = it })
                    Text("Visible to users")
                }
            }
        },
        confirmButton = {
            Button(
                onClick = {
                    val c = coins.toLongOrNull() ?: 0L
                    val p = priceMmk.toLongOrNull() ?: 0L
                    if (name.isBlank() || c <= 0 || p <= 0) return@Button
                    onSave(
                        CoinPackage(
                            id = initial?.id ?: "",
                            name = name.trim(),
                            coins = c,
                            bonusCoins = bonusCoins.toLongOrNull() ?: 0L,
                            priceMmk = p,
                            active = active,
                            sortOrder = initial?.sortOrder ?: p
                        )
                    )
                },
                colors = ButtonDefaults.buttonColors(containerColor = VioletPrimary)
            ) { Text("Save") }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) { Text("Cancel") }
        }
    )
}
