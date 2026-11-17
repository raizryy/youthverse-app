package com.aistudio.youthverse.rvzkmq.repository

import com.aistudio.youthverse.rvzkmq.base.FirestoreEmulatorTestBase
import com.aistudio.youthverse.rvzkmq.data.repository.AuthRepository
import com.aistudio.youthverse.rvzkmq.data.repository.UserRepository
import com.aistudio.youthverse.rvzkmq.data.repository.UsernameAuthGateway
import com.aistudio.youthverse.rvzkmq.data.repository.UsernameLoginToken
import com.aistudio.youthverse.rvzkmq.data.repository.UsernameRegistrationToken
import com.aistudio.youthverse.rvzkmq.ui.auth.AuthState
import com.aistudio.youthverse.rvzkmq.ui.auth.AuthViewModel
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.tasks.await
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.UUID

class AuthRepositoryRuleTest : FirestoreEmulatorTestBase() {

    private class FakeUsernameAuthGateway : UsernameAuthGateway {
        var resetCalledWithUsername: String? = null
        var claimResult: Result<String> = Result.success("claimed_user")

        override suspend fun registerWithUsername(
            username: String,
            email: String,
            password: String,
            preferredLanguage: String
        ): Result<UsernameRegistrationToken> {
            return Result.failure(IllegalArgumentException("Use AuthEmulator directly when testing without Cloud Functions"))
        }

        override suspend fun signInWithUsername(
            username: String,
            password: String
        ): Result<UsernameLoginToken> {
            return Result.failure(IllegalArgumentException("Invalid username or password."))
        }

        override suspend fun claimUsername(username: String): Result<String> = claimResult

        override suspend fun requestPasswordResetByUsername(username: String): Result<Unit> {
            resetCalledWithUsername = username
            return Result.success(Unit)
        }
    }

    private fun newRepositories(
        gateway: UsernameAuthGateway = FakeUsernameAuthGateway()
    ): Pair<UserRepository, AuthRepository> {
        val userRepo = UserRepository(db = firestore, auth = auth)
        val authRepo = AuthRepository(auth = auth, userRepository = userRepo, usernameAuthGateway = gateway)
        return userRepo to authRepo
    }

    @Test
    fun signUpWithEmail_createsAuthUserAndFirestoreProfileWithoutStoringPassword() = runBlocking {
        val (_, authRepo) = newRepositories()
        val email = "signup_${UUID.randomUUID()}@youthverse.test"

        val result = withContext(Dispatchers.IO) {
            withTimeout(TEST_TIMEOUT_MS) {
                authRepo.signUpWithEmail(
                    email = email,
                    password = "StrongPass123!",
                    confirmPassword = "StrongPass123!",
                    preferredLanguage = "en"
                )
            }
        }

        assertTrue("Sign-up should succeed: ${result.exceptionOrNull()?.message}", result.isSuccess)
        val outcome = result.getOrThrow()
        assertEquals(email, outcome.user.email)
        assertEquals(outcome.user.uid, outcome.profile.uid)
        assertEquals("password", outcome.profile.provider)
        assertEquals("USER", outcome.profile.role)
        assertEquals("en", outcome.profile.preferredLanguage)

        val snapshot = withContext(Dispatchers.IO) {
            withTimeout(TEST_TIMEOUT_MS) {
                firestore.collection("users").document(outcome.user.uid).get().await()
            }
        }
        assertTrue(snapshot.exists())
        assertEquals("password", snapshot.getString("provider"))
        assertEquals("USER", snapshot.getString("role"))
        assertNotNull(snapshot.getTimestamp("createdAt"))
        assertNotNull(snapshot.getTimestamp("updatedAt"))
        assertFalse("Plaintext password must never be saved to Firestore", snapshot.contains("password"))
    }

    @Test
    fun signInWithUsernameOrEmail_routesEmailAndRejectsInvalidUsernameCleanly() = runBlocking {
        val (userRepo, authRepo) = newRepositories()
        val email = "login_${UUID.randomUUID()}@youthverse.test"

        withContext(Dispatchers.IO) {
            withTimeout(TEST_TIMEOUT_MS) {
                authRepo.signUpWithEmail(email, "Password123!", "Password123!", preferredLanguage = "my").getOrThrow()
                userRepo.updateLanguage("en").getOrThrow()
                authRepo.signOut()
            }
        }
        assertNull(auth.currentUser)

        val loginResult = withContext(Dispatchers.IO) {
            withTimeout(TEST_TIMEOUT_MS) {
                authRepo.signInWithUsernameOrEmail(email, "Password123!", preferredLanguage = "my")
            }
        }

        assertTrue("Email login should succeed: ${loginResult.exceptionOrNull()?.message}", loginResult.isSuccess)
        val (user, profile) = loginResult.getOrThrow()
        assertEquals(email, user.email)
        assertEquals("en", profile.preferredLanguage)
        assertEquals("USER", profile.role)
        assertEquals("password", profile.provider)

        // Unknown username routes through UsernameAuthGateway and never touches FirebaseAuth email login
        authRepo.signOut()
        val failedUsernameLogin = withContext(Dispatchers.IO) {
            withTimeout(TEST_TIMEOUT_MS) {
                authRepo.signInWithUsernameOrEmail("Unknown_Reader", "Password123!")
            }
        }
        assertTrue(failedUsernameLogin.isFailure)
        assertEquals("Invalid username or password.", failedUsernameLogin.exceptionOrNull()?.message)
        assertNull(auth.currentUser)
    }

    @Test
    fun signInWithEmail_invalidPassword_returnsFailureWithFriendlyError() = runBlocking {
        val (_, authRepo) = newRepositories()
        val email = "invalid_${UUID.randomUUID()}@youthverse.test"

        withContext(Dispatchers.IO) {
            withTimeout(TEST_TIMEOUT_MS) {
                authRepo.signUpWithEmail(email, "CorrectPass123!", "CorrectPass123!").getOrThrow()
                authRepo.signOut()
            }
        }

        val failedLogin = withContext(Dispatchers.IO) {
            withTimeout(TEST_TIMEOUT_MS) {
                authRepo.signInWithEmail(email, "WrongPass999!")
            }
        }

        assertTrue(failedLogin.isFailure)
        val friendly = authRepo.mapAuthException(failedLogin.exceptionOrNull()!!)
        assertTrue("Unexpected error message: $friendly", friendly.contains("Incorrect username, email, or password") || friendly.contains("invalid", ignoreCase = true))
        assertNull(auth.currentUser)
    }

    @Test
    fun sendPasswordReset_routesBothEmailAndUsernameIdentifiers() = runBlocking {
        val fakeGateway = FakeUsernameAuthGateway()
        val (_, authRepo) = newRepositories(fakeGateway)
        val email = "reset_${UUID.randomUUID()}@youthverse.test"

        val invalidResult = withContext(Dispatchers.IO) {
            withTimeout(TEST_TIMEOUT_MS) {
                authRepo.sendPasswordReset("bad@domain")
            }
        }
        assertTrue(invalidResult.isFailure)

        withContext(Dispatchers.IO) {
            withTimeout(TEST_TIMEOUT_MS) {
                authRepo.signUpWithEmail(email, "ResetPass123!", "ResetPass123!").getOrThrow()
                authRepo.signOut()
            }
        }

        val emailResetResult = withContext(Dispatchers.IO) {
            withTimeout(TEST_TIMEOUT_MS) {
                authRepo.sendPasswordReset(email)
            }
        }
        assertTrue("Email reset should succeed: ${emailResetResult.exceptionOrNull()?.message}", emailResetResult.isSuccess)
        assertFalse(emailResetResult.getOrThrow().isUsernameLookup)

        val usernameResetResult = withContext(Dispatchers.IO) {
            withTimeout(TEST_TIMEOUT_MS) {
                authRepo.sendPasswordReset("Reader_Reset")
            }
        }
        assertTrue(usernameResetResult.isSuccess)
        assertTrue(usernameResetResult.getOrThrow().isUsernameLookup)
        assertEquals("Reader_Reset", fakeGateway.resetCalledWithUsername)
    }

    @Test
    fun changePassword_reauthenticatesAndUpdatesPasswordInFirebaseAuth() = runBlocking {
        val (_, authRepo) = newRepositories()
        val email = "changepass_${UUID.randomUUID()}@youthverse.test"

        withContext(Dispatchers.IO) {
            withTimeout(TEST_TIMEOUT_MS) {
                authRepo.signUpWithEmail(email, "OldPass123!", "OldPass123!").getOrThrow()
                val res = authRepo.changePassword("OldPass123!", "NewPass456!", "NewPass456!")
                assertTrue("Password update failed: ${res.exceptionOrNull()?.message}", res.isSuccess)
                authRepo.signOut()

                val newLogin = authRepo.signInWithEmail(email, "NewPass456!")
                assertTrue("Login with new password should succeed", newLogin.isSuccess)
            }
        }
    }

    @Test
    fun authPersistenceAndSignOut_viewModelRestoresSessionAndLogsOutCleanly() = runBlocking {
        val (_, authRepo) = newRepositories()
        val email = "persist_${UUID.randomUUID()}@youthverse.test"

        val createdUser = withContext(Dispatchers.IO) {
            withTimeout(TEST_TIMEOUT_MS) {
                authRepo.signUpWithEmail(email, "PersistPass123!", "PersistPass123!").getOrThrow().user
            }
        }

        val viewModelStore = androidx.lifecycle.ViewModelStore()
        try {
            val restartedViewModel = androidx.lifecycle.ViewModelProvider(
                viewModelStore,
                AuthViewModel.factory(authRepo)
            )[AuthViewModel::class.java]
            val restoredState = withTimeout(TEST_TIMEOUT_MS) {
                restartedViewModel.authState.first { it is AuthState.SignedIn }
            } as AuthState.SignedIn
            assertEquals(createdUser.uid, restoredState.user.uid)
            assertNotNull(restoredState.profile)

            restartedViewModel.signOut()
            val signedOutState = withTimeout(TEST_TIMEOUT_MS) {
                restartedViewModel.authState.first { it is AuthState.SignedOut }
            }
            assertTrue(signedOutState is AuthState.SignedOut)
            assertNull(auth.currentUser)
        } finally {
            viewModelStore.clear()
        }
    }

    @Test
    fun signInWithEmail_authorizedAdminWithMissingProvider_succeedsAndPreservesAdminRole() = runBlocking {
        val (_, authRepo) = newRepositories()

        withContext(Dispatchers.IO) {
            withTimeout(TEST_TIMEOUT_MS) {
                val seededAdmin = auth.signInWithEmailAndPassword("lwin09528@gmail.com", "password123").await().user!!
                seededAdmin.getIdToken(true).await()
                firestore.collection("users").document(seededAdmin.uid).update(
                    mapOf("provider" to "")
                ).await()
                authRepo.signOut()
            }
        }

        val loginResult = withContext(Dispatchers.IO) {
            withTimeout(TEST_TIMEOUT_MS) {
                authRepo.signInWithEmail("lwin09528@gmail.com", "password123", preferredLanguage = "en")
            }
        }

        assertTrue("Authorized ADMIN profile sign-in should succeed: ${loginResult.exceptionOrNull()?.message}", loginResult.isSuccess)
        val (_, profile) = loginResult.getOrThrow()
        assertEquals("ADMIN", profile.role)
        assertEquals("password", profile.provider)
        assertEquals("aizel", profile.usernameLower)
    }

    private companion object {
        const val TEST_TIMEOUT_MS = 10000L
    }
}
