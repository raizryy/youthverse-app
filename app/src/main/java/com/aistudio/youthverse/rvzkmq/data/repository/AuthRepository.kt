package com.aistudio.youthverse.rvzkmq.data.repository

import android.util.Log
import com.aistudio.youthverse.rvzkmq.data.model.UserProfile
import com.aistudio.youthverse.rvzkmq.data.remote.cloudflare.ClaimUsernameRequest
import com.aistudio.youthverse.rvzkmq.data.remote.cloudflare.CloudflareApiClient
import com.aistudio.youthverse.rvzkmq.data.remote.cloudflare.CloudflareApiException
import com.aistudio.youthverse.rvzkmq.data.remote.cloudflare.CloudflareBackendProvider
import com.aistudio.youthverse.rvzkmq.data.remote.cloudflare.RegisterWithUsernameRequest
import com.aistudio.youthverse.rvzkmq.data.remote.cloudflare.ResetPasswordByUsernameRequest
import com.aistudio.youthverse.rvzkmq.data.remote.cloudflare.SignInWithUsernameRequest
import com.aistudio.youthverse.rvzkmq.data.role.AdminConstants
import com.google.firebase.Firebase
import com.google.firebase.FirebaseNetworkException
import com.google.firebase.FirebaseTooManyRequestsException
import com.google.firebase.auth.EmailAuthProvider
import com.google.firebase.auth.FirebaseAuth
import com.google.firebase.auth.FirebaseAuthException
import com.google.firebase.auth.FirebaseAuthInvalidCredentialsException
import com.google.firebase.auth.FirebaseAuthInvalidUserException
import com.google.firebase.auth.FirebaseAuthRecentLoginRequiredException
import com.google.firebase.auth.FirebaseAuthUserCollisionException
import com.google.firebase.auth.FirebaseAuthWeakPasswordException
import com.google.firebase.auth.FirebaseUser
import com.google.firebase.auth.auth
import com.google.firebase.firestore.FirebaseFirestoreException
import com.google.firebase.functions.FirebaseFunctions
import com.google.firebase.functions.FirebaseFunctionsException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.tasks.await
import kotlinx.coroutines.withContext

data class AuthValidationResult(
    val usernameError: String? = null,
    val emailError: String? = null,
    val identifierError: String? = null,
    val passwordError: String? = null,
    val confirmPasswordError: String? = null
) {
    val isValid: Boolean
        get() = usernameError == null &&
            emailError == null &&
            identifierError == null &&
            passwordError == null &&
            confirmPasswordError == null

    val firstError: String?
        get() = usernameError ?: emailError ?: identifierError ?: passwordError ?: confirmPasswordError
}

data class SignUpOutcome(
    val user: FirebaseUser,
    val profile: UserProfile,
    val verificationEmailSent: Boolean
)

data class PasswordResetOutcome(
    val isUsernameLookup: Boolean,
    val targetLabel: String
)

data class UsernameRegistrationToken(
    val uid: String,
    val username: String,
    val customToken: String
)

data class UsernameLoginToken(
    val username: String,
    val customToken: String
)

interface UsernameAuthGateway {
    suspend fun registerWithUsername(
        username: String,
        email: String,
        password: String,
        preferredLanguage: String
    ): Result<UsernameRegistrationToken>

    suspend fun signInWithUsername(
        username: String,
        password: String
    ): Result<UsernameLoginToken>

    suspend fun claimUsername(username: String): Result<String>

    suspend fun requestPasswordResetByUsername(username: String): Result<Unit>
}

class FirebaseUsernameAuthGateway(
    private val functions: FirebaseFunctions = FirebaseFunctions.getInstance(AdminConstants.FUNCTIONS_REGION)
) : UsernameAuthGateway {

    override suspend fun registerWithUsername(
        username: String,
        email: String,
        password: String,
        preferredLanguage: String
    ): Result<UsernameRegistrationToken> {
        return try {
            val payload = mapOf(
                "username" to username.trim(),
                "email" to email.trim(),
                "password" to password,
                "preferredLanguage" to preferredLanguage
            )
            val result = functions.getHttpsCallable("registerWithUsername").call(payload).await()
            val data = result.data as? Map<*, *>
            val customToken = data?.get("customToken") as? String
            val uid = data?.get("uid") as? String
            val savedUsername = (data?.get("username") as? String) ?: username.trim()
            if (customToken.isNullOrBlank() || uid.isNullOrBlank()) {
                Result.failure(IllegalStateException("Account creation did not return a sign-in token."))
            } else {
                Result.success(UsernameRegistrationToken(uid = uid, username = savedUsername, customToken = customToken))
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    override suspend fun signInWithUsername(
        username: String,
        password: String
    ): Result<UsernameLoginToken> {
        return try {
            val payload = mapOf(
                "username" to username.trim(),
                "password" to password
            )
            val result = functions.getHttpsCallable("signInWithUsername").call(payload).await()
            val data = result.data as? Map<*, *>
            val customToken = data?.get("customToken") as? String
            val resolvedUsername = (data?.get("username") as? String) ?: username.trim()
            if (customToken.isNullOrBlank()) {
                Result.failure(IllegalStateException("Invalid username or password."))
            } else {
                Result.success(UsernameLoginToken(username = resolvedUsername, customToken = customToken))
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    override suspend fun claimUsername(username: String): Result<String> {
        return try {
            val result = functions.getHttpsCallable("claimUsername")
                .call(mapOf("username" to username.trim()))
                .await()
            val data = result.data as? Map<*, *>
            val claimed = (data?.get("username") as? String) ?: username.trim()
            Result.success(claimed)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    override suspend fun requestPasswordResetByUsername(username: String): Result<Unit> {
        return try {
            functions.getHttpsCallable("requestPasswordResetByUsername")
                .call(mapOf("username" to username.trim()))
                .await()
            Result.success(Unit)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Result.failure(e)
        }
    }
}

class CloudflareUsernameAuthGateway(
    private val clientProvider: () -> CloudflareApiClient = { CloudflareBackendProvider.getOrCreateClient() }
) : UsernameAuthGateway {

    override suspend fun registerWithUsername(
        username: String,
        email: String,
        password: String,
        preferredLanguage: String
    ): Result<UsernameRegistrationToken> {
        val result = clientProvider().registerWithUsername(
            RegisterWithUsernameRequest(
                username = username.trim(),
                email = email.trim(),
                password = password,
                preferredLanguage = preferredLanguage
            )
        )
        return result.toKotlinResult().mapCatching { body ->
            val customToken = body.customToken?.takeIf { it.isNotBlank() }
                ?: throw IllegalStateException("Account creation did not return a sign-in token.")
            val uid = body.uid?.takeIf { it.isNotBlank() }
                ?: throw IllegalStateException("Account creation did not return a user identifier.")
            val savedUsername = body.username?.takeIf { it.isNotBlank() } ?: username.trim()
            UsernameRegistrationToken(uid = uid, username = savedUsername, customToken = customToken)
        }
    }

    override suspend fun signInWithUsername(
        username: String,
        password: String
    ): Result<UsernameLoginToken> {
        val result = clientProvider().signInWithUsername(
            SignInWithUsernameRequest(
                username = username.trim(),
                password = password
            )
        )
        return result.toKotlinResult().mapCatching { body ->
            val customToken = body.customToken?.takeIf { it.isNotBlank() }
                ?: throw IllegalStateException("Invalid username or password.")
            val resolvedUsername = body.username?.takeIf { it.isNotBlank() } ?: username.trim()
            UsernameLoginToken(username = resolvedUsername, customToken = customToken)
        }
    }

    override suspend fun claimUsername(username: String): Result<String> {
        val result = clientProvider().claimUsername(
            ClaimUsernameRequest(username = username.trim())
        )
        return result.toKotlinResult().map { body ->
            body.username?.takeIf { it.isNotBlank() } ?: username.trim()
        }
    }

    override suspend fun requestPasswordResetByUsername(username: String): Result<Unit> {
        return clientProvider().requestPasswordResetByUsername(
            ResetPasswordByUsernameRequest(username = username.trim())
        ).toKotlinResult().map { Unit }
    }
}

class ConfiguredUsernameAuthGateway(
    private val useCloudflareBackend: () -> Boolean = { CloudflareBackendProvider.isCloudflareEnabled() },
    private val cloudflareGateway: UsernameAuthGateway = CloudflareUsernameAuthGateway(),
    private val firebaseGateway: UsernameAuthGateway = FirebaseUsernameAuthGateway()
) : UsernameAuthGateway {

    private fun activeGateway(): UsernameAuthGateway =
        if (useCloudflareBackend()) cloudflareGateway else firebaseGateway

    override suspend fun registerWithUsername(
        username: String,
        email: String,
        password: String,
        preferredLanguage: String
    ): Result<UsernameRegistrationToken> =
        activeGateway().registerWithUsername(username, email, password, preferredLanguage)

    override suspend fun signInWithUsername(
        username: String,
        password: String
    ): Result<UsernameLoginToken> =
        activeGateway().signInWithUsername(username, password)

    override suspend fun claimUsername(username: String): Result<String> =
        activeGateway().claimUsername(username)

    override suspend fun requestPasswordResetByUsername(username: String): Result<Unit> =
        activeGateway().requestPasswordResetByUsername(username)
}

object AuthValidator {
    const val MIN_USERNAME_LENGTH = 3
    const val MAX_USERNAME_LENGTH = 20
    const val MIN_PASSWORD_LENGTH = 8

    private val USERNAME_REGEX = Regex("^[A-Za-z0-9_]{3,20}$")
    private val EMAIL_REGEX = Regex("^[A-Za-z0-9+_.-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}$")

    fun normalizeUsername(username: String): String = username.trim().lowercase()

    fun isEmailIdentifier(identifier: String): Boolean = identifier.trim().contains("@")

    fun validateUsername(username: String): String? {
        val trimmed = username.trim()
        return when {
            trimmed.isEmpty() -> "Please enter a username."
            trimmed.length < MIN_USERNAME_LENGTH ->
                "Username must be at least $MIN_USERNAME_LENGTH characters."
            trimmed.length > MAX_USERNAME_LENGTH ->
                "Username must be at most $MAX_USERNAME_LENGTH characters."
            !USERNAME_REGEX.matches(trimmed) ->
                "Username can only contain letters, numbers, and underscores (_)."
            else -> null
        }
    }

    fun validateEmail(email: String): String? {
        val trimmed = email.trim()
        return when {
            trimmed.isEmpty() -> "Please enter your email address."
            trimmed.length > 200 -> "Email address is too long."
            !EMAIL_REGEX.matches(trimmed) -> "Please enter a valid email address."
            else -> null
        }
    }

    fun validateLoginIdentifier(identifier: String): String? {
        val trimmed = identifier.trim()
        if (trimmed.isEmpty()) {
            return "Please enter your username or email address."
        }
        return if (isEmailIdentifier(trimmed)) {
            validateEmail(trimmed)
        } else {
            validateUsername(trimmed)
        }
    }

    fun validatePasswordStrength(password: String): String? = when {
        password.isEmpty() -> "Please enter a password."
        password.length < MIN_PASSWORD_LENGTH ->
            "Password must be at least $MIN_PASSWORD_LENGTH characters long."
        password.length > 128 ->
            "Password is too long."
        else -> null
    }

    fun validateSignInInput(identifier: String, password: String): AuthValidationResult {
        val idError = validateLoginIdentifier(identifier)
        val passwordError = if (password.isEmpty()) "Please enter your password." else null
        return AuthValidationResult(
            emailError = if (isEmailIdentifier(identifier)) idError else null,
            usernameError = if (!isEmailIdentifier(identifier)) idError else null,
            identifierError = idError,
            passwordError = passwordError
        )
    }

    fun validateSignUpInput(
        username: String,
        email: String,
        password: String,
        confirmPassword: String
    ): AuthValidationResult {
        val usernameError = validateUsername(username)
        val emailError = validateEmail(email)
        val passwordError = validatePasswordStrength(password)
        val confirmError = when {
            confirmPassword.isEmpty() -> "Please confirm your password."
            password != confirmPassword -> "Passwords do not match."
            else -> null
        }
        return AuthValidationResult(
            usernameError = usernameError,
            emailError = emailError,
            passwordError = passwordError,
            confirmPasswordError = confirmError
        )
    }
}

class AuthRepository(
    private val auth: FirebaseAuth,
    private val userRepository: UserRepository,
    private val usernameAuthGateway: UsernameAuthGateway = ConfiguredUsernameAuthGateway()
) {
    constructor(userRepository: UserRepository) : this(
        auth = Firebase.auth,
        userRepository = userRepository,
        usernameAuthGateway = ConfiguredUsernameAuthGateway()
    )

    val currentUser: FirebaseUser?
        get() = auth.currentUser

    fun observeAuthUser(): Flow<FirebaseUser?> = callbackFlow {
        val listener = FirebaseAuth.AuthStateListener { firebaseAuth ->
            Log.d(TAG, "stage=AUTH_STATE_LISTENER hasUser=${firebaseAuth.currentUser != null}")
            trySend(firebaseAuth.currentUser)
        }
        auth.addAuthStateListener(listener)
        awaitClose {
            auth.removeAuthStateListener(listener)
        }
    }

    suspend fun signInWithUsernameOrEmail(
        identifier: String,
        password: String,
        preferredLanguage: String = "my"
    ): Result<Pair<FirebaseUser, UserProfile>> {
        val validation = AuthValidator.validateSignInInput(identifier, password)
        if (!validation.isValid) {
            return Result.failure(IllegalArgumentException(validation.firstError))
        }
        val trimmed = identifier.trim()
        return if (AuthValidator.isEmailIdentifier(trimmed)) {
            signInWithEmail(trimmed, password, preferredLanguage)
        } else {
            signInWithUsername(trimmed, password, preferredLanguage)
        }
    }

    suspend fun signInWithEmail(
        email: String,
        password: String,
        preferredLanguage: String = "my"
    ): Result<Pair<FirebaseUser, UserProfile>> {
        val emailError = AuthValidator.validateEmail(email)
        if (emailError != null) {
            return Result.failure(IllegalArgumentException(emailError))
        }
        if (password.isEmpty()) {
            return Result.failure(IllegalArgumentException("Please enter your password."))
        }
        val user = try {
            Log.d(TAG, "stage=FIREBASE_AUTH_EMAIL_SIGN_IN status=START")
            val authResult = auth.signInWithEmailAndPassword(email.trim(), password).await()
            authResult.user
                ?: return Result.failure(IllegalStateException("Sign-in did not return an authenticated user."))
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            val code = (e as? FirebaseAuthException)?.errorCode
            Log.e(TAG, "stage=FIREBASE_AUTH_EMAIL_SIGN_IN status=FAILED category=FIREBASE_AUTH_FAILURE errorType=${e::class.simpleName} errorCode=$code")
            return Result.failure(e)
        }

        Log.d(TAG, "stage=FIREBASE_AUTH_EMAIL_SIGN_IN status=SUCCESS")
        return syncProfileAfterAuth(user, preferredLanguage, signInMethod = "email")
    }

    suspend fun signInWithUsername(
        username: String,
        password: String,
        preferredLanguage: String = "my"
    ): Result<Pair<FirebaseUser, UserProfile>> {
        val usernameError = AuthValidator.validateUsername(username)
        if (usernameError != null) {
            return Result.failure(IllegalArgumentException(usernameError))
        }
        if (password.isEmpty()) {
            return Result.failure(IllegalArgumentException("Please enter your password."))
        }

        Log.d(TAG, "stage=USERNAME_AUTH_RESOLVE status=START")
        val tokenResult = usernameAuthGateway.signInWithUsername(username.trim(), password)
        val loginToken = tokenResult.getOrElse { error ->
            Log.e(TAG, "stage=USERNAME_AUTH_RESOLVE status=FAILED errorType=${error::class.simpleName}")
            return Result.failure(error)
        }

        val user = try {
            Log.d(TAG, "stage=FIREBASE_AUTH_CUSTOM_TOKEN_SIGN_IN status=START")
            val authResult = auth.signInWithCustomToken(loginToken.customToken).await()
            authResult.user
                ?: return Result.failure(IllegalStateException("Username sign-in did not return an authenticated user."))
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            val code = (e as? FirebaseAuthException)?.errorCode
            Log.e(TAG, "stage=FIREBASE_AUTH_CUSTOM_TOKEN_SIGN_IN status=FAILED errorType=${e::class.simpleName} errorCode=$code")
            return Result.failure(e)
        }

        Log.d(TAG, "stage=FIREBASE_AUTH_CUSTOM_TOKEN_SIGN_IN status=SUCCESS")
        return syncProfileAfterAuth(user, preferredLanguage, signInMethod = "username")
    }

    suspend fun signUpWithUsernameAndEmail(
        username: String,
        email: String,
        password: String,
        confirmPassword: String,
        preferredLanguage: String = "my"
    ): Result<SignUpOutcome> {
        val validation = AuthValidator.validateSignUpInput(username, email, password, confirmPassword)
        if (!validation.isValid) {
            return Result.failure(IllegalArgumentException(validation.firstError))
        }

        Log.d(TAG, "stage=USERNAME_SIGN_UP status=START")
        val regResult = usernameAuthGateway.registerWithUsername(
            username = username.trim(),
            email = email.trim(),
            password = password,
            preferredLanguage = preferredLanguage
        )
        val regToken = regResult.getOrElse { error ->
            Log.e(TAG, "stage=USERNAME_SIGN_UP status=FAILED errorType=${error::class.simpleName}")
            return Result.failure(error)
        }

        val user = try {
            val authResult = auth.signInWithCustomToken(regToken.customToken).await()
            authResult.user
                ?: return Result.failure(IllegalStateException("Registration did not return an authenticated user."))
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Log.e(TAG, "stage=USERNAME_SIGN_UP_CUSTOM_TOKEN status=FAILED errorType=${e::class.simpleName}")
            return Result.failure(e)
        }

        Log.d(TAG, "stage=USERNAME_SIGN_UP status=SUCCESS")
        val verificationEmailSent = try {
            user.sendEmailVerification().await()
            Log.d(TAG, "stage=FIREBASE_AUTH_VERIFICATION_EMAIL status=SENT")
            true
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Log.w(TAG, "stage=FIREBASE_AUTH_VERIFICATION_EMAIL status=FAILED errorType=${e::class.simpleName}")
            false
        }

        val syncResult = syncProfileAfterAuth(user, preferredLanguage, signInMethod = "username_signup")
        return syncResult.map { (syncedUser, profile) ->
            SignUpOutcome(
                user = syncedUser,
                profile = profile,
                verificationEmailSent = verificationEmailSent
            )
        }
    }

    suspend fun signUpWithEmail(
        email: String,
        password: String,
        confirmPassword: String,
        preferredLanguage: String = "my"
    ): Result<SignUpOutcome> {
        val emailError = AuthValidator.validateEmail(email)
        if (emailError != null) return Result.failure(IllegalArgumentException(emailError))
        val passError = AuthValidator.validatePasswordStrength(password)
        if (passError != null) return Result.failure(IllegalArgumentException(passError))
        if (password != confirmPassword) {
            return Result.failure(IllegalArgumentException("Passwords do not match."))
        }

        val user = try {
            Log.d(TAG, "stage=FIREBASE_AUTH_EMAIL_SIGN_UP status=START")
            val authResult = auth.createUserWithEmailAndPassword(email.trim(), password).await()
            authResult.user
                ?: return Result.failure(IllegalStateException("Registration did not return an authenticated user."))
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            val code = (e as? FirebaseAuthException)?.errorCode
            Log.e(TAG, "stage=FIREBASE_AUTH_EMAIL_SIGN_UP status=FAILED category=FIREBASE_AUTH_FAILURE errorType=${e::class.simpleName} errorCode=$code")
            return Result.failure(e)
        }

        val verificationEmailSent = try {
            user.sendEmailVerification().await()
            true
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            false
        }

        val syncResult = syncProfileAfterAuth(user, preferredLanguage, signInMethod = "email_signup")
        return syncResult.map { (syncedUser, profile) ->
            SignUpOutcome(
                user = syncedUser,
                profile = profile,
                verificationEmailSent = verificationEmailSent
            )
        }
    }

    private suspend fun syncProfileAfterAuth(
        user: FirebaseUser,
        preferredLanguage: String,
        signInMethod: String
    ): Result<Pair<FirebaseUser, UserProfile>> {
        Log.d(TAG, "stage=PROFILE_SYNC status=START method=$signInMethod")
        val profileResult = userRepository.getOrCreateProfile(preferredLanguage)
        return profileResult.fold(
            onSuccess = { profile ->
                Log.d(TAG, "stage=PROFILE_SYNC status=SUCCESS method=$signInMethod role=${profile.role}")
                Result.success(user to profile)
            },
            onFailure = { error ->
                val syncError = error as? ProfileSyncException
                val category = if (syncError?.isPermissionDenied == true || extractFirestoreException(error)?.code == FirebaseFirestoreException.Code.PERMISSION_DENIED) {
                    "FIRESTORE_PERMISSION_FAILURE"
                } else {
                    "PROFILE_SYNC_FAILURE"
                }
                Log.e(
                    TAG,
                    "stage=PROFILE_SYNC status=FAILED method=$signInMethod category=$category operation=${syncError?.operation ?: "unknown"} firestoreCode=${syncError?.firestoreCode?.name ?: extractFirestoreException(error)?.code?.name}"
                )
                withContext(NonCancellable) {
                    runCatching { auth.signOut() }
                }
                Result.failure(error)
            }
        )
    }

    suspend fun sendPasswordReset(identifier: String): Result<PasswordResetOutcome> {
        val idError = AuthValidator.validateLoginIdentifier(identifier)
        if (idError != null) {
            return Result.failure(IllegalArgumentException(idError))
        }
        val trimmed = identifier.trim()
        return if (AuthValidator.isEmailIdentifier(trimmed)) {
            sendPasswordResetEmail(trimmed).map {
                PasswordResetOutcome(isUsernameLookup = false, targetLabel = trimmed)
            }
        } else {
            Log.d(TAG, "stage=USERNAME_PASSWORD_RESET status=START")
            usernameAuthGateway.requestPasswordResetByUsername(trimmed).map {
                Log.d(TAG, "stage=USERNAME_PASSWORD_RESET status=DISPATCHED")
                PasswordResetOutcome(isUsernameLookup = true, targetLabel = trimmed)
            }
        }
    }

    suspend fun sendPasswordResetEmail(email: String): Result<Unit> {
        val emailError = AuthValidator.validateEmail(email)
        if (emailError != null) {
            return Result.failure(IllegalArgumentException(emailError))
        }
        return try {
            Log.d(TAG, "stage=FIREBASE_AUTH_PASSWORD_RESET status=START")
            auth.sendPasswordResetEmail(email.trim()).await()
            Log.d(TAG, "stage=FIREBASE_AUTH_PASSWORD_RESET status=SUCCESS")
            Result.success(Unit)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            val code = (e as? FirebaseAuthException)?.errorCode
            Log.e(TAG, "stage=FIREBASE_AUTH_PASSWORD_RESET status=FAILED category=FIREBASE_AUTH_FAILURE errorCode=$code")
            Result.failure(e)
        }
    }

    suspend fun resendEmailVerification(): Result<Unit> {
        val user = auth.currentUser
            ?: return Result.failure(IllegalStateException("Sign in is required."))
        return try {
            user.sendEmailVerification().await()
            Result.success(Unit)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    suspend fun refreshEmailVerificationStatus(): Result<Boolean> {
        val user = auth.currentUser
            ?: return Result.failure(IllegalStateException("Sign in is required."))
        return try {
            user.reload().await()
            val verified = auth.currentUser?.isEmailVerified ?: user.isEmailVerified
            userRepository.getOrCreateProfile()
            Result.success(verified)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    suspend fun changePassword(
        currentPassword: String,
        newPassword: String,
        confirmPassword: String
    ): Result<Unit> {
        val user = auth.currentUser
            ?: return Result.failure(IllegalStateException("Sign in is required."))
        val email = user.email?.trim().orEmpty()
        if (email.isEmpty()) {
            return Result.failure(IllegalStateException("No email is associated with this account."))
        }
        if (currentPassword.isEmpty()) {
            return Result.failure(IllegalArgumentException("Please enter your current password."))
        }
        val newPassError = AuthValidator.validatePasswordStrength(newPassword)
        if (newPassError != null) {
            return Result.failure(IllegalArgumentException(newPassError))
        }
        if (newPassword != confirmPassword) {
            return Result.failure(IllegalArgumentException("New passwords do not match."))
        }

        return try {
            val credential = EmailAuthProvider.getCredential(email, currentPassword)
            user.reauthenticate(credential).await()
            user.updatePassword(newPassword).await()
            Log.d(TAG, "stage=PASSWORD_CHANGE status=SUCCESS")
            Result.success(Unit)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Log.e(TAG, "stage=PASSWORD_CHANGE status=FAILED errorType=${e::class.simpleName}")
            Result.failure(e)
        }
    }

    suspend fun linkPasswordCredential(
        newPassword: String,
        confirmPassword: String
    ): Result<Unit> {
        val user = auth.currentUser
            ?: return Result.failure(IllegalStateException("Sign in is required."))
        val email = user.email?.trim().orEmpty()
        if (email.isEmpty()) {
            return Result.failure(IllegalStateException("No email is associated with this account."))
        }
        val newPassError = AuthValidator.validatePasswordStrength(newPassword)
        if (newPassError != null) {
            return Result.failure(IllegalArgumentException(newPassError))
        }
        if (newPassword != confirmPassword) {
            return Result.failure(IllegalArgumentException("Passwords do not match."))
        }

        return try {
            val credential = EmailAuthProvider.getCredential(email, newPassword)
            user.linkWithCredential(credential).await()
            Log.d(TAG, "stage=PASSWORD_LINK status=SUCCESS")
            Result.success(Unit)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Log.e(TAG, "stage=PASSWORD_LINK status=FAILED errorType=${e::class.simpleName}")
            Result.failure(e)
        }
    }

    suspend fun changeEmailAddress(
        currentPassword: String,
        newEmail: String
    ): Result<Unit> {
        val user = auth.currentUser
            ?: return Result.failure(IllegalStateException("Sign in is required."))
        val currentEmail = user.email?.trim().orEmpty()
        val emailError = AuthValidator.validateEmail(newEmail)
        if (emailError != null) {
            return Result.failure(IllegalArgumentException(emailError))
        }
        if (newEmail.trim().equals(currentEmail, ignoreCase = true)) {
            return Result.failure(IllegalArgumentException("New email must differ from your current email."))
        }
        if (currentEmail.isNotEmpty() && currentPassword.isEmpty()) {
            return Result.failure(IllegalArgumentException("Please enter your current password to verify your identity."))
        }

        return try {
            if (currentEmail.isNotEmpty()) {
                val credential = EmailAuthProvider.getCredential(currentEmail, currentPassword)
                user.reauthenticate(credential).await()
            }
            user.verifyBeforeUpdateEmail(newEmail.trim()).await()
            Log.d(TAG, "stage=EMAIL_CHANGE_VERIFICATION_SENT status=SUCCESS")
            Result.success(Unit)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Log.e(TAG, "stage=EMAIL_CHANGE status=FAILED errorType=${e::class.simpleName}")
            Result.failure(e)
        }
    }

    suspend fun claimUsername(username: String): Result<String> {
        val error = AuthValidator.validateUsername(username)
        if (error != null) {
            return Result.failure(IllegalArgumentException(error))
        }
        val res = usernameAuthGateway.claimUsername(username.trim())
        if (res.isSuccess) {
            userRepository.getOrCreateProfile()
        }
        return res
    }

    suspend fun syncProfileForCurrentUser(
        preferredLanguage: String = "my"
    ): Result<Pair<FirebaseUser, UserProfile>> {
        val user = auth.currentUser
            ?: return Result.failure(IllegalStateException("No authenticated user session."))
        Log.d(TAG, "stage=SESSION_RESTORE_PROFILE_SYNC status=START")
        return userRepository.getOrCreateProfile(preferredLanguage).map { profile ->
            Log.d(TAG, "stage=SESSION_RESTORE_PROFILE_SYNC status=SUCCESS")
            user to profile
        }.onFailure { error ->
            val fsCode = extractFirestoreException(error)?.code
            Log.w(TAG, "stage=SESSION_RESTORE_PROFILE_SYNC status=FAILED firestoreCode=${fsCode?.name ?: error::class.simpleName}")
        }
    }

    suspend fun signOut() {
        withContext(NonCancellable) {
            auth.signOut()
            Log.d(TAG, "stage=FIREBASE_AUTH_SIGN_OUT status=SUCCESS")
        }
    }

    fun mapAuthException(error: Throwable): String {
        if (error is IllegalArgumentException && !error.message.isNullOrBlank()) {
            return error.message!!
        }

        if (error is ProfileSyncException) {
            return if (error.isPermissionDenied) {
                "Sign-in succeeded in Firebase Auth, but Firestore denied access to your profile (${error.operation}). Please verify deployed Firestore Security Rules."
            } else {
                "Sign-in succeeded in Firebase Auth, but profile synchronization failed (${error.firestoreCode?.name ?: error.operation}). Please check your connection and try again."
            }
        }

        val firestoreError = extractFirestoreException(error)
        if (firestoreError != null) {
            return if (firestoreError.code == FirebaseFirestoreException.Code.PERMISSION_DENIED) {
                "Sign-in succeeded in Firebase Auth, but Firestore returned PERMISSION_DENIED. Please verify deployed Firestore Security Rules."
            } else {
                "Sign-in succeeded in Firebase Auth, but Firestore profile sync failed (${firestoreError.code.name}). Please try again."
            }
        }

        if (error is CloudflareApiException) {
            return mapCloudflareAuthException(error)
        }

        if (error is FirebaseFunctionsException) {
            return mapFunctionsException(error)
        }

        return when (error) {
            is FirebaseNetworkException ->
                "Network connection failed. Check your internet connection and try again."
            is FirebaseTooManyRequestsException ->
                "Too many authentication attempts. Please wait a moment and try again."
            is FirebaseAuthRecentLoginRequiredException ->
                "For your security, please enter your current password or sign in again before making this change."
            is FirebaseAuthWeakPasswordException ->
                "Password is too weak. Use at least ${AuthValidator.MIN_PASSWORD_LENGTH} characters."
            is FirebaseAuthUserCollisionException ->
                "An account already exists with this email address. Please sign in instead."
            is FirebaseAuthInvalidUserException ->
                mapFirebaseErrorCode(error.errorCode)
            is FirebaseAuthInvalidCredentialsException ->
                mapFirebaseErrorCode(error.errorCode)
            is FirebaseAuthException ->
                mapFirebaseErrorCode(error.errorCode, error.localizedMessage)
            else ->
                error.localizedMessage?.takeIf { it.isNotBlank() && it.length < 180 }
                    ?: "Authentication failed. Please check your connection and try again."
        }
    }

    private fun mapFunctionsException(error: FirebaseFunctionsException): String {
        val rawMsg = error.message?.takeIf { it.isNotBlank() && it.length < 180 }
        return when (error.code) {
            FirebaseFunctionsException.Code.UNAUTHENTICATED ->
                rawMsg ?: "Invalid username or password."
            FirebaseFunctionsException.Code.ALREADY_EXISTS ->
                rawMsg ?: "That username or email is already registered."
            FirebaseFunctionsException.Code.INVALID_ARGUMENT ->
                rawMsg ?: "Please check your username, email, and password."
            FirebaseFunctionsException.Code.PERMISSION_DENIED ->
                rawMsg ?: "This action is not permitted for this account."
            FirebaseFunctionsException.Code.RESOURCE_EXHAUSTED ->
                "Too many authentication attempts. Please wait a moment and try again."
            FirebaseFunctionsException.Code.NOT_FOUND ->
                "Username authentication service is not deployed yet on Firebase Functions. Sign in with Email or deploy Cloud Functions (Blaze plan required)."
            FirebaseFunctionsException.Code.FAILED_PRECONDITION ->
                rawMsg ?: "Authentication service configuration is incomplete on the server."
            FirebaseFunctionsException.Code.UNAVAILABLE,
            FirebaseFunctionsException.Code.DEADLINE_EXCEEDED ->
                "Could not reach authentication server. Check your internet connection and try again."
            else ->
                rawMsg ?: "Authentication request failed. Please try again."
        }
    }

    private fun mapCloudflareAuthException(error: CloudflareApiException): String {
        val rawMsg = error.message.takeIf { it.isNotBlank() && it.length < 180 }
        return when (error.code) {
            "unauthenticated" ->
                rawMsg ?: "Invalid username or password."
            "already-exists" ->
                rawMsg ?: "That username or email is already registered."
            "invalid-argument" ->
                rawMsg ?: "Please check your username, email, and password."
            "permission-denied" ->
                rawMsg ?: "This action is not permitted for this account."
            "resource-exhausted" ->
                "Too many authentication attempts. Please wait a moment and try again."
            "not-found" ->
                "Authentication service endpoint was not found. Check backend configuration."
            "failed-precondition" ->
                rawMsg ?: "Authentication preconditions were not met."
            "unavailable", "deadline-exceeded" ->
                "Could not reach authentication server. Check your internet connection and try again."
            else ->
                rawMsg ?: "Authentication request failed. Please try again."
        }
    }

    private fun extractFirestoreException(error: Throwable): FirebaseFirestoreException? {
        return generateSequence(error) { it.cause }
            .filterIsInstance<FirebaseFirestoreException>()
            .firstOrNull()
    }

    private fun mapFirebaseErrorCode(code: String, fallbackMessage: String? = null): String {
        return when (code.uppercase()) {
            "ERROR_INVALID_EMAIL" ->
                "Please enter a valid email address."
            "ERROR_WRONG_PASSWORD", "ERROR_INVALID_CREDENTIAL", "INVALID_LOGIN_CREDENTIALS" ->
                "Incorrect username, email, or password. If your account previously used Google Sign-In, tap Forgot Password? to set a password."
            "ERROR_USER_NOT_FOUND" ->
                "No YouthVerse account found for that email address."
            "ERROR_USER_DISABLED" ->
                "This account has been disabled. Please contact support."
            "ERROR_EMAIL_ALREADY_IN_USE", "ERROR_ACCOUNT_EXISTS_WITH_DIFFERENT_CREDENTIAL" ->
                "An account already exists with this email address."
            "ERROR_WEAK_PASSWORD" ->
                "Password is too weak. Use at least ${AuthValidator.MIN_PASSWORD_LENGTH} characters."
            "ERROR_OPERATION_NOT_ALLOWED" ->
                "Email/Password authentication is not enabled in Firebase Authentication Console."
            "ERROR_REQUIRES_RECENT_LOGIN" ->
                "Please verify your current password before updating sensitive account details."
            "ERROR_TOO_MANY_REQUESTS" ->
                "Too many attempts. Please wait a while before trying again."
            "ERROR_NETWORK_REQUEST_FAILED" ->
                "Network connection failed. Check your internet connection and try again."
            else -> when {
                code.contains("NETWORK", ignoreCase = true) ->
                    "Network connection failed. Check your internet connection and try again."
                code.contains("TOKEN", ignoreCase = true) || code.contains("CREDENTIAL", ignoreCase = true) ->
                    "Sign-in credentials could not be verified. Please try again."
                code.contains("TOO_MANY", ignoreCase = true) ->
                    "Too many attempts. Please wait a while before trying again."
                !fallbackMessage.isNullOrBlank() && fallbackMessage.length < 180 ->
                    fallbackMessage
                else ->
                    "Authentication failed. Please try again."
            }
        }
    }

    companion object {
        private const val TAG = "YouthVerseAuth"
    }
}
