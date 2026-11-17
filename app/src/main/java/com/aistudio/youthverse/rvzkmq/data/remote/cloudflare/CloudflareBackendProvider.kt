package com.aistudio.youthverse.rvzkmq.data.remote.cloudflare

import java.util.concurrent.atomic.AtomicReference

/**
 * Shared provider connecting repositories and services to the active CloudflareApiClient
 * when BuildConfig.USE_CLOUDFLARE_BACKEND (or test overrides) enables the Workers API.
 */
object CloudflareBackendProvider {
    private val configRef = AtomicReference<CloudflareBackendConfig?>(null)
    private val clientRef = AtomicReference<CloudflareApiClient?>(null)

    fun currentConfig(): CloudflareBackendConfig {
        return configRef.get() ?: CloudflareBackendConfig.fromBuildConfig().also {
            configRef.compareAndSet(null, it)
        }
    }

    fun isCloudflareEnabled(): Boolean = currentConfig().useCloudflareBackend

    fun getOrCreateClient(): CloudflareApiClient {
        val cfg = currentConfig()
        if (cfg.useCloudflareBackend) {
            // Fail fast with an explicit configuration error if release URL is missing or non-HTTPS.
            cfg.validatedBaseUrl()
        }
        return clientRef.get() ?: CloudflareApiClient(cfg).also { created ->
            clientRef.compareAndSet(null, created)
        }
    }

    fun configureForTesting(config: CloudflareBackendConfig, client: CloudflareApiClient? = null) {
        configRef.set(config)
        clientRef.set(client ?: CloudflareApiClient(config))
    }

    fun reset() {
        configRef.set(null)
        clientRef.set(null)
    }
}
