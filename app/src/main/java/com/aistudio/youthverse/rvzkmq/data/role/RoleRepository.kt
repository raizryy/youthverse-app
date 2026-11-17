package com.aistudio.youthverse.rvzkmq.data.role

import android.util.Log
import com.aistudio.youthverse.rvzkmq.data.remote.cloudflare.CloudflareApiException
import com.aistudio.youthverse.rvzkmq.data.repository.UserRepository
import com.google.firebase.Firebase
import com.google.firebase.auth.FirebaseAuth
import com.google.firebase.auth.FirebaseUser
import com.google.firebase.auth.auth
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.tasks.await

data class RoleUser(
    val uid: String,
    val email: String = "",
    val usernameLower: String? = null
)

interface TokenClaimsProvider {
    val currentUser: RoleUser?
    fun observeTokenChanges(): Flow<RoleUser?>
    suspend fun getClaims(user: RoleUser, forceRefresh: Boolean): Result<Map<String, Any>>
}

class FirebaseTokenClaimsProvider(
    private val auth: FirebaseAuth = Firebase.auth
) : TokenClaimsProvider {
    private fun FirebaseUser.toRoleUser(): RoleUser = RoleUser(
        uid = uid,
        email = email.orEmpty()
    )

    override val currentUser: RoleUser?
        get() = auth.currentUser?.toRoleUser()

    override fun observeTokenChanges(): Flow<RoleUser?> = callbackFlow {
        val listener = FirebaseAuth.IdTokenListener { firebaseAuth ->
            trySend(firebaseAuth.currentUser?.toRoleUser())
        }
        auth.addIdTokenListener(listener)
        trySend(auth.currentUser?.toRoleUser())
        awaitClose {
            auth.removeIdTokenListener(listener)
        }
    }

    override suspend fun getClaims(user: RoleUser, forceRefresh: Boolean): Result<Map<String, Any>> {
        val firebaseUser = auth.currentUser
            ?: return Result.failure(IllegalStateException("User signed out"))
        if (firebaseUser.uid != user.uid) {
            return Result.failure(IllegalStateException("Authenticated UID mismatch"))
        }
        return try {
            val tokenResult = firebaseUser.getIdToken(forceRefresh).await()
            Result.success(tokenResult.claims)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Result.failure(e)
        }
    }
}

class RoleRepository(
    private val claimsProvider: TokenClaimsProvider = FirebaseTokenClaimsProvider(),
    private val adminGateway: AdminGateway = ConfiguredAdminGateway(),
    private val authService: AdminAuthorizationService = AdminAuthorizationService(),
    private val userRepository: UserRepository? = null
) {
    fun observeAuthTokenUpdates(): Flow<RoleUser?> = claimsProvider.observeTokenChanges()

    suspend fun evaluateCurrentRole(
        forceRefresh: Boolean = false,
        verifyWithServer: Boolean = false
    ): RoleState {
        val user = claimsProvider.currentUser
            ?: return RoleState.Unauthorized("Sign in is required to verify permissions.")

        val claimsResult = claimsProvider.getClaims(user, forceRefresh)
        val claims = claimsResult.getOrElse { err ->
            Log.e(TAG, "stage=ROLE_CLAIM_FETCH status=FAILED errorType=${err::class.simpleName}")
            return RoleState.Error(
                message = "Unable to verify security claims. Check your connection and try again.",
                canRetry = true
            )
        }

        val resolvedUsernameLower = user.usernameLower ?: runCatching {
            userRepository?.getCurrentUsernameLower()
        }.getOrNull()

        val matchesAuthorizedIdentity = authService.matchesAuthorizedAdminIdentity(
            uid = user.uid,
            email = user.email,
            usernameLower = resolvedUsernameLower
        )
        val hasAdminClaim = authService.hasAdminClaim(claims)

        if (!hasAdminClaim || !matchesAuthorizedIdentity) {
            val canBootstrap = user.uid == AdminConstants.AUTHORIZED_ADMIN_UID &&
                user.email.trim().lowercase() == AdminConstants.AUTHORIZED_ADMIN_EMAIL &&
                !hasAdminClaim
            Log.d(
                TAG,
                "stage=ROLE_EVALUATION role=USER identityMatch=$matchesAuthorizedIdentity canBootstrap=$canBootstrap"
            )
            return RoleState.User(
                uid = user.uid,
                email = user.email,
                username = resolvedUsernameLower.orEmpty(),
                canBootstrapInitialAdmin = canBootstrap
            )
        }

        if (verifyWithServer) {
            val serverResult = adminGateway.verifyServerAdminAccess()
            if (serverResult.isFailure) {
                val err = serverResult.exceptionOrNull()
                Log.w(TAG, "stage=ROLE_SERVER_VERIFY status=FAILED errorType=${err?.javaClass?.simpleName}")
                val cfErr = err as? CloudflareApiException
                val isPermissionIssue = err is SecurityException ||
                    cfErr?.httpStatus == 401 ||
                    cfErr?.httpStatus == 403 ||
                    cfErr?.code in setOf("unauthenticated", "permission-denied") ||
                    err?.message?.contains("permission", ignoreCase = true) == true ||
                    err?.message?.contains("revoked", ignoreCase = true) == true ||
                    err?.message?.contains("unauthenticated", ignoreCase = true) == true ||
                    err?.message?.contains("mismatch", ignoreCase = true) == true ||
                    err?.message?.contains("restricted", ignoreCase = true) == true
                return if (isPermissionIssue) {
                    RoleState.Unauthorized("Administrator access could not be verified or was revoked.")
                } else {
                    RoleState.Error(
                        message = "Unable to verify administrator privileges with the server. Please check your connection.",
                        canRetry = true
                    )
                }
            }
        }

        Log.d(TAG, "stage=ROLE_EVALUATION role=ADMIN serverVerified=$verifyWithServer")
        return RoleState.Admin(
            uid = user.uid,
            email = user.email,
            username = AdminConstants.AUTHORIZED_ADMIN_USERNAME,
            isInitialAdmin = true,
            serverVerified = verifyWithServer
        )
    }

    suspend fun verifyServerAdminAccess(): Result<Boolean> = adminGateway.verifyServerAdminAccess()

    suspend fun bootstrapInitialAdmin(): Result<RoleState> {
        val user = claimsProvider.currentUser
            ?: return Result.failure(IllegalStateException("Sign in is required."))
        if (user.uid != AdminConstants.AUTHORIZED_ADMIN_UID ||
            user.email.trim().lowercase() != AdminConstants.AUTHORIZED_ADMIN_EMAIL
        ) {
            return Result.failure(
                SecurityException("Only the authorized administrator account (${AdminConstants.AUTHORIZED_ADMIN_USERNAME}) can perform bootstrap.")
            )
        }
        val res = adminGateway.bootstrapInitialAdmin()
        if (res.isFailure) {
            return Result.failure(res.exceptionOrNull() ?: IllegalStateException("Bootstrap failed."))
        }
        val evaluated = evaluateCurrentRole(forceRefresh = true, verifyWithServer = true)
        return Result.success(evaluated)
    }

    companion object {
        private const val TAG = "YouthVerseRBAC"
    }
}
