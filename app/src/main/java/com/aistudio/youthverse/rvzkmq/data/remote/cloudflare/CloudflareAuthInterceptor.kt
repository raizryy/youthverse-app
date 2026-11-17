package com.aistudio.youthverse.rvzkmq.data.remote.cloudflare

import kotlinx.coroutines.runBlocking
import okhttp3.Interceptor
import okhttp3.Response
import retrofit2.Invocation

class CloudflareAuthInterceptor internal constructor(
    private val coordinator: CloudflareTokenCoordinator
) : Interceptor {

    constructor(authTokenProvider: CloudflareAuthTokenProvider) : this(
        CloudflareTokenCoordinator(
            authTokenProvider = authTokenProvider,
            appCheckProvider = object : CloudflareAppCheckProvider {
                override suspend fun getAppCheckToken(forceRefresh: Boolean): String = ""
            }
        )
    )

    override fun intercept(chain: Interceptor.Chain): Response {
        val original = chain.request()
        val method = original.tag(Invocation::class.java)?.method()
        val isPublic = method?.isAnnotationPresent(PublicEndpoint::class.java) == true

        if (isPublic) {
            val cleaned = original.newBuilder()
                .removeHeader("Authorization")
                .build()
            return chain.proceed(cleaned)
        }

        val token = coordinator.readPreparedIdTokenOrNull()
            ?: runBlocking { coordinator.fetchFreshIdToken(forceRefresh = false) }

        if (token.isNullOrBlank()) {
            throw CloudflareMissingAuthException()
        }

        val authenticatedRequest = original.newBuilder()
            .header("Authorization", "Bearer $token")
            .header("Accept", "application/json")
            .build()

        return chain.proceed(authenticatedRequest)
    }
}
