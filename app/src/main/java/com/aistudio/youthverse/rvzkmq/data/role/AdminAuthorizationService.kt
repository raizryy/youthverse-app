package com.aistudio.youthverse.rvzkmq.data.role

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

class AdminAuthorizationService {
    fun hasAdminClaim(claims: Map<String, Any>): Boolean {
        val isAdminFlag = claims["admin"] == true
        val roleClaim = claims["role"] as? String
        return isAdminFlag && (roleClaim == null || roleClaim == "admin")
    }

    fun resolveRoleFromClaims(claims: Map<String, Any>): UserRole {
        return if (hasAdminClaim(claims)) UserRole.ADMIN else UserRole.USER
    }
}
