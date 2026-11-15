package com.aistudio.youthverse.rvzkmq.ui.admin

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.Edit
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.LockOpen
import androidx.compose.material.icons.filled.MenuBook
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.aistudio.youthverse.rvzkmq.data.model.ChapterItem
import com.aistudio.youthverse.rvzkmq.data.repository.AdminRepository
import com.aistudio.youthverse.rvzkmq.data.repository.ContentRepository
import com.aistudio.youthverse.rvzkmq.ui.components.EmptyStateView
import com.aistudio.youthverse.rvzkmq.ui.components.YouthVerseTopBar
import com.aistudio.youthverse.rvzkmq.ui.components.formatChapterNumber
import com.aistudio.youthverse.rvzkmq.ui.theme.AmberGold
import com.aistudio.youthverse.rvzkmq.ui.theme.CyanAccent
import com.aistudio.youthverse.rvzkmq.ui.theme.SuccessGreen
import com.aistudio.youthverse.rvzkmq.ui.theme.VioletPrimary
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.launch

@Composable
fun AdminChapterListScreen(
    contentId: String,
    contentRepository: ContentRepository,
    adminRepository: AdminRepository,
    onAddChapter: () -> Unit,
    onEditChapter: (String) -> Unit,
    onBackClick: () -> Unit
) {
    val scope = rememberCoroutineScope()
    val snackbarHostState = remember { SnackbarHostState() }
    var seriesTitle by remember { mutableStateOf("Chapters") }
    var chapterToDelete by remember { mutableStateOf<ChapterItem?>(null) }
    var isDeleting by remember { mutableStateOf(false) }

    LaunchedEffect(contentId) {
        contentRepository.getContent(contentId).getOrNull()?.let { item ->
            seriesTitle = item.title
        }
    }

    val chapters by remember(contentId) {
        contentRepository.observeChapters(contentId, adminMode = true).catch { emit(emptyList()) }
    }.collectAsStateWithLifecycle(initialValue = emptyList())

    Scaffold(
        snackbarHost = { SnackbarHost(snackbarHostState) },
        topBar = {
            YouthVerseTopBar(
                title = seriesTitle,
                onBackClick = onBackClick
            )
        },
        floatingActionButton = {
            ExtendedFloatingActionButton(
                onClick = onAddChapter,
                containerColor = VioletPrimary,
                contentColor = Color.White,
                icon = { Icon(Icons.Default.Add, contentDescription = null) },
                text = { Text("Add Chapter", fontWeight = FontWeight.Bold) },
                modifier = Modifier.testTag("admin_add_chapter_fab")
            )
        }
    ) { padding ->
        if (chapters.isEmpty()) {
            EmptyStateView(
                icon = Icons.Default.MenuBook,
                title = "No Chapters Yet",
                subtitle = "Create a free or coin-locked premium chapter for this series.",
                actionButtonText = "Add Chapter",
                onActionClick = onAddChapter,
                modifier = Modifier
                    .fillMaxSize()
                    .padding(padding)
            )
        } else {
            LazyColumn(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(padding),
                contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 12.dp, bottom = 88.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                item {
                    val freeCount = chapters.count { !it.isPremium }
                    val premiumCount = chapters.count { it.isPremium }
                    Text(
                        text = "${chapters.size} chapters • $freeCount free • $premiumCount premium",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                }

                items(chapters, key = { it.id }) { chapter ->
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
                                        text = "Ch. ${chapter.chapterNumber.formatChapterNumber()}: ${chapter.title}",
                                        style = MaterialTheme.typography.titleMedium,
                                        fontWeight = FontWeight.Bold
                                    )
                                    Text(
                                        text = "${chapter.contentType} • ${if (chapter.published) "Published" else "Draft"}",
                                        style = MaterialTheme.typography.bodySmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant
                                    )
                                }
                                Surface(
                                    shape = RoundedCornerShape(6.dp),
                                    color = if (chapter.isPremium) AmberGold.copy(alpha = 0.2f) else SuccessGreen.copy(alpha = 0.2f)
                                ) {
                                    Row(
                                        modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(4.dp)
                                    ) {
                                        Icon(
                                            imageVector = if (chapter.isPremium) Icons.Default.Lock else Icons.Default.LockOpen,
                                            contentDescription = null,
                                            tint = if (chapter.isPremium) AmberGold else SuccessGreen,
                                            modifier = Modifier.size(14.dp)
                                        )
                                        Text(
                                            text = if (chapter.isPremium) "${chapter.coinCost} Coins" else "FREE",
                                            color = if (chapter.isPremium) AmberGold else SuccessGreen,
                                            style = MaterialTheme.typography.labelSmall,
                                            fontWeight = FontWeight.Bold
                                        )
                                    }
                                }
                            }

                            Spacer(modifier = Modifier.height(8.dp))
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.End
                            ) {
                                TextButton(onClick = { onEditChapter(chapter.id) }) {
                                    Icon(Icons.Default.Edit, contentDescription = null, modifier = Modifier.size(16.dp), tint = CyanAccent)
                                    Spacer(modifier = Modifier.width(4.dp))
                                    Text("Edit", color = CyanAccent)
                                }
                                IconButton(onClick = { chapterToDelete = chapter }) {
                                    Icon(Icons.Default.Delete, contentDescription = "Delete Chapter", tint = MaterialTheme.colorScheme.error)
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    if (chapterToDelete != null) {
        val target = chapterToDelete!!
        AlertDialog(
            onDismissRequest = { if (!isDeleting) chapterToDelete = null },
            title = { Text("Delete Chapter?") },
            text = { Text("Permanently remove Ch. ${target.chapterNumber.formatChapterNumber()}: '${target.title}'?") },
            confirmButton = {
                Button(
                    enabled = !isDeleting,
                    colors = ButtonDefaults.buttonColors(containerColor = MaterialTheme.colorScheme.error),
                    onClick = {
                        isDeleting = true
                        scope.launch {
                            val res = adminRepository.deleteChapter(contentId, target.id)
                            isDeleting = false
                            chapterToDelete = null
                            if (res.isFailure) {
                                snackbarHostState.showSnackbar(res.exceptionOrNull()?.message ?: "Failed to delete chapter")
                            } else {
                                snackbarHostState.showSnackbar("Chapter deleted")
                            }
                        }
                    }
                ) {
                    Text(if (isDeleting) "Deleting…" else "Delete")
                }
            },
            dismissButton = {
                TextButton(enabled = !isDeleting, onClick = { chapterToDelete = null }) {
                    Text("Cancel")
                }
            }
        )
    }
}
