package com.aistudio.youthverse.rvzkmq.ui.admin

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.aistudio.youthverse.rvzkmq.data.model.ContentItem
import com.aistudio.youthverse.rvzkmq.data.remote.cloudflare.CloudflareBackendProvider
import com.aistudio.youthverse.rvzkmq.data.repository.AdminRepository
import com.aistudio.youthverse.rvzkmq.data.repository.CascadeDeletionPhase
import com.aistudio.youthverse.rvzkmq.data.repository.ContentRepository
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
fun AdminDashboardScreen(
    contentRepository: ContentRepository,
    adminRepository: AdminRepository? = null,
    onNavigateToCreateContent: () -> Unit,
    onNavigateToEditContent: (String) -> Unit,
    onNavigateToAddChapter: (String) -> Unit,
    onNavigateToManageChapters: (String) -> Unit = onNavigateToAddChapter,
    onNavigateToPayments: () -> Unit = {},
    onSwitchToUserMode: (() -> Unit)? = null,
    onBackClick: () -> Unit
) {
    val coroutineScope = rememberCoroutineScope()
    val allContent by remember {
        contentRepository.observeAllContentForAdmin().catch { emit(emptyList()) }
    }.collectAsStateWithLifecycle(initialValue = emptyList())

    val allUsers by remember(adminRepository) {
        adminRepository?.observeAllUsersForAdmin()?.catch { emit(emptyList()) } ?: flowOf(emptyList())
    }.collectAsStateWithLifecycle(initialValue = emptyList())

    val allOrders by remember(adminRepository) {
        adminRepository?.observeAllOrdersForAdmin()?.catch { emit(emptyList()) } ?: flowOf(emptyList())
    }.collectAsStateWithLifecycle(initialValue = emptyList())

    val allChaptersSummary by remember(adminRepository) {
        adminRepository?.observeAllChaptersSummaryForAdmin()?.catch { emit(emptyList()) } ?: flowOf(emptyList())
    }.collectAsStateWithLifecycle(initialValue = emptyList())

    val deletionProgress by contentRepository.deletionProgress.collectAsStateWithLifecycle()

    var searchQuery by remember { mutableStateOf("") }
    var selectedCategory by remember { mutableStateOf("ALL") }

    val novelsCount = allContent.count { it.contentType == "NOVEL" }
    val mangaCount = allContent.count { it.contentType == "MANGA" }
    val manhwaCount = allContent.count { it.contentType == "MANHWA" }
    val manhuaCount = allContent.count { it.contentType == "MANHUA" }
    val lightNovelsCount = allContent.count { it.contentType == "LIGHT_NOVEL" }

    val totalChaptersCount = if (allChaptersSummary.isNotEmpty()) {
        allChaptersSummary.size.toLong()
    } else {
        allContent.sumOf { it.publishedChapterCount }
    }
    val premiumChaptersCount = allChaptersSummary.count { it.isPremium }
    val freeChaptersCount = allChaptersSummary.count { !it.isPremium }
    val pendingOrdersCount = allOrders.count { it.status == "PENDING" }

    val filteredContent = remember(allContent, searchQuery, selectedCategory) {
        allContent.filter { item ->
            val matchesCat = selectedCategory == "ALL" || item.contentType == selectedCategory
            val q = searchQuery.trim().lowercase()
            val matchesQuery = q.isEmpty() ||
                item.title.lowercase().contains(q) ||
                item.author.lowercase().contains(q)
            matchesCat && matchesQuery
        }.sortedByDescending { it.updatedAt?.seconds ?: it.createdAt?.seconds ?: 0L }
    }

    var itemToDelete by remember { mutableStateOf<ContentItem?>(null) }
    var isDeleting by remember { mutableStateOf(false) }
    var deleteError by remember { mutableStateOf<String?>(null) }

    Scaffold(
        topBar = {
            YouthVerseTopBar(
                title = "Admin Dashboard",
                onBackClick = if (onSwitchToUserMode == null) onBackClick else null,
                actions = {
                    if (onSwitchToUserMode != null) {
                        TextButton(
                            onClick = onSwitchToUserMode,
                            modifier = Modifier.testTag("admin_topbar_user_mode_button")
                        ) {
                            Icon(Icons.Default.Visibility, contentDescription = null, modifier = Modifier.size(18.dp), tint = CyanAccent)
                            Spacer(modifier = Modifier.width(4.dp))
                            Text("User Mode", color = CyanAccent, fontWeight = FontWeight.Bold)
                        }
                    }
                }
            )
        },
        floatingActionButton = {
            ExtendedFloatingActionButton(
                onClick = onNavigateToCreateContent,
                containerColor = VioletPrimary,
                contentColor = Color.White,
                icon = { Icon(Icons.Default.Add, contentDescription = null) },
                text = { Text("Publish Series", fontWeight = FontWeight.Bold) },
                modifier = Modifier.testTag("admin_fab_create")
            )
        }
    ) { padding ->
        LazyColumn(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding),
            contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 12.dp, bottom = 92.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp)
        ) {
            // Primary Metrics Row
            item {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(10.dp)
                ) {
                    MetricCard(
                        title = "Users",
                        count = "${allUsers.size}",
                        color = CyanAccent,
                        modifier = Modifier.weight(1f)
                    )
                    MetricCard(
                        title = "Series",
                        count = "${allContent.size}",
                        color = VioletPrimary,
                        modifier = Modifier.weight(1f)
                    )
                    MetricCard(
                        title = "Pending Orders",
                        count = "$pendingOrdersCount",
                        color = if (pendingOrdersCount > 0) ErrorRed else SuccessGreen,
                        modifier = Modifier.weight(1f),
                        onClick = onNavigateToPayments
                    )
                }
            }

            // Secondary Breakdown Card (Catalog & Chapters)
            item {
                Card(
                    modifier = Modifier.fillMaxWidth(),
                    colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant),
                    shape = RoundedCornerShape(12.dp)
                ) {
                    Column(
                        modifier = Modifier.padding(14.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        Text(
                            text = "Catalog & Chapters Breakdown",
                            style = MaterialTheme.typography.titleSmall,
                            fontWeight = FontWeight.Bold
                        )
                        Text(
                            text = "Novels: $novelsCount  •  Manga: $mangaCount  •  Manhwa: $manhwaCount  •  Manhua: $manhuaCount  •  Light Novels: $lightNovelsCount",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                        Text(
                            text = "Total Chapters: $totalChaptersCount  •  Premium: $premiumChaptersCount  •  Free: $freeChaptersCount",
                            style = MaterialTheme.typography.bodySmall,
                            color = AmberGold,
                            fontWeight = FontWeight.SemiBold
                        )
                    }
                }
            }

            // Search + Category Filter
            item {
                OutlinedTextField(
                    value = searchQuery,
                    onValueChange = { searchQuery = it },
                    label = { Text("Search series or author") },
                    leadingIcon = { Icon(Icons.Default.Search, contentDescription = null) },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth()
                )
                Spacer(modifier = Modifier.height(8.dp))
                LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    items(listOf("ALL", "NOVEL", "MANGA", "MANHWA", "MANHUA", "LIGHT_NOVEL")) { cat ->
                        CategoryChip(
                            label = cat,
                            isSelected = selectedCategory == cat,
                            onClick = { selectedCategory = cat }
                        )
                    }
                }
            }

            item {
                Text(
                    text = "Content Library (${filteredContent.size})",
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.Bold,
                    color = MaterialTheme.colorScheme.onBackground
                )
            }

            if (filteredContent.isEmpty()) {
                item {
                    EmptyStateView(
                        icon = Icons.Default.EditNote,
                        title = if (allContent.isEmpty()) "No Content Yet" else "No Matching Series",
                        subtitle = if (allContent.isEmpty()) {
                            "Tap Publish Series below to create your first novel or comic."
                        } else {
                            "Try clearing filters or search keywords."
                        }
                    )
                }
            } else {
                items(filteredContent, key = { it.id }) { item ->
                    Card(
                        modifier = Modifier.fillMaxWidth(),
                        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant),
                        shape = RoundedCornerShape(12.dp)
                    ) {
                        Column(modifier = Modifier.padding(14.dp)) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Column(modifier = Modifier.weight(1f)) {
                                    Text(
                                        text = item.title,
                                        style = MaterialTheme.typography.titleMedium,
                                        fontWeight = FontWeight.Bold,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis
                                    )
                                    Text(
                                        text = "${item.contentType} • ${item.author} • ${item.publishedChapterCount} ch",
                                        style = MaterialTheme.typography.bodySmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant
                                    )
                                }
                                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                    if (item.isPremium) {
                                        Surface(
                                            shape = RoundedCornerShape(4.dp),
                                            color = AmberGold.copy(alpha = 0.2f)
                                        ) {
                                            Text(
                                                text = "VIP",
                                                color = AmberGold,
                                                style = MaterialTheme.typography.labelSmall,
                                                fontWeight = FontWeight.Bold,
                                                modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp),
                                                fontSize = 10.sp
                                            )
                                        }
                                    }
                                    Surface(
                                        shape = RoundedCornerShape(4.dp),
                                        color = if (item.published) SuccessGreen.copy(alpha = 0.2f) else AmberGold.copy(alpha = 0.2f)
                                    ) {
                                        Text(
                                            text = if (item.published) "PUBLISHED" else "DRAFT",
                                            color = if (item.published) SuccessGreen else AmberGold,
                                            style = MaterialTheme.typography.labelSmall,
                                            fontWeight = FontWeight.Bold,
                                            modifier = Modifier.padding(horizontal = 8.dp, vertical = 2.dp),
                                            fontSize = 10.sp
                                        )
                                    }
                                }
                            }

                            Spacer(modifier = Modifier.height(10.dp))

                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.End,
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                TextButton(
                                    onClick = { onNavigateToManageChapters(item.id) },
                                    modifier = Modifier.testTag("admin_chapters_btn_${item.id}")
                                ) {
                                    Icon(Icons.Default.MenuBook, contentDescription = null, modifier = Modifier.size(16.dp), tint = CyanAccent)
                                    Spacer(modifier = Modifier.width(4.dp))
                                    Text("Chapters", color = CyanAccent)
                                }
                                TextButton(
                                    onClick = { onNavigateToAddChapter(item.id) },
                                    modifier = Modifier.testTag("admin_add_ch_${item.id}")
                                ) {
                                    Icon(Icons.Default.AddCircleOutline, contentDescription = null, modifier = Modifier.size(16.dp), tint = CyanAccent)
                                    Spacer(modifier = Modifier.width(4.dp))
                                    Text("Add", color = CyanAccent)
                                }
                                TextButton(
                                    onClick = { onNavigateToEditContent(item.id) },
                                    modifier = Modifier.testTag("admin_edit_btn_${item.id}")
                                ) {
                                    Icon(Icons.Default.Edit, contentDescription = null, modifier = Modifier.size(16.dp), tint = VioletPrimary)
                                    Spacer(modifier = Modifier.width(4.dp))
                                    Text("Edit", color = VioletPrimary)
                                }
                                IconButton(
                                    onClick = {
                                        deleteError = null
                                        contentRepository.clearDeletionProgress()
                                        itemToDelete = item
                                    },
                                    modifier = Modifier.testTag("admin_del_btn_${item.id}")
                                ) {
                                    Icon(Icons.Default.Delete, contentDescription = "Delete", tint = MaterialTheme.colorScheme.error)
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    if (itemToDelete != null) {
        val target = itemToDelete!!
        val activeProgress = deletionProgress?.takeIf { it.contentId == target.id }
        AlertDialog(
            onDismissRequest = {
                if (!isDeleting) {
                    itemToDelete = null
                    deleteError = null
                    contentRepository.clearDeletionProgress()
                }
            },
            title = { Text("Delete Series?") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text("Are you sure you want to permanently delete '${target.title}' and all its chapters, comments, and reviews? This cannot be undone.")
                    if (isDeleting && activeProgress != null) {
                        LinearProgressIndicator(modifier = Modifier.fillMaxWidth())
                        val stageLabel = when (activeProgress.phase) {
                            CascadeDeletionPhase.RETRYING -> "Retrying stage '${activeProgress.stage}'…"
                            CascadeDeletionPhase.IN_PROGRESS -> "Cleaning '${activeProgress.stage}' (${activeProgress.totalDeletedCount} docs removed)…"
                            CascadeDeletionPhase.COMPLETED -> "Cleanup complete (${activeProgress.totalDeletedCount} docs removed)."
                            else -> "Starting cleanup…"
                        }
                        Text(
                            text = stageLabel,
                            style = MaterialTheme.typography.bodySmall,
                            color = CyanAccent
                        )
                    }
                    deleteError?.let { Text(it, color = MaterialTheme.colorScheme.error) }
                }
            },
            confirmButton = {
                Button(
                    enabled = !isDeleting,
                    onClick = {
                        if (!isDeleting) coroutineScope.launch {
                            isDeleting = true
                            deleteError = null
                            val result = if (CloudflareBackendProvider.isCloudflareEnabled()) {
                                contentRepository.deleteContent(target.id)
                            } else {
                                adminRepository?.deleteSeries(target.id)
                                    ?: contentRepository.deleteContent(target.id)
                            }
                            isDeleting = false
                            result.onSuccess {
                                itemToDelete = null
                                contentRepository.clearDeletionProgress()
                            }.onFailure {
                                deleteError = it.message ?: "Unable to delete this title. Please try again."
                            }
                        }
                    },
                    colors = ButtonDefaults.buttonColors(containerColor = MaterialTheme.colorScheme.error)
                ) {
                    Text(if (isDeleting) "Deleting…" else "Delete")
                }
            },
            dismissButton = {
                TextButton(
                    enabled = !isDeleting,
                    onClick = {
                        itemToDelete = null
                        deleteError = null
                        contentRepository.clearDeletionProgress()
                    }
                ) {
                    Text("Cancel")
                }
            }
        )
    }
}

@Composable
private fun MetricCard(
    title: String,
    count: String,
    color: Color,
    modifier: Modifier = Modifier,
    onClick: (() -> Unit)? = null
) {
    Card(
        modifier = modifier,
        onClick = onClick ?: {},
        enabled = onClick != null,
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant),
        shape = RoundedCornerShape(12.dp)
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(12.dp),
            horizontalAlignment = Alignment.CenterHorizontally
        ) {
            Text(
                text = count,
                style = MaterialTheme.typography.titleLarge,
                fontWeight = FontWeight.ExtraBold,
                color = color
            )
            Spacer(modifier = Modifier.height(2.dp))
            Text(
                text = title,
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
        }
    }
}
