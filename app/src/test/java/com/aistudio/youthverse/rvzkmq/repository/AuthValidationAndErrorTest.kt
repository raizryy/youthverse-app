package com.aistudio.youthverse.rvzkmq.repository

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import com.aistudio.youthverse.rvzkmq.data.repository.AuthRepository
import com.aistudio.youthverse.rvzkmq.data.repository.AuthValidator
import com.aistudio.youthverse.rvzkmq.data.repository.ProfileSyncException
import com.aistudio.youthverse.rvzkmq.data.repository.UserRepository
import com.google.firebase.FirebaseApp
import com.google.firebase.FirebaseOptions
import com.google.firebase.auth.FirebaseAuth
import com.google.firebase.auth.FirebaseAuthException
import com.google.firebase.firestore.FirebaseFirestore
import com.google.firebase.firestore.FirebaseFirestoreException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(manifest = Config.NONE, sdk = [36])
class AuthValidationAndErrorTest {

    @Test
    fun usernameValidation_enforcesLengthAllowedCharactersAndNormalization() {
        assertNotNull(AuthValidator.validateUsername(""))
        assertNotNull(AuthValidator.validateUsername("ab"))
        assertNotNull(AuthValidator.validateUsername("a".repeat(21)))
        assertNotNull(AuthValidator.validateUsername("bad-name"))
        assertNotNull(AuthValidator.validateUsername("bad name"))
        assertNotNull(AuthValidator.validateUsername("bad@name"))

        assertNull(AuthValidator.validateUsername("abc"))
        assertNull(AuthValidator.validateUsername("  Aizel_01  "))
        assertNull(AuthValidator.validateUsername("a".repeat(20)))
        assertEquals("aizel", AuthValidator.normalizeUsername("  Aizel "))
    }

    @Test
    fun emailValidation_rejectsEmptyAndMalformedEmails() {
        assertNotNull(AuthValidator.validateEmail(""))
        assertNotNull(AuthValidator.validateEmail("   "))
        assertNotNull(AuthValidator.validateEmail("invalid-email"))
        assertNotNull(AuthValidator.validateEmail("user@"))
        assertNotNull(AuthValidator.validateEmail("@example.com"))
        assertNotNull(AuthValidator.validateEmail("user@domain"))
    }

    @Test
    fun emailValidation_acceptsValidEmails() {
        assertNull(AuthValidator.validateEmail("reader@youthverse.app"))
        assertNull(AuthValidator.validateEmail("  user.name+tag@example.co.uk  "))
    }

    @Test
    fun signUpValidation_enforcesUsernameEmailPasswordLengthAndConfirmation() {
        val badUsername = AuthValidator.validateSignUpInput(
            username = "x",
            email = "reader@youthverse.app",
            password = "Password123!",
            confirmPassword = "Password123!"
        )
        assertFalse(badUsername.isValid)
        assertNotNull(badUsername.usernameError)

        val shortPassword = AuthValidator.validateSignUpInput(
            username = "Reader_One",
            email = "reader@youthverse.app",
            password = "short",
            confirmPassword = "short"
        )
        assertFalse(shortPassword.isValid)
        assertNotNull(shortPassword.passwordError)
        assertNull(shortPassword.confirmPasswordError)

        val mismatch = AuthValidator.validateSignUpInput(
            username = "Reader_One",
            email = "reader@youthverse.app",
            password = "Password123!",
            confirmPassword = "Password456!"
        )
        assertFalse(mismatch.isValid)
        assertNull(mismatch.passwordError)
        assertEquals("Passwords do not match.", mismatch.confirmPasswordError)

        val emptyConfirm = AuthValidator.validateSignUpInput(
            username = "Reader_One",
            email = "reader@youthverse.app",
            password = "Password123!",
            confirmPassword = ""
        )
        assertFalse(emptyConfirm.isValid)
        assertNotNull(emptyConfirm.confirmPasswordError)

        val valid = AuthValidator.validateSignUpInput(
            username = "Reader_One",
            email = "reader@youthverse.app",
            password = "Password123!",
            confirmPassword = "Password123!"
        )
        assertTrue(valid.isValid)
        assertNull(valid.firstError)
    }

    @Test
    fun signInValidation_supportsBothUsernameAndEmailIdentifiers() {
        val empty = AuthValidator.validateSignInInput("", "")
        assertFalse(empty.isValid)
        assertNotNull(empty.identifierError)
        assertNotNull(empty.passwordError)

        val validEmail = AuthValidator.validateSignInInput("reader@youthverse.app", "Password123!")
        assertTrue(validEmail.isValid)
        assertTrue(AuthValidator.isEmailIdentifier("reader@youthverse.app"))

        val validUsername = AuthValidator.validateSignInInput("Reader_One", "Password123!")
        assertTrue(validUsername.isValid)
        assertFalse(AuthValidator.isEmailIdentifier("Reader_One"))

        val invalidUsername = AuthValidator.validateSignInInput("a", "Password123!")
        assertFalse(invalidUsername.isValid)
        assertNotNull(invalidUsername.usernameError)
    }

    @Test
    fun errorMapping_handlesFirebaseAuthAndFirestoreExceptionsCleanly() {
        val ctx = ApplicationProvider.getApplicationContext<Context>()
        val app = if (FirebaseApp.getApps(ctx).isEmpty()) {
            FirebaseApp.initializeApp(
                ctx,
                FirebaseOptions.Builder()
                    .setApplicationId("1:197254768036:android:4427b759cca729c17d8d31")
                    .setProjectId("demo-no-project")
                    .setApiKey("fake-api-key-for-test")
                    .build()
            )
        } else {
            FirebaseApp.getInstance()
        }
        val repo = AuthRepository(
            auth = FirebaseAuth.getInstance(app),
            userRepository = UserRepository(
                db = FirebaseFirestore.getInstance(app, "(default)"),
                auth = FirebaseAuth.getInstance(app)
            )
        )

        assertTrue(
            repo.mapAuthException(FirebaseAuthException("ERROR_WRONG_PASSWORD", "Bad pass"))
                .contains("Incorrect username, email, or password")
        )
        assertTrue(
            repo.mapAuthException(FirebaseAuthException("ERROR_EMAIL_ALREADY_IN_USE", "In use"))
                .contains("already exists")
        )
        assertTrue(
            repo.mapAuthException(FirebaseAuthException("ERROR_OPERATION_NOT_ALLOWED", "Disabled"))
                .contains("not enabled")
        )
        assertTrue(
            repo.mapAuthException(FirebaseAuthException("ERROR_WEAK_PASSWORD", "Weak"))
                .contains("at least 8 characters")
        )

        val fsDenied = FirebaseFirestoreException("PERMISSION_DENIED", FirebaseFirestoreException.Code.PERMISSION_DENIED)
        val profileDenied = ProfileSyncException("get", FirebaseFirestoreException.Code.PERMISSION_DENIED, fsDenied)
        val deniedMsg = repo.mapAuthException(profileDenied)
        assertTrue(deniedMsg.contains("Firebase Auth") && deniedMsg.contains("Firestore"))

        val fsUnavailable = FirebaseFirestoreException("UNAVAILABLE", FirebaseFirestoreException.Code.UNAVAILABLE)
        val profileSyncFail = ProfileSyncException("create", FirebaseFirestoreException.Code.UNAVAILABLE, fsUnavailable)
        val syncMsg = repo.mapAuthException(profileSyncFail)
        assertTrue(syncMsg.contains("profile synchronization failed"))
    }
}
