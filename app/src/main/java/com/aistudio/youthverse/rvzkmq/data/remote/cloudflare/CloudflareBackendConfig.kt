package com.aistudio.youthverse.rvzkmq.data.remote.cloudflare

import com.aistudio.youthverse.rvzkmq.BuildConfig
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

data class CloudflareBackendConfig(
    val baseUrl: String,
    val useCloudflareBackend: Boolean,
    val isDebug: Boolean,
    val connectTimeoutSeconds: Long = 15L,
    val readTimeoutSeconds: Long = 30L,
    val writeTimeoutSeconds: Long = 30L,
    val maxCascadeTransientRetries: Int = 3,
    val cascadeRetryBaseDelayMs: Long = 350L
) {
    fun validatedBaseUrl(): String {
        val trimmed = baseUrl.trim()
        if (trimmed.isEmpty()) {
            throw IllegalStateException(
                "Cloudflare Worker API base URL (YOUTHVERSE_API_BASE_URL) is not configured for this build."
            )
        }
        val normalized = if (trimmed.endsWith("/")) trimmed else "$trimmed/"
        val parsed = normalized.toHttpUrlOrNull()
            ?: throw IllegalStateException("Configured YOUTHVERSE_API_BASE_URL is invalid.")

        if (parsed.scheme.equals("https", ignoreCase = true)) {
            return parsed.toString()
        }

        if (!isDebug) {
            throw IllegalStateException(
                "Production builds require an HTTPS Cloudflare Worker API base URL."
            )
        }

        val host = parsed.host.lowercase()
        val isLocalDebugHost = host == "10.0.2.2" || host == "127.0.0.1" || host == "localhost" || host == "::1"
        if (!parsed.scheme.equals("http", ignoreCase = true) || !isLocalDebugHost) {
            throw IllegalStateException(
                "Cleartext HTTP is only permitted in debug builds for localhost/emulator hosts."
            )
        }
        return parsed.toString()
    }

    fun isConfiguredAndValid(): Boolean = runCatching { validatedBaseUrl() }.isSuccess

    companion object {
        fun fromBuildConfig(): CloudflareBackendConfig = CloudflareBackendConfig(
            baseUrl = BuildConfig.YOUTHVERSE_API_BASE_URL,
            useCloudflareBackend = BuildConfig.USE_CLOUDFLARE_BACKEND,
            isDebug = BuildConfig.DEBUG
        )
    }
}
