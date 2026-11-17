package com.aistudio.youthverse.rvzkmq.data.remote

import android.content.Context
import android.net.Uri
import android.util.Log
import com.aistudio.youthverse.rvzkmq.data.remote.cloudflare.CloudflareApiClient
import com.aistudio.youthverse.rvzkmq.data.remote.cloudflare.CloudflareBackendProvider
import com.aistudio.youthverse.rvzkmq.data.remote.cloudflare.CloudinaryUploadSignatureRequest
import com.aistudio.youthverse.rvzkmq.data.remote.cloudflare.PaymentReceiptSignatureRequest
import com.google.firebase.Firebase
import com.google.firebase.auth.auth
import com.google.firebase.functions.functions
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.tasks.await
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.MultipartBody
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.util.concurrent.TimeUnit

data class SignedCloudinaryUploadParams(
    val cloudName: String,
    val apiKey: String,
    val timestamp: Long,
    val expiresAt: Long? = null,
    val folder: String,
    val resourceType: String = "image",
    val publicId: String,
    val signature: String
)

/** Signed Cloudinary uploads; signing credentials stay strictly on the server. */
class CloudinaryService(
    private val clientProvider: () -> CloudflareApiClient = { CloudflareBackendProvider.getOrCreateClient() },
    private val useCloudflareBackend: () -> Boolean = { CloudflareBackendProvider.isCloudflareEnabled() },
    private val uploadHttpClient: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(30, TimeUnit.SECONDS)
        .writeTimeout(60, TimeUnit.SECONDS)
        .readTimeout(60, TimeUnit.SECONDS)
        .build()
) {

    suspend fun requestCatalogUploadSignature(folder: String): Result<SignedCloudinaryUploadParams> {
        if (folder !in setOf("youthverse/covers", "youthverse/chapters")) {
            return Result.failure(IllegalArgumentException("Invalid upload folder"))
        }
        return if (useCloudflareBackend()) {
            clientProvider().createCloudinaryUploadSignature(
                CloudinaryUploadSignatureRequest(folder = folder, resourceType = "image")
            ).toKotlinResult().mapCatching { dto ->
                SignedCloudinaryUploadParams(
                    cloudName = dto.cloudName ?: throw IllegalStateException("Missing cloud name"),
                    apiKey = dto.apiKey ?: throw IllegalStateException("Missing API key"),
                    timestamp = dto.timestamp ?: throw IllegalStateException("Missing timestamp"),
                    expiresAt = dto.expiresAt,
                    folder = dto.folder ?: throw IllegalStateException("Missing folder"),
                    resourceType = dto.resourceType ?: "image",
                    publicId = dto.publicId ?: throw IllegalStateException("Missing public ID"),
                    signature = dto.signature ?: throw IllegalStateException("Missing signature")
                )
            }
        } else {
            try {
                val signed = Firebase.functions("us-central1")
                    .getHttpsCallable("createCloudinaryUploadSignature")
                    .call(mapOf("folder" to folder))
                    .await().data as? Map<*, *>
                    ?: return Result.failure(IllegalStateException("Invalid upload authorization response"))
                parseLegacyMap(signed)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                Result.failure(e)
            }
        }
    }

    suspend fun requestPaymentReceiptSignature(): Result<SignedCloudinaryUploadParams> {
        return if (useCloudflareBackend()) {
            clientProvider().createPaymentReceiptSignature(
                PaymentReceiptSignatureRequest(folder = "youthverse/payments", resourceType = "image")
            ).toKotlinResult().mapCatching { dto ->
                SignedCloudinaryUploadParams(
                    cloudName = dto.cloudName ?: throw IllegalStateException("Missing cloud name"),
                    apiKey = dto.apiKey ?: throw IllegalStateException("Missing API key"),
                    timestamp = dto.timestamp ?: throw IllegalStateException("Missing timestamp"),
                    expiresAt = dto.expiresAt,
                    folder = dto.folder ?: throw IllegalStateException("Missing folder"),
                    resourceType = dto.resourceType ?: "image",
                    publicId = dto.publicId ?: throw IllegalStateException("Missing public ID"),
                    signature = dto.signature ?: throw IllegalStateException("Missing signature")
                )
            }
        } else {
            try {
                val signed = Firebase.functions("us-central1")
                    .getHttpsCallable("createPaymentReceiptUploadSignature")
                    .call()
                    .await().data as? Map<*, *>
                    ?: return Result.failure(IllegalStateException("Invalid upload authorization response"))
                parseLegacyMap(signed)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                Result.failure(e)
            }
        }
    }

    suspend fun uploadImage(context: Context, imageUri: Uri, folder: String = "youthverse/covers"): Result<String> {
        val user = Firebase.auth.currentUser
            ?: return Result.failure(IllegalStateException("Sign in as an authorized administrator to upload media"))
        return try {
            val token = user.getIdToken(true).await()
            if (token.claims["admin"] != true) return Result.failure(SecurityException("Administrator permission is required"))
            if (folder !in setOf("youthverse/covers", "youthverse/chapters")) {
                return Result.failure(IllegalArgumentException("Invalid upload folder"))
            }
            val signed = requestCatalogUploadSignature(folder).getOrElse { return Result.failure(it) }
            performSignedUpload(context, imageUri, folder, signed)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Log.e("CloudinaryService", "Signed upload failed: ${e::class.simpleName}")
            Result.failure(e)
        }
    }

    suspend fun uploadPaymentReceipt(context: Context, imageUri: Uri): Result<String> {
        Firebase.auth.currentUser
            ?: return Result.failure(IllegalStateException("Sign in is required to upload a payment receipt"))
        return try {
            val signed = requestPaymentReceiptSignature().getOrElse { return Result.failure(it) }
            performSignedUpload(context, imageUri, "youthverse/payments", signed)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Log.e("CloudinaryService", "Receipt upload failed: ${e::class.simpleName}")
            Result.failure(e)
        }
    }

    private fun parseLegacyMap(signed: Map<*, *>): Result<SignedCloudinaryUploadParams> {
        val cloudName = signed["cloudName"] as? String ?: return Result.failure(IllegalStateException("Missing cloud name"))
        val apiKey = signed["apiKey"] as? String ?: return Result.failure(IllegalStateException("Missing API key"))
        val timestamp = (signed["timestamp"] as? Number)?.toLong() ?: return Result.failure(IllegalStateException("Missing timestamp"))
        val signedFolder = signed["folder"] as? String ?: return Result.failure(IllegalStateException("Missing folder"))
        val publicId = signed["publicId"] as? String ?: return Result.failure(IllegalStateException("Missing public ID"))
        val signature = signed["signature"] as? String ?: return Result.failure(IllegalStateException("Missing signature"))
        val expiresAt = (signed["expiresAt"] as? Number)?.toLong()
        return Result.success(
            SignedCloudinaryUploadParams(
                cloudName = cloudName,
                apiKey = apiKey,
                timestamp = timestamp,
                expiresAt = expiresAt,
                folder = signedFolder,
                resourceType = (signed["resourceType"] as? String) ?: "image",
                publicId = publicId,
                signature = signature
            )
        )
    }

    private suspend fun performSignedUpload(
        context: Context,
        imageUri: Uri,
        expectedFolder: String,
        signed: SignedCloudinaryUploadParams
    ): Result<String> {
        if (signed.cloudName != EXPECTED_CLOUD_NAME || signed.folder != expectedFolder) {
            return Result.failure(SecurityException("Upload authorization mismatch"))
        }
        if (signed.expiresAt != null && (System.currentTimeMillis() / 1000L) > signed.expiresAt) {
            return Result.failure(IllegalStateException("Upload authorization has expired. Please retry."))
        }

        val (mime, bytes) = withContext(Dispatchers.IO) {
            val resolver = context.contentResolver
            val detectedMime = resolver.getType(imageUri)
                ?: throw IllegalArgumentException("Unable to determine image type")
            require(detectedMime in setOf("image/jpeg", "image/png", "image/webp")) {
                "Only JPEG, PNG and WebP are supported"
            }
            val stream = resolver.openInputStream(imageUri)
                ?: throw IllegalArgumentException("Cannot open image")
            val imageBytes = stream.use { input ->
                val output = java.io.ByteArrayOutputStream()
                val buffer = ByteArray(8192)
                var totalBytes = 0
                while (true) {
                    val count = input.read(buffer)
                    if (count < 0) break
                    totalBytes += count
                    require(totalBytes <= 10 * 1024 * 1024) { "Image exceeds 10 MB" }
                    output.write(buffer, 0, count)
                }
                output.toByteArray()
            }
            detectedMime to imageBytes
        }

        return withContext(Dispatchers.IO) {
            val ext = when (mime) {
                "image/png" -> "png"
                "image/webp" -> "webp"
                else -> "jpg"
            }
            val body = MultipartBody.Builder().setType(MultipartBody.FORM)
                .addFormDataPart("api_key", signed.apiKey)
                .addFormDataPart("timestamp", signed.timestamp.toString())
                .addFormDataPart("folder", signed.folder)
                .addFormDataPart("public_id", signed.publicId)
                .addFormDataPart("signature", signed.signature)
                .addFormDataPart("file", "${signed.publicId}.$ext", bytes.toRequestBody(mime.toMediaTypeOrNull()))
                .build()
            val request = Request.Builder()
                .url("https://api.cloudinary.com/v1_1/${signed.cloudName}/image/upload")
                .post(body)
                .build()
            uploadHttpClient.newCall(request).execute().use { response ->
                val text = response.body?.string().orEmpty()
                if (!response.isSuccessful) {
                    Log.e("CloudinaryService", "Signed upload failed: HTTP ${response.code}")
                    return@withContext Result.failure(IllegalStateException("Cloudinary upload failed (${response.code})"))
                }
                val url = JSONObject(text).optString("secure_url")
                if (url.startsWith("https://res.cloudinary.com/${signed.cloudName}/")) Result.success(url)
                else Result.failure(IllegalStateException("Unexpected Cloudinary media URL"))
            }
        }
    }

    private companion object {
        const val EXPECTED_CLOUD_NAME = "do95w9n91"
    }
}
