package com.aistudio.youthverse.rvzkmq.data.remote.cloudflare

import java.io.IOException

sealed class CloudflareApiResult<out T> {
    data class Success<out T>(val data: T) : CloudflareApiResult<T>()
    data class Failure(val error: CloudflareApiException) : CloudflareApiResult<Nothing>()

    val isSuccess: Boolean get() = this is Success
    val isFailure: Boolean get() = this is Failure

    fun getOrNull(): T? = (this as? Success)?.data
    fun exceptionOrNull(): CloudflareApiException? = (this as? Failure)?.error

    fun toKotlinResult(): Result<T> = when (this) {
        is Success -> Result.success(data)
        is Failure -> Result.failure(error)
    }
}

data class CascadeDeletionCheckpoint(
    val contentId: String? = null,
    val jobId: String? = null,
    val status: String? = null,
    val stage: String? = null,
    val cursor: String? = null,
    val retryable: Boolean = false,
    val deletedCounts: DeletedCountsDto? = null,
    val totalDeletedCount: Long = 0L
)

class CloudflareApiException(
    val httpStatus: Int,
    val code: String,
    override val message: String,
    val isRetryable: Boolean = false,
    val isAmbiguousNetworkError: Boolean = false,
    val cascadeCheckpoint: CascadeDeletionCheckpoint? = null,
    cause: Throwable? = null
) : Exception(message, cause)

class CloudflareConfigurationException(message: String) : IllegalStateException(message)

class CloudflareMissingAuthException(
    message: String = "Sign in is required to perform this action."
) : IOException(message)

class CloudflareAppCheckUnavailableException(
    message: String = "App verification is temporarily unavailable. Please try again."
) : IOException(message)
