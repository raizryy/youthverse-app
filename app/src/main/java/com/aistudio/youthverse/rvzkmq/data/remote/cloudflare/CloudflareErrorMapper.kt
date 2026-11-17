package com.aistudio.youthverse.rvzkmq.data.remote.cloudflare

import com.squareup.moshi.JsonClass
import com.squareup.moshi.Moshi
import com.squareup.moshi.kotlin.reflect.KotlinJsonAdapterFactory
import java.io.IOException
import java.io.InterruptedIOException
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import kotlinx.coroutines.CancellationException

@JsonClass(generateAdapter = false)
data class ErrorDetailDto(
    val code: String? = null,
    val message: String? = null
)

@JsonClass(generateAdapter = false)
data class ErrorEnvelopeDto(
    val error: ErrorDetailDto? = null,
    val deleted: Boolean? = null,
    val completed: Boolean? = null,
    val status: String? = null,
    val retryable: Boolean? = null,
    val contentId: String? = null,
    val jobId: String? = null,
    val stage: String? = null,
    val cursor: String? = null,
    val deletedCounts: DeletedCountsDto? = null,
    val totalDeletedCount: Long? = null
)

object CloudflareErrorMapper {
    private val moshi: Moshi = Moshi.Builder()
        .addLast(KotlinJsonAdapterFactory())
        .build()

    private val envelopeAdapter = moshi.adapter(ErrorEnvelopeDto::class.java)

    fun fromHttpError(httpStatus: Int, rawErrorBody: String?): CloudflareApiException {
        val parsed = rawErrorBody
            ?.takeIf { it.isNotBlank() }
            ?.let { runCatching { envelopeAdapter.fromJson(it) }.getOrNull() }

        val serverCode = parsed?.error?.code?.trim()?.lowercase()?.takeIf { it.isNotEmpty() }
            ?: defaultCodeForStatus(httpStatus)
        val serverMessage = parsed?.error?.message?.trim()?.takeIf { it.isNotEmpty() && it.length < 240 }
        val checkpoint = if (
            parsed != null &&
            (!parsed.jobId.isNullOrBlank() || !parsed.status.isNullOrBlank() || !parsed.cursor.isNullOrBlank())
        ) {
            CascadeDeletionCheckpoint(
                contentId = parsed.contentId,
                jobId = parsed.jobId,
                status = parsed.status,
                stage = parsed.stage,
                cursor = parsed.cursor,
                retryable = parsed.retryable == true,
                deletedCounts = parsed.deletedCounts,
                totalDeletedCount = parsed.totalDeletedCount ?: 0L
            )
        } else {
            null
        }

        val retryable = parsed?.retryable == true ||
            httpStatus == 409 ||
            httpStatus == 429 ||
            httpStatus == 503 ||
            serverCode in setOf("unavailable", "resource-exhausted")

        val ambiguous = httpStatus >= 500 || httpStatus == 408

        return CloudflareApiException(
            httpStatus = httpStatus,
            code = serverCode,
            message = mapUserFriendlyMessage(httpStatus, serverCode, serverMessage),
            isRetryable = retryable,
            isAmbiguousNetworkError = ambiguous,
            cascadeCheckpoint = checkpoint
        )
    }

    fun fromThrowable(error: Throwable): CloudflareApiException {
        if (error is CancellationException) throw error
        if (error is CloudflareApiException) return error
        if (error is CloudflareMissingAuthException) {
            return CloudflareApiException(
                httpStatus = 401,
                code = "unauthenticated",
                message = error.message ?: "Sign in is required.",
                isRetryable = false,
                isAmbiguousNetworkError = false,
                cause = error
            )
        }
        if (error is CloudflareAppCheckUnavailableException) {
            return CloudflareApiException(
                httpStatus = 401,
                code = "unauthenticated",
                message = error.message ?: "App verification failed. Please retry.",
                isRetryable = true,
                isAmbiguousNetworkError = false,
                cause = error
            )
        }

        return when (error) {
            is SocketTimeoutException,
            is InterruptedIOException -> CloudflareApiException(
                httpStatus = 504,
                code = "deadline-exceeded",
                message = "Server request timed out. Please verify status or try again.",
                isRetryable = true,
                isAmbiguousNetworkError = true,
                cause = error
            )
            is UnknownHostException -> CloudflareApiException(
                httpStatus = 503,
                code = "unavailable",
                message = "Unable to reach YouthVerse server. Check your internet connection.",
                isRetryable = true,
                isAmbiguousNetworkError = false,
                cause = error
            )
            is IOException -> CloudflareApiException(
                httpStatus = 503,
                code = "unavailable",
                message = "Network connection failed. Please check your connection and try again.",
                isRetryable = true,
                isAmbiguousNetworkError = true,
                cause = error
            )
            is IllegalStateException -> CloudflareApiException(
                httpStatus = 412,
                code = "failed-precondition",
                message = error.message?.takeIf { it.isNotBlank() && it.length < 220 }
                    ?: "Operation cannot be completed in the current state.",
                cause = error
            )
            else -> CloudflareApiException(
                httpStatus = 500,
                code = "internal",
                message = error.localizedMessage?.takeIf { it.isNotBlank() && it.length < 200 }
                    ?: "Unexpected error communicating with the server.",
                cause = error
            )
        }
    }

    private fun defaultCodeForStatus(status: Int): String = when (status) {
        400 -> "invalid-argument"
        401 -> "unauthenticated"
        403 -> "permission-denied"
        404 -> "not-found"
        409 -> "already-exists"
        412 -> "failed-precondition"
        429 -> "resource-exhausted"
        503 -> "unavailable"
        else -> "internal"
    }

    private fun mapUserFriendlyMessage(
        httpStatus: Int,
        code: String,
        serverMessage: String?
    ): String = when (httpStatus) {
        400 -> serverMessage ?: "Please check your input and try again."
        401 -> serverMessage ?: "Session authentication required or expired. Please sign in again."
        403 -> serverMessage ?: "You do not have permission to perform this action."
        404 -> serverMessage ?: "Requested resource was not found."
        409 -> serverMessage ?: "A conflicting operation or resource already exists."
        412 -> serverMessage ?: "Operation preconditions were not met."
        429 -> serverMessage ?: "Too many requests. Please wait a moment and try again."
        503 -> serverMessage ?: "Service is temporarily unavailable. Please try again."
        else -> when (code) {
            "unauthenticated" -> serverMessage ?: "Sign in is required."
            "permission-denied" -> serverMessage ?: "Access denied."
            "not-found" -> serverMessage ?: "Not found."
            "already-exists" -> serverMessage ?: "Already exists."
            "failed-precondition" -> serverMessage ?: "Precondition failed."
            "resource-exhausted" -> serverMessage ?: "Too many requests. Please wait."
            "unavailable" -> serverMessage ?: "Service temporarily unavailable."
            else -> serverMessage ?: "Server error ($httpStatus). Please try again."
        }
    }
}
