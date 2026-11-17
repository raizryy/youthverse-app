package com.aistudio.youthverse.rvzkmq.data.role

import com.aistudio.youthverse.rvzkmq.data.remote.cloudflare.CloudflareApiClient
import com.aistudio.youthverse.rvzkmq.data.remote.cloudflare.CloudflareBackendProvider
import com.google.firebase.functions.FirebaseFunctions
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.tasks.await

interface AdminGateway {
    suspend fun verifyServerAdminAccess(): Result<Boolean>
    suspend fun bootstrapInitialAdmin(): Result<Unit>
}

class FirebaseAdminGateway(
    private val functions: FirebaseFunctions = FirebaseFunctions.getInstance(AdminConstants.FUNCTIONS_REGION)
) : AdminGateway {

    override suspend fun verifyServerAdminAccess(): Result<Boolean> {
        return try {
            val result = functions
                .getHttpsCallable("verifyAdminAccess")
                .call()
                .await()
            val data = result.data as? Map<*, *>
            val authorized = data?.get("authorized") == true
            if (authorized) {
                Result.success(true)
            } else {
                Result.failure(SecurityException("Server rejected administrator verification."))
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    override suspend fun bootstrapInitialAdmin(): Result<Unit> {
        return try {
            val result = functions
                .getHttpsCallable("bootstrapInitialAdmin")
                .call()
                .await()
            val data = result.data as? Map<*, *>
            if (data?.get("bootstrapped") == true) {
                Result.success(Unit)
            } else {
                Result.failure(IllegalStateException("Bootstrap did not succeed on the server."))
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Result.failure(e)
        }
    }
}

class CloudflareAdminGateway(
    private val clientProvider: () -> CloudflareApiClient = { CloudflareBackendProvider.getOrCreateClient() }
) : AdminGateway {

    override suspend fun verifyServerAdminAccess(): Result<Boolean> {
        val result = clientProvider().verifyAdminAccess()
        return result.toKotlinResult().mapCatching { body ->
            if (!body.authorized) {
                throw SecurityException("Server rejected administrator verification.")
            }
            true
        }
    }

    override suspend fun bootstrapInitialAdmin(): Result<Unit> {
        val result = clientProvider().bootstrapInitialAdmin()
        return result.toKotlinResult().mapCatching { body ->
            if (!body.bootstrapped) {
                throw IllegalStateException("Bootstrap did not succeed on the server.")
            }
        }
    }
}

class ConfiguredAdminGateway(
    private val useCloudflareBackend: () -> Boolean = { CloudflareBackendProvider.isCloudflareEnabled() },
    private val cloudflareGateway: AdminGateway = CloudflareAdminGateway(),
    private val firebaseGateway: AdminGateway = FirebaseAdminGateway()
) : AdminGateway {

    private fun activeGateway(): AdminGateway =
        if (useCloudflareBackend()) cloudflareGateway else firebaseGateway

    override suspend fun verifyServerAdminAccess(): Result<Boolean> =
        activeGateway().verifyServerAdminAccess()

    override suspend fun bootstrapInitialAdmin(): Result<Unit> =
        activeGateway().bootstrapInitialAdmin()
}

class AdminAuthorizationService {
    fun hasAdminClaim(claims: Map<String, Any>): Boolean {
        val isAdminFlag = claims["admin"] == true
        val roleClaim = claims["role"] as? String
        return isAdminFlag && roleClaim == "admin"
    }

    fun matchesAuthorizedAdminIdentity(
        uid: String,
        email: String,
        usernameLower: String? = null
    ): Boolean {
        val uidMatches = uid == AdminConstants.AUTHORIZED_ADMIN_UID
        val emailMatches = email.trim().lowercase() == AdminConstants.AUTHORIZED_ADMIN_EMAIL
        val usernameMatches = usernameLower == null ||
            usernameLower.trim().lowercase() == AdminConstants.AUTHORIZED_ADMIN_USERNAME_LOWER
        return uidMatches && emailMatches && usernameMatches
    }

    fun resolveRoleFromClaims(
        uid: String,
        email: String,
        claims: Map<String, Any>,
        usernameLower: String? = null
    ): UserRole {
        return if (hasAdminClaim(claims) && matchesAuthorizedAdminIdentity(uid, email, usernameLower)) {
            UserRole.ADMIN
        } else {
            UserRole.USER
        }
    }
}
