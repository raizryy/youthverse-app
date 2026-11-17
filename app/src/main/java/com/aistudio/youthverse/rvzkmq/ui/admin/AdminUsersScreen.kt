package com.aistudio.youthverse.rvzkmq.ui.admin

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
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.aistudio.youthverse.rvzkmq.data.model.UserProfile
import com.aistudio.youthverse.rvzkmq.data.repository.AdminRepository
import com.aistudio.youthverse.rvzkmq.data.role.AdminConstants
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
fun AdminUsersScreen(
    currentAdminUid: String,
    adminRepository: AdminRepository
) {
    val scope = rememberCoroutineScope()
    val snackbarHostState = remember { SnackbarHostState() }
    val users by remember {
        adminRepository.observeAllUsersForAdmin().catch { emit(emptyList()) }
    }.collectAsStateWithLifecycle(initialValue = emptyList())

    var searchQuery by remember { mutableStateOf("") }
    var filterTab by remember { mutableStateOf("ALL") }

    var coinAdjustTarget by remember { mutableStateOf<UserProfile?>(null) }
    var statusConfirmTarget by remember { mutableStateOf<Pair<UserProfile, String>?>(null) }
    var isProcessingAction by remember { mutableStateOf(false) }

    val filteredUsers = remember(users, searchQuery, filterTab) {
        users.filter { user ->
            val matchesFilter = when (filterTab) {
                "ADMINS" -> user.uid == AdminConstants.AUTHORIZED_ADMIN_UID &&
                    user.role.equals("ADMIN", ignoreCase = true)
                "RESTRICTED" -> user.accountStatus.equals("RESTRICTED", ignoreCase = true)
                else -> true
            }
            val q = searchQuery.trim().lowercase()
            val matchesQuery = q.isEmpty() ||
                user.displayName.lowercase().contains(q) ||
                user.username.lowercase().contains(q) ||
                user.email.lowercase().contains(q) ||
                user.uid.lowercase().contains(q)
            matchesFilter && matchesQuery
        }
    }

    Scaffold(
        snackbarHost = { SnackbarHost(snackbarHostState) },
        topBar = { YouthVerseTopBar(title = "Users & Access Control") }
    ) { padding ->
        LazyColumn(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            item {
                Card(
                    modifier = Modifier.fillMaxWidth(),
                    colors = CardDefaults.cardColors(containerColor = VioletPrimary.copy(alpha = 0.12f)),
                    shape = RoundedCornerShape(10.dp)
                ) {
                    Row(
                        modifier = Modifier.padding(12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp)
                    ) {
                        Icon(Icons.Default.Security, contentDescription = null, tint = CyanAccent)
                        Text(
                            text = "Single Administrator Policy: Only @${AdminConstants.AUTHORIZED_ADMIN_USERNAME} (${AdminConstants.AUTHORIZED_ADMIN_EMAIL}) is permitted administrator access.",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurface
                        )
                    }
                }
                Spacer(modifier = Modifier.height(10.dp))
                OutlinedTextField(
                    value = searchQuery,
                    onValueChange = { searchQuery = it },
                    label = { Text("Search by username, name, email, or UID") },
                    leadingIcon = { Icon(Icons.Default.Search, contentDescription = null) },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth()
                )
                Spacer(modifier = Modifier.height(8.dp))
                LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    items(listOf("ALL", "ADMINS", "RESTRICTED")) { tab ->
                        CategoryChip(
                            label = tab,
                            isSelected = filterTab == tab,
                            onClick = { filterTab = tab }
                        )
                    }
                }
            }

            if (filteredUsers.isEmpty()) {
                item {
                    EmptyStateView(
                        icon = Icons.Default.PeopleOutline,
                        title = "No Matching Users",
                        subtitle = "Registered accounts will appear here."
                    )
                }
            } else {
                items(filteredUsers, key = { it.uid.ifBlank { it.id } }) { user ->
                    val targetUid = user.uid.ifBlank { user.id }
                    val isSelf = targetUid == currentAdminUid
                    val isInitialAdmin = targetUid == AdminConstants.AUTHORIZED_ADMIN_UID
                    val isUserAdmin = isInitialAdmin && user.role.equals("ADMIN", ignoreCase = true)
                    val isRestricted = user.accountStatus.equals("RESTRICTED", ignoreCase = true)

                    Card(
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("admin_user_card_$targetUid"),
                        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant),
                        shape = RoundedCornerShape(12.dp)
                    ) {
                        Column(
                            modifier = Modifier.padding(14.dp),
                            verticalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Column(modifier = Modifier.weight(1f)) {
                                    Text(
                                        text = user.displayName.ifBlank { user.username.ifBlank { "Reader" } } + if (isSelf) " (You)" else "",
                                        style = MaterialTheme.typography.titleMedium,
                                        fontWeight = FontWeight.Bold,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis
                                    )
                                    if (user.username.isNotBlank()) {
                                        Text(
                                            text = "@${user.username}",
                                            style = MaterialTheme.typography.labelMedium,
                                            color = CyanAccent,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis
                                        )
                                    }
                                    Text(
                                        text = user.email.ifBlank { targetUid },
                                        style = MaterialTheme.typography.bodySmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis
                                    )
                                    Text(
                                        text = "UID: $targetUid",
                                        style = MaterialTheme.typography.labelSmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant
                                    )
                                }
                                Column(horizontalAlignment = Alignment.End, verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                    Surface(
                                        shape = RoundedCornerShape(4.dp),
                                        color = if (isUserAdmin) VioletPrimary.copy(alpha = 0.25f) else CyanAccent.copy(alpha = 0.15f)
                                    ) {
                                        Text(
                                            text = if (isUserAdmin) "PRIMARY ADMIN" else "USER",
                                            color = if (isUserAdmin) VioletPrimary else CyanAccent,
                                            style = MaterialTheme.typography.labelSmall,
                                            fontWeight = FontWeight.Bold,
                                            modifier = Modifier.padding(horizontal = 8.dp, vertical = 2.dp)
                                        )
                                    }
                                    if (isRestricted) {
                                        Surface(
                                            shape = RoundedCornerShape(4.dp),
                                            color = ErrorRed.copy(alpha = 0.2f)
                                        ) {
                                            Text(
                                                text = "RESTRICTED",
                                                color = ErrorRed,
                                                style = MaterialTheme.typography.labelSmall,
                                                fontWeight = FontWeight.Bold,
                                                modifier = Modifier.padding(horizontal = 8.dp, vertical = 2.dp)
                                            )
                                        }
                                    }
                                }
                            }

                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Text(
                                    text = "Coin Balance: ${user.coinBalance} Coins",
                                    style = MaterialTheme.typography.bodyMedium,
                                    fontWeight = FontWeight.SemiBold,
                                    color = AmberGold
                                )
                            }

                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.spacedBy(8.dp)
                            ) {
                                OutlinedButton(
                                    onClick = { coinAdjustTarget = user },
                                    modifier = Modifier.weight(1f)
                                ) {
                                    Icon(Icons.Default.MonetizationOn, contentDescription = null, modifier = Modifier.size(16.dp), tint = AmberGold)
                                    Spacer(modifier = Modifier.width(4.dp))
                                    Text("Adjust Coins", maxLines = 1)
                                }

                                OutlinedButton(
                                    enabled = !isSelf && !isInitialAdmin,
                                    onClick = {
                                        val nextStatus = if (isRestricted) "ACTIVE" else "RESTRICTED"
                                        statusConfirmTarget = user to nextStatus
                                    },
                                    modifier = Modifier.weight(1f)
                                ) {
                                    Text(
                                        text = if (isRestricted) "Activate" else "Restrict",
                                        color = if (isRestricted) SuccessGreen else ErrorRed,
                                        maxLines = 1
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    // Coin Adjustment Dialog
    if (coinAdjustTarget != null) {
        val target = coinAdjustTarget!!
        var deltaText by remember(target.uid, target.id) { mutableStateOf("") }
        var isCredit by remember(target.uid, target.id) { mutableStateOf(true) }
        var reason by remember(target.uid, target.id) { mutableStateOf("") }
        var dialogError by remember(target.uid, target.id) { mutableStateOf<String?>(null) }
        var pendingIdempotencyKey by remember(target.uid, target.id) {
            mutableStateOf(AdminRepository.newCoinAdjustmentIdempotencyKey())
        }
        AlertDialog(
            onDismissRequest = { if (!isProcessingAction) coinAdjustTarget = null },
            title = { Text("Adjust Coins (${target.displayName.ifBlank { target.email }})") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text("Current balance: ${target.coinBalance} Coins", color = AmberGold, fontWeight = FontWeight.Bold)
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        FilterChip(
                            selected = isCredit,
                            onClick = {
                                if (!isCredit) {
                                    isCredit = true
                                    pendingIdempotencyKey = AdminRepository.newCoinAdjustmentIdempotencyKey()
                                    dialogError = null
                                }
                            },
                            label = { Text("+ Credit") }
                        )
                        FilterChip(
                            selected = !isCredit,
                            onClick = {
                                if (isCredit) {
                                    isCredit = false
                                    pendingIdempotencyKey = AdminRepository.newCoinAdjustmentIdempotencyKey()
                                    dialogError = null
                                }
                            },
                            label = { Text("- Deduct") }
                        )
                    }
                    OutlinedTextField(
                        value = deltaText,
                        onValueChange = {
                            val filtered = it.filter { ch -> ch.isDigit() }
                            if (filtered != deltaText) {
                                deltaText = filtered
                                pendingIdempotencyKey = AdminRepository.newCoinAdjustmentIdempotencyKey()
                                dialogError = null
                            }
                        },
                        label = { Text("Amount (Coins)") },
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth()
                    )
                    OutlinedTextField(
                        value = reason,
                        onValueChange = {
                            if (it != reason) {
                                reason = it
                                pendingIdempotencyKey = AdminRepository.newCoinAdjustmentIdempotencyKey()
                                dialogError = null
                            }
                        },
                        label = { Text("Reason *") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth()
                    )
                    dialogError?.let { err ->
                        Text(
                            text = err,
                            color = ErrorRed,
                            style = MaterialTheme.typography.bodySmall
                        )
                    }
                }
            },
            confirmButton = {
                Button(
                    enabled = !isProcessingAction,
                    onClick = {
                        val absAmount = deltaText.toIntOrNull() ?: 0
                        if (absAmount <= 0 || reason.isBlank()) {
                            dialogError = "Please enter a positive coin amount and reason."
                            return@Button
                        }
                        val signedDelta = if (isCredit) absAmount else -absAmount
                        isProcessingAction = true
                        dialogError = null
                        scope.launch {
                            val res = adminRepository.updateUserCoins(
                                targetUid = target.uid.ifBlank { target.id },
                                deltaCoins = signedDelta,
                                reason = reason.trim(),
                                idempotencyKey = pendingIdempotencyKey
                            )
                            isProcessingAction = false
                            res.onSuccess { newBal ->
                                coinAdjustTarget = null
                                snackbarHostState.showSnackbar("Updated balance to $newBal Coins")
                            }.onFailure { err ->
                                dialogError = err.message ?: "Failed to adjust coins. Tap Retry to safely reuse this request key."
                            }
                        }
                    },
                    colors = ButtonDefaults.buttonColors(containerColor = VioletPrimary)
                ) {
                    Text(
                        when {
                            isProcessingAction -> "Saving…"
                            dialogError != null -> "Retry"
                            else -> "Apply"
                        }
                    )
                }
            },
            dismissButton = {
                TextButton(enabled = !isProcessingAction, onClick = { coinAdjustTarget = null }) {
                    Text("Cancel")
                }
            }
        )
    }

    // Account Status Confirmation Dialog
    if (statusConfirmTarget != null) {
        val (target, nextStatus) = statusConfirmTarget!!
        AlertDialog(
            onDismissRequest = { if (!isProcessingAction) statusConfirmTarget = null },
            title = { Text(if (nextStatus == "RESTRICTED") "Restrict Account?" else "Activate Account?") },
            text = {
                Text(
                    if (nextStatus == "RESTRICTED") {
                        "Disable authentication and restrict ${target.email.ifBlank { target.uid }}?"
                    } else {
                        "Re-enable authentication access for ${target.email.ifBlank { target.uid }}?"
                    }
                )
            },
            confirmButton = {
                Button(
                    enabled = !isProcessingAction,
                    onClick = {
                        isProcessingAction = true
                        scope.launch {
                            val res = adminRepository.updateUserAccountStatus(target.uid.ifBlank { target.id }, nextStatus)
                            isProcessingAction = false
                            statusConfirmTarget = null
                            if (res.isSuccess) {
                                snackbarHostState.showSnackbar("Account status updated to $nextStatus")
                            } else {
                                snackbarHostState.showSnackbar(res.exceptionOrNull()?.message ?: "Failed to update account status")
                            }
                        }
                    },
                    colors = ButtonDefaults.buttonColors(containerColor = if (nextStatus == "RESTRICTED") ErrorRed else SuccessGreen)
                ) {
                    Text(if (isProcessingAction) "Updating…" else "Confirm")
                }
            },
            dismissButton = {
                TextButton(enabled = !isProcessingAction, onClick = { statusConfirmTarget = null }) {
                    Text("Cancel")
                }
            }
        )
    }
}
