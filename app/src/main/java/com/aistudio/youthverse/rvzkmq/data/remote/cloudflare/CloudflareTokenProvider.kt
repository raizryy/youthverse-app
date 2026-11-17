package com.aistudio.youthverse.rvzkmq.data.remote.cloudflare

import com.google.firebase.Firebase
import com.google.firebase.appcheck.FirebaseAppCheck
import com.google.firebase.auth.FirebaseAuth
import com.google.firebase.auth.auth
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.tasks.await
import java.util.concurrent.atomic.AtomicReference

interface CloudflareAuthTokenProvider {
    val currentUid: String?
    suspend fun getIdToken(forceRefresh: Boolean = false): String?
}

interface CloudflareAppCheckProvider {
    suspend fun getAppCheckToken(forceRefresh: Boolean = false): String
}

class FirebaseAuthTokenProvider(
    private val auth: FirebaseAuth = Firebase.auth
) : CloudflareAuthTokenProvider {
    override val currentUid: String?
        get() = auth.currentUser?.uid

    override suspend fun getIdToken(forceRefresh: Boolean): String? {
        val user = auth.currentUser ?: return null
        return try {
            val tokenResult = user.getIdToken(forceRefresh).await()
            tokenResult.token?.takeIf { it.isNotBlank() }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            throw CloudflareMissingAuthException("Failed to retrieve Firebase authentication session.")
        }
    }
}

class FirebaseAppCheckTokenProvider(
    private val appCheckProvider: () -> FirebaseAppCheck = { FirebaseAppCheck.getInstance() }
) : CloudflareAppCheckProvider {
    override suspend fun getAppCheckToken(forceRefresh: Boolean): String {
        return try {
            val token = appCheckProvider().getAppCheckToken(forceRefresh).await().token
            token.takeIf { it.isNotBlank() }
                ?: throw CloudflareAppCheckUnavailableException()
        } catch (e: CancellationException) {
            throw e
        } catch (e: CloudflareAppCheckUnavailableException) {
            throw e
        } catch (e: Exception) {
            throw CloudflareAppCheckUnavailableException()
        }
    }
}

internal class CloudflareTokenCoordinator(
    private val authTokenProvider: CloudflareAuthTokenProvider,
    private val appCheckProvider: CloudflareAppCheckProvider,
    private val nowMs: () -> Long = { System.currentTimeMillis() }
) {
    private data class CachedToken(
        val token: String,
        val uid: String?,
        val fetchedAtMs: Long
    )

    private val cachedIdToken = AtomicReference<CachedToken?>(null)
    private val cachedAppCheckToken = AtomicReference<CachedToken?>(null)

    suspend fun prepareTokens(
        requiresAuth: Boolean,
        requiresAppCheck: Boolean,
        forceRefreshAuth: Boolean = false,
        forceRefreshAppCheck: Boolean = false
    ) {
        if (requiresAppCheck) {
            val resolved = appCheckProvider.getAppCheckToken(forceRefresh = forceRefreshAppCheck)
            if (resolved.isBlank()) {
                throw CloudflareAppCheckUnavailableException()
            }
            cachedAppCheckToken.set(CachedToken(resolved, null, nowMs()))
        }

        if (requiresAuth) {
            val activeUid = authTokenProvider.currentUid
            val token = authTokenProvider.getIdToken(forceRefresh = forceRefreshAuth)
            if (token.isNullOrBlank()) {
                cachedIdToken.set(null)
                throw CloudflareMissingAuthException()
            }
            cachedIdToken.set(CachedToken(token, activeUid, nowMs()))
        }
    }

    fun readPreparedIdTokenOrNull(): String? {
        val entry = cachedIdToken.get() ?: return null
        val currentUid = authTokenProvider.currentUid
        if (currentUid != null && entry.uid != null && entry.uid != currentUid) {
            cachedIdToken.compareAndSet(entry, null)
            return null
        }
        if (nowMs() - entry.fetchedAtMs > PREPARED_TOKEN_WINDOW_MS) {
            return null
        }
        return entry.token
    }

    fun readPreparedAppCheckTokenOrNull(): String? {
        val entry = cachedAppCheckToken.get() ?: return null
        if (nowMs() - entry.fetchedAtMs > PREPARED_TOKEN_WINDOW_MS) {
            return null
        }
        return entry.token
    }

    suspend fun fetchFreshIdToken(forceRefresh: Boolean = true): String? {
        val token = authTokenProvider.getIdToken(forceRefresh = forceRefresh)?.takeIf { it.isNotBlank() }
        if (token != null) {
            cachedIdToken.set(CachedToken(token, authTokenProvider.currentUid, nowMs()))
        } else {
            cachedIdToken.set(null)
        }
        return token
    }

    suspend fun fetchFreshAppCheckToken(forceRefresh: Boolean = false): String {
        val token = appCheckProvider.getAppCheckToken(forceRefresh = forceRefresh)
        if (token.isBlank()) {
            throw CloudflareAppCheckUnavailableException()
        }
        cachedAppCheckToken.set(CachedToken(token, null, nowMs()))
        return token
    }

    private companion object {
        const val PREPARED_TOKEN_WINDOW_MS = 45_000L
    }
}
