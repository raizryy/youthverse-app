package com.aistudio.youthverse.rvzkmq.role

import android.content.Context
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.ViewModelStore
import androidx.test.core.app.ApplicationProvider
import com.aistudio.youthverse.rvzkmq.data.role.AdminAuthorizationService
import com.aistudio.youthverse.rvzkmq.data.role.AdminConstants
import com.aistudio.youthverse.rvzkmq.data.role.AdminGateway
import com.aistudio.youthverse.rvzkmq.data.role.AdminModeController
import com.aistudio.youthverse.rvzkmq.data.role.AppMode
import com.aistudio.youthverse.rvzkmq.data.role.RoleRepository
import com.aistudio.youthverse.rvzkmq.data.role.RoleState
import com.aistudio.youthverse.rvzkmq.data.role.RoleUser
import com.aistudio.youthverse.rvzkmq.data.role.SharedPrefsModeStore
import com.aistudio.youthverse.rvzkmq.data.role.TokenClaimsProvider
import com.aistudio.youthverse.rvzkmq.ui.role.RoleViewModel
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.IOException

@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
@Config(manifest = Config.NONE, sdk = [36])
class RoleAndAdminSecurityTest {

    private val testDispatcher = StandardTestDispatcher()

    private class FakeClaimsProvider(
        initialUser: RoleUser? = null,
        initialClaims: Map<String, Any> = emptyMap()
    ) : TokenClaimsProvider {
        private val userFlow = MutableStateFlow(initialUser)
        var claims: Map<String, Any> = initialClaims

        override val currentUser: RoleUser?
            get() = userFlow.value

        override fun observeTokenChanges(): Flow<RoleUser?> = userFlow

        override suspend fun getClaims(user: RoleUser, forceRefresh: Boolean): Result<Map<String, Any>> {
            return Result.success(claims)
        }

        fun setSession(user: RoleUser?, claims: Map<String, Any>) {
            this.claims = claims
            userFlow.value = user
        }
    }

    private class FakeAdminGateway(
        private val claimsProvider: FakeClaimsProvider
    ) : AdminGateway {
        var verifyResult: Result<Boolean> = Result.success(true)
        var bootstrapShouldGrantAdmin: Boolean = true

        override suspend fun verifyServerAdminAccess(): Result<Boolean> = verifyResult

        override suspend fun bootstrapInitialAdmin(): Result<Unit> {
            val user = claimsProvider.currentUser
                ?: return Result.failure(IllegalStateException("Unauthenticated"))
            if (user.uid != AdminConstants.AUTHORIZED_ADMIN_UID ||
                user.email.trim().lowercase() != AdminConstants.AUTHORIZED_ADMIN_EMAIL
            ) {
                return Result.failure(SecurityException("Forbidden UID or email"))
            }
            if (bootstrapShouldGrantAdmin) {
                claimsProvider.claims = mapOf("admin" to true, "role" to "admin")
            }
            return Result.success(Unit)
        }
    }

    @Before
    fun setUp() {
        Dispatchers.setMain(testDispatcher)
    }

    @After
    fun tearDown() {
        Dispatchers.resetMain()
    }

    private fun newPrefsStore(): SharedPrefsModeStore {
        val ctx = ApplicationProvider.getApplicationContext<Context>()
        val prefs = ctx.getSharedPreferences("role_test_${System.nanoTime()}", Context.MODE_PRIVATE)
        return SharedPrefsModeStore(prefs)
    }

    @Test
    fun `tampered shared preferences cannot grant admin mode to regular user`() = runTest(testDispatcher) {
        val store = newPrefsStore()
        val normalUid = "normal_reader_1"
        store.savePreferredMode(normalUid, AppMode.ADMIN_MODE)

        val claimsProvider = FakeClaimsProvider(
            initialUser = RoleUser(normalUid, "reader@youthverse.app", "reader_one"),
            initialClaims = mapOf("role" to "user")
        )
        val gateway = FakeAdminGateway(claimsProvider)
        val repo = RoleRepository(claimsProvider, gateway)
        val controller = AdminModeController(store)

        val viewModelStore = ViewModelStore()
        try {
            val vm = ViewModelProvider(viewModelStore, RoleViewModel.factory(repo, controller))[RoleViewModel::class.java]
            advanceUntilIdle()

            assertTrue(vm.roleState.value is RoleState.User)
            assertFalse((vm.roleState.value as RoleState.User).canBootstrapInitialAdmin)
            assertEquals(AppMode.USER_MODE, vm.appMode.value)

            vm.switchToAdminMode()
            advanceUntilIdle()
            assertEquals(AppMode.USER_MODE, vm.appMode.value)
            assertNotNull(vm.feedbackMessage.value)
        } finally {
            viewModelStore.clear()
        }
    }

    @Test
    fun `non-authorized uid or mismatched email cannot execute bootstrapInitialAdmin`() = runTest(testDispatcher) {
        val wrongUidClaims = FakeClaimsProvider(
            initialUser = RoleUser("other_user_uid", AdminConstants.AUTHORIZED_ADMIN_EMAIL, "aizel"),
            initialClaims = emptyMap()
        )
        val repoWrongUid = RoleRepository(wrongUidClaims, FakeAdminGateway(wrongUidClaims))
        val wrongUidRes = repoWrongUid.bootstrapInitialAdmin()
        assertTrue(wrongUidRes.isFailure)
        assertTrue(wrongUidRes.exceptionOrNull() is SecurityException)

        val wrongEmailClaims = FakeClaimsProvider(
            initialUser = RoleUser(AdminConstants.AUTHORIZED_ADMIN_UID, "wrong@youthverse.app", "aizel"),
            initialClaims = emptyMap()
        )
        val repoWrongEmail = RoleRepository(wrongEmailClaims, FakeAdminGateway(wrongEmailClaims))
        val wrongEmailRes = repoWrongEmail.bootstrapInitialAdmin()
        assertTrue(wrongEmailRes.isFailure)
        assertTrue(wrongEmailRes.exceptionOrNull() is SecurityException)
    }

    @Test
    fun `matching username alone or email alone never grants admin role`() = runTest(testDispatcher) {
        val store = newPrefsStore()

        // Same username + email, wrong UID, even WITH admin=true claims -> stays RoleState.User
        val wrongUidProvider = FakeClaimsProvider(
            initialUser = RoleUser(
                uid = "spoofed_uid",
                email = AdminConstants.AUTHORIZED_ADMIN_EMAIL,
                usernameLower = AdminConstants.AUTHORIZED_ADMIN_USERNAME_LOWER
            ),
            initialClaims = mapOf("admin" to true, "role" to "admin")
        )
        val repo = RoleRepository(wrongUidProvider, FakeAdminGateway(wrongUidProvider))
        val evaluated = repo.evaluateCurrentRole()
        assertTrue("Wrong UID must evaluate as RoleState.User", evaluated is RoleState.User)
        assertFalse((evaluated as RoleState.User).canBootstrapInitialAdmin)

        // Same UID + admin claims, wrong username -> stays RoleState.User
        val wrongUsernameProvider = FakeClaimsProvider(
            initialUser = RoleUser(
                uid = AdminConstants.AUTHORIZED_ADMIN_UID,
                email = AdminConstants.AUTHORIZED_ADMIN_EMAIL,
                usernameLower = "impostor"
            ),
            initialClaims = mapOf("admin" to true, "role" to "admin")
        )
        val wrongUsernameRepo = RoleRepository(wrongUsernameProvider, FakeAdminGateway(wrongUsernameProvider))
        val wrongUsernameEval = wrongUsernameRepo.evaluateCurrentRole()
        assertTrue("Wrong username must evaluate as RoleState.User", wrongUsernameEval is RoleState.User)
        val modeController = AdminModeController(store)
        modeController.syncWithRoleState(wrongUsernameEval)
        assertEquals(AppMode.USER_MODE, modeController.currentMode.value)
        assertFalse(modeController.switchMode(AppMode.ADMIN_MODE, wrongUsernameEval))
    }

    @Test
    fun `authorized admin identity bootstraps and switches seamlessly between admin and user mode`() = runTest(testDispatcher) {
        val store = newPrefsStore()
        val initialUid = AdminConstants.AUTHORIZED_ADMIN_UID
        val claimsProvider = FakeClaimsProvider(
            initialUser = RoleUser(
                uid = initialUid,
                email = AdminConstants.AUTHORIZED_ADMIN_EMAIL,
                usernameLower = AdminConstants.AUTHORIZED_ADMIN_USERNAME_LOWER
            ),
            initialClaims = emptyMap()
        )
        val gateway = FakeAdminGateway(claimsProvider)
        val repo = RoleRepository(claimsProvider, gateway)
        val controller = AdminModeController(store)

        val viewModelStore = ViewModelStore()
        try {
            val vm = ViewModelProvider(viewModelStore, RoleViewModel.factory(repo, controller))[RoleViewModel::class.java]
            advanceUntilIdle()

            val preState = vm.roleState.value
            assertTrue("Expected RoleState.User pre-bootstrap, got $preState", preState is RoleState.User)
            assertTrue((preState as RoleState.User).canBootstrapInitialAdmin)
            assertEquals(AppMode.USER_MODE, vm.appMode.value)

            vm.bootstrapInitialAdmin()
            advanceUntilIdle()

            val adminState = vm.roleState.value
            assertTrue("Expected RoleState.Admin post-bootstrap, got $adminState", adminState is RoleState.Admin)
            assertTrue((adminState as RoleState.Admin).isInitialAdmin)
            assertTrue(adminState.serverVerified)
            assertEquals(AppMode.ADMIN_MODE, vm.appMode.value)

            // Switch to User Mode & back to Admin Mode without signing out
            vm.switchToUserMode()
            assertEquals(AppMode.USER_MODE, vm.appMode.value)
            assertNotNull(claimsProvider.currentUser)

            vm.switchToAdminMode()
            advanceUntilIdle()
            assertEquals(AppMode.ADMIN_MODE, vm.appMode.value)
        } finally {
            viewModelStore.clear()
        }
    }

    @Test
    fun `revoked or expired admin access forces Unauthorized and resets to User Mode`() = runTest(testDispatcher) {
        val store = newPrefsStore()
        val claimsProvider = FakeClaimsProvider(
            initialUser = RoleUser(
                uid = AdminConstants.AUTHORIZED_ADMIN_UID,
                email = AdminConstants.AUTHORIZED_ADMIN_EMAIL,
                usernameLower = AdminConstants.AUTHORIZED_ADMIN_USERNAME_LOWER
            ),
            initialClaims = mapOf("admin" to true, "role" to "admin")
        )
        val gateway = FakeAdminGateway(claimsProvider)
        val repo = RoleRepository(claimsProvider, gateway)
        val controller = AdminModeController(store)

        val viewModelStore = ViewModelStore()
        try {
            val vm = ViewModelProvider(viewModelStore, RoleViewModel.factory(repo, controller))[RoleViewModel::class.java]
            advanceUntilIdle()

            vm.switchToAdminMode()
            advanceUntilIdle()
            assertEquals(AppMode.ADMIN_MODE, vm.appMode.value)

            gateway.verifyResult = Result.failure(SecurityException("Token has been revoked"))
            vm.refreshRole(forceRefresh = true, verifyWithServer = true)
            advanceUntilIdle()

            assertTrue(vm.roleState.value is RoleState.Unauthorized)
            assertEquals(AppMode.USER_MODE, vm.appMode.value)
        } finally {
            viewModelStore.clear()
        }
    }

    @Test
    fun `network failure on server admin check denies Admin Mode switch securely`() = runTest(testDispatcher) {
        val store = newPrefsStore()
        val claimsProvider = FakeClaimsProvider(
            initialUser = RoleUser(
                uid = AdminConstants.AUTHORIZED_ADMIN_UID,
                email = AdminConstants.AUTHORIZED_ADMIN_EMAIL,
                usernameLower = AdminConstants.AUTHORIZED_ADMIN_USERNAME_LOWER
            ),
            initialClaims = mapOf("admin" to true, "role" to "admin")
        )
        val gateway = FakeAdminGateway(claimsProvider).apply {
            verifyResult = Result.failure(IOException("Network unavailable"))
        }
        val repo = RoleRepository(claimsProvider, gateway)
        val controller = AdminModeController(store)

        val viewModelStore = ViewModelStore()
        try {
            val vm = ViewModelProvider(viewModelStore, RoleViewModel.factory(repo, controller))[RoleViewModel::class.java]
            advanceUntilIdle()

            vm.switchToAdminMode()
            advanceUntilIdle()
            assertEquals(AppMode.USER_MODE, vm.appMode.value)
            assertNotNull(vm.feedbackMessage.value)
        } finally {
            viewModelStore.clear()
        }
    }

    @Test
    fun `authorization service rejects mismatched admin claim and non-authorized identities`() {
        val service = AdminAuthorizationService()
        assertFalse(service.hasAdminClaim(mapOf("admin" to true, "role" to "user")))
        assertFalse(service.hasAdminClaim(mapOf("admin" to false, "role" to "admin")))
        assertTrue(service.hasAdminClaim(mapOf("admin" to true, "role" to "admin")))

        assertTrue(
            service.matchesAuthorizedAdminIdentity(
                uid = AdminConstants.AUTHORIZED_ADMIN_UID,
                email = "  LWIN09528@GMAIL.COM ",
                usernameLower = "Aizel"
            )
        )
        assertFalse(
            service.matchesAuthorizedAdminIdentity(
                uid = "wrong_uid",
                email = AdminConstants.AUTHORIZED_ADMIN_EMAIL,
                usernameLower = AdminConstants.AUTHORIZED_ADMIN_USERNAME_LOWER
            )
        )
        assertFalse(
            service.matchesAuthorizedAdminIdentity(
                uid = AdminConstants.AUTHORIZED_ADMIN_UID,
                email = "wrong@gmail.com",
                usernameLower = AdminConstants.AUTHORIZED_ADMIN_USERNAME_LOWER
            )
        )
        assertFalse(
            service.matchesAuthorizedAdminIdentity(
                uid = AdminConstants.AUTHORIZED_ADMIN_UID,
                email = AdminConstants.AUTHORIZED_ADMIN_EMAIL,
                usernameLower = "not_aizel"
            )
        )
    }
}
