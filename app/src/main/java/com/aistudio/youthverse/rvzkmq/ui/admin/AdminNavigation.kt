package com.aistudio.youthverse.rvzkmq.ui.admin

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.aistudio.youthverse.rvzkmq.data.repository.AdminRepository
import com.aistudio.youthverse.rvzkmq.data.repository.ContentRepository
import com.aistudio.youthverse.rvzkmq.data.role.RoleState
import com.aistudio.youthverse.rvzkmq.ui.theme.CyanAccent
import com.aistudio.youthverse.rvzkmq.ui.theme.ErrorRed
import com.aistudio.youthverse.rvzkmq.ui.theme.VioletPrimary

sealed class AdminRoute(val key: String) {
    data object Overview : AdminRoute("admin_overview")
    data object Users : AdminRoute("admin_users")
    data object Payments : AdminRoute("admin_payments")
    data object Settings : AdminRoute("admin_settings")
    data class ContentEdit(val contentId: String?) : AdminRoute("admin_content_edit")
    data class ChapterList(val contentId: String) : AdminRoute("admin_chapter_list")
    data class ChapterEdit(val contentId: String, val chapterId: String?) : AdminRoute("admin_chapter_edit")
}

@Composable
fun AdminNavigation(
    roleState: RoleState,
    contentRepository: ContentRepository,
    adminRepository: AdminRepository,
    onSwitchToUserMode: () -> Unit,
    onRefreshVerification: () -> Unit
) {
    // Hard RBAC guard: never render any Admin UI unless verified RoleState.Admin is present.
    if (roleState !is RoleState.Admin) {
        Scaffold { padding ->
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(padding)
                    .padding(24.dp),
                contentAlignment = Alignment.Center
            ) {
                Column(
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(12.dp)
                ) {
                    Icon(
                        imageVector = Icons.Default.GppBad,
                        contentDescription = "Access Denied",
                        tint = ErrorRed,
                        modifier = Modifier.size(56.dp)
                    )
                    Text(
                        text = "Administrator Access Required",
                        style = MaterialTheme.typography.titleLarge,
                        fontWeight = FontWeight.Bold
                    )
                    Text(
                        text = when (roleState) {
                            is RoleState.Unauthorized -> roleState.reason
                            is RoleState.Error -> roleState.message
                            else -> "Your account does not hold active administrator claims."
                        },
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        textAlign = TextAlign.Center
                    )
                    Button(onClick = onSwitchToUserMode) {
                        Text("Return to User Mode")
                    }
                }
            }
        }
        return
    }

    var backStack by remember { mutableStateOf(listOf<AdminRoute>(AdminRoute.Overview)) }
    val currentRoute = backStack.lastOrNull() ?: AdminRoute.Overview

    fun navigateTo(route: AdminRoute) {
        backStack = backStack + route
    }

    fun navigateBack() {
        if (backStack.size > 1) {
            backStack = backStack.dropLast(1)
        }
    }

    fun switchTab(route: AdminRoute) {
        backStack = listOf(route)
    }

    BackHandler(enabled = backStack.size > 1) {
        navigateBack()
    }

    val isTopLevel = currentRoute in listOf(
        AdminRoute.Overview,
        AdminRoute.Users,
        AdminRoute.Payments,
        AdminRoute.Settings
    )

    Scaffold(
        bottomBar = {
            if (isTopLevel) {
                NavigationBar(containerColor = MaterialTheme.colorScheme.surfaceVariant) {
                    val itemColors = NavigationBarItemDefaults.colors(
                        selectedIconColor = CyanAccent,
                        selectedTextColor = CyanAccent,
                        indicatorColor = VioletPrimary.copy(alpha = 0.25f)
                    )
                    NavigationBarItem(
                        selected = currentRoute == AdminRoute.Overview,
                        onClick = { switchTab(AdminRoute.Overview) },
                        icon = { Icon(Icons.Default.Dashboard, contentDescription = "Overview") },
                        label = { Text("Dashboard") },
                        colors = itemColors,
                        modifier = Modifier.testTag("admin_nav_overview")
                    )
                    NavigationBarItem(
                        selected = currentRoute == AdminRoute.Users,
                        onClick = { switchTab(AdminRoute.Users) },
                        icon = { Icon(Icons.Default.People, contentDescription = "Users") },
                        label = { Text("Users") },
                        colors = itemColors,
                        modifier = Modifier.testTag("admin_nav_users")
                    )
                    NavigationBarItem(
                        selected = currentRoute == AdminRoute.Payments,
                        onClick = { switchTab(AdminRoute.Payments) },
                        icon = { Icon(Icons.Default.Payments, contentDescription = "Payments") },
                        label = { Text("Payments") },
                        colors = itemColors,
                        modifier = Modifier.testTag("admin_nav_payments")
                    )
                    NavigationBarItem(
                        selected = currentRoute == AdminRoute.Settings,
                        onClick = { switchTab(AdminRoute.Settings) },
                        icon = { Icon(Icons.Default.Settings, contentDescription = "Settings") },
                        label = { Text("Settings") },
                        colors = itemColors,
                        modifier = Modifier.testTag("admin_nav_settings")
                    )
                }
            }
        }
    ) { innerPadding ->
        Surface(
            modifier = Modifier
                .fillMaxSize()
                .padding(innerPadding)
        ) {
            when (currentRoute) {
                is AdminRoute.Overview -> {
                    AdminDashboardScreen(
                        contentRepository = contentRepository,
                        adminRepository = adminRepository,
                        onNavigateToCreateContent = { navigateTo(AdminRoute.ContentEdit(null)) },
                        onNavigateToEditContent = { id -> navigateTo(AdminRoute.ContentEdit(id)) },
                        onNavigateToAddChapter = { id -> navigateTo(AdminRoute.ChapterEdit(id, null)) },
                        onNavigateToManageChapters = { id -> navigateTo(AdminRoute.ChapterList(id)) },
                        onNavigateToPayments = { switchTab(AdminRoute.Payments) },
                        onSwitchToUserMode = onSwitchToUserMode,
                        onBackClick = onSwitchToUserMode
                    )
                }
                is AdminRoute.Users -> {
                    AdminUsersScreen(
                        currentAdminUid = roleState.uid,
                        adminRepository = adminRepository
                    )
                }
                is AdminRoute.Payments -> {
                    AdminPaymentsScreen(adminRepository = adminRepository)
                }
                is AdminRoute.Settings -> {
                    AdminSettingsScreen(
                        roleState = roleState,
                        adminRepository = adminRepository,
                        onSwitchToUserMode = onSwitchToUserMode,
                        onRefreshVerification = onRefreshVerification
                    )
                }
                is AdminRoute.ContentEdit -> {
                    AdminContentEditScreen(
                        contentId = currentRoute.contentId,
                        contentRepository = contentRepository,
                        adminRepository = adminRepository,
                        onSuccess = { navigateBack() },
                        onBackClick = { navigateBack() }
                    )
                }
                is AdminRoute.ChapterList -> {
                    AdminChapterListScreen(
                        contentId = currentRoute.contentId,
                        contentRepository = contentRepository,
                        adminRepository = adminRepository,
                        onAddChapter = { navigateTo(AdminRoute.ChapterEdit(currentRoute.contentId, null)) },
                        onEditChapter = { chId -> navigateTo(AdminRoute.ChapterEdit(currentRoute.contentId, chId)) },
                        onBackClick = { navigateBack() }
                    )
                }
                is AdminRoute.ChapterEdit -> {
                    AdminChapterEditScreen(
                        contentId = currentRoute.contentId,
                        chapterId = currentRoute.chapterId,
                        contentRepository = contentRepository,
                        adminRepository = adminRepository,
                        onSuccess = { navigateBack() },
                        onBackClick = { navigateBack() }
                    )
                }
            }
        }
    }
}
