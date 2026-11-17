package com.aistudio.youthverse.rvzkmq.data.remote.cloudflare

import kotlinx.coroutines.runBlocking
import okhttp3.Interceptor
import okhttp3.Response
import retrofit2.Invocation

class CloudflareAppCheckInterceptor internal constructor(
    private val coordinator: CloudflareTokenCoordinator
) : Interceptor {

    constructor(appCheckProvider: CloudflareAppCheckProvider) : this(
        CloudflareTokenCoordinator(
            authTokenProvider = object : CloudflareAuthTokenProvider {
                override val currentUid: String? = null
                override suspend fun getIdToken(forceRefresh: Boolean): String? = null
            },
            appCheckProvider = appCheckProvider
        )
    )

    override fun intercept(chain: Interceptor.Chain): Response {
        val original = chain.request()
        val method = original.tag(Invocation::class.java)?.method()
        val skipAppCheck = method?.isAnnotationPresent(NoAppCheck::class.java) == true

        if (skipAppCheck) {
            return chain.proceed(original)
        }

        val token = coordinator.readPreparedAppCheckTokenOrNull()
            ?: runBlocking { coordinator.fetchFreshAppCheckToken(forceRefresh = false) }

        if (token.isBlank()) {
            throw CloudflareAppCheckUnavailableException()
        }

        val updated = original.newBuilder()
            .header("X-Firebase-AppCheck", token)
            .header("Accept", "application/json")
            .build()

        return chain.proceed(updated)
    }
}
