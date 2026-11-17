package com.aistudio.youthverse.rvzkmq.data.remote.cloudflare

import com.squareup.moshi.JsonClass

// Marker empty request body for POST endpoints that take no inputs.
@JsonClass(generateAdapter = false)
class EmptyRequest

@JsonClass(generateAdapter = false)
data class HealthResponse(
    val ok: Boolean = false,
    val service: String? = null,
    val runtime: String? = null,
    val projectId: String? = null,
    val firebasePlan: String? = null
)

// ==================== Auth & Username Identity ====================

@JsonClass(generateAdapter = false)
data class RegisterWithUsernameRequest(
    val username: String,
    val email: String,
    val password: String,
    val preferredLanguage: String
)

@JsonClass(generateAdapter = false)
data class RegisterWithUsernameResponse(
    val created: Boolean = false,
    val uid: String? = null,
    val username: String? = null,
    val customToken: String? = null
)

@JsonClass(generateAdapter = false)
data class SignInWithUsernameRequest(
    val username: String,
    val password: String
)

@JsonClass(generateAdapter = false)
data class SignInWithUsernameResponse(
    val customToken: String? = null,
    val username: String? = null
)

@JsonClass(generateAdapter = false)
data class ClaimUsernameRequest(
    val username: String
)

@JsonClass(generateAdapter = false)
data class ClaimUsernameResponse(
    val claimed: Boolean = false,
    val username: String? = null,
    val usernameLower: String? = null
)

@JsonClass(generateAdapter = false)
data class ResetPasswordByUsernameRequest(
    val username: String
)

@JsonClass(generateAdapter = false)
data class ResetPasswordByUsernameResponse(
    val accepted: Boolean = false
)

// ==================== Admin Identity & Account Status ====================

@JsonClass(generateAdapter = false)
data class BootstrapInitialAdminResponse(
    val bootstrapped: Boolean = false,
    val uid: String? = null,
    val username: String? = null,
    val email: String? = null,
    val admin: Boolean = false,
    val role: String? = null
)

@JsonClass(generateAdapter = false)
data class VerifyAdminAccessResponse(
    val authorized: Boolean = false,
    val uid: String? = null,
    val username: String? = null,
    val admin: Boolean = false,
    val role: String? = null,
    val isInitialAdmin: Boolean = false
)

@JsonClass(generateAdapter = false)
data class UpdateAdminRoleRequest(
    val targetUid: String,
    val admin: Boolean
)

@JsonClass(generateAdapter = false)
data class RevokeAdminRoleRequest(
    val targetUid: String
)

@JsonClass(generateAdapter = false)
data class AdminRoleMutationResponse(
    val revoked: Boolean = false,
    val targetUid: String? = null,
    val admin: Boolean = false,
    val role: String? = null
)

@JsonClass(generateAdapter = false)
data class UpdateUserStatusRequest(
    val targetUid: String,
    val status: String
)

@JsonClass(generateAdapter = false)
data class UpdateUserStatusResponse(
    val updated: Boolean = false,
    val targetUid: String? = null,
    val accountStatus: String? = null
)

// ==================== Cloudinary Signing ====================

@JsonClass(generateAdapter = false)
data class CloudinaryUploadSignatureRequest(
    val folder: String,
    val resourceType: String = "image",
    val timestamp: Long? = null,
    val publicId: String? = null
)

@JsonClass(generateAdapter = false)
data class PaymentReceiptSignatureRequest(
    val folder: String? = null,
    val resourceType: String = "image",
    val timestamp: Long? = null,
    val publicId: String? = null
)

@JsonClass(generateAdapter = false)
data class CloudinarySignatureResponse(
    val cloudName: String? = null,
    val apiKey: String? = null,
    val timestamp: Long? = null,
    val expiresAt: Long? = null,
    val folder: String? = null,
    val resourceType: String? = null,
    val publicId: String? = null,
    val signature: String? = null
)

// ==================== Catalog Series & Chapters ====================

@JsonClass(generateAdapter = false)
data class SeriesUpsertRequest(
    val contentId: String? = null,
    val title: String,
    val alternativeTitle: String,
    val description: String,
    val author: String,
    val translator: String,
    val coverUrl: String,
    val thumbnailUrl: String,
    val contentType: String,
    val genres: List<String>,
    val language: String,
    val status: String,
    val visibility: Boolean,
    val published: Boolean,
    val isPremium: Boolean,
    val defaultCoinCost: Long
)

@JsonClass(generateAdapter = false)
data class SeriesMutationResponse(
    val created: Boolean = false,
    val updated: Boolean = false,
    val deleted: Boolean = false,
    val contentId: String? = null,
    val deletedRefsCount: Long = 0L
)

@JsonClass(generateAdapter = false)
data class DeleteSeriesRequest(
    val contentId: String
)

@JsonClass(generateAdapter = false)
data class ChapterUpsertRequest(
    val contentId: String,
    val chapterId: String? = null,
    val chapterNumber: Double,
    val title: String,
    val contentType: String,
    val textContent: String,
    val imageUrls: List<String>,
    val published: Boolean,
    val isPremium: Boolean,
    val coinCost: Long
)

@JsonClass(generateAdapter = false)
data class ChapterDeleteRequest(
    val contentId: String,
    val chapterId: String
)

@JsonClass(generateAdapter = false)
data class ChapterMutationResponse(
    val created: Boolean = false,
    val updated: Boolean = false,
    val deleted: Boolean = false,
    val contentId: String? = null,
    val chapterId: String? = null
)

// ==================== Coins, Payments & Chapter Unlocking ====================

@JsonClass(generateAdapter = false)
data class PaymentOrderActionRequest(
    val orderId: String,
    val reviewNote: String
)

@JsonClass(generateAdapter = false)
data class ApprovePaymentOrderResponse(
    val approved: Boolean = false,
    val orderId: String? = null,
    val userId: String? = null,
    val packageId: String? = null,
    val amountMmk: Long = 0L,
    val coinsGranted: Long = 0L,
    val balanceBefore: Long = 0L,
    val balanceAfter: Long = 0L
)

@JsonClass(generateAdapter = false)
data class RejectPaymentOrderResponse(
    val rejected: Boolean = false,
    val orderId: String? = null,
    val userId: String? = null,
    val reviewNote: String? = null
)

@JsonClass(generateAdapter = false)
data class UpdateUserCoinsRequest(
    val targetUid: String,
    val idempotencyKey: String,
    val deltaCoins: Int,
    val reason: String
)

@JsonClass(generateAdapter = false)
data class UpdateUserCoinsResponse(
    val updated: Boolean = false,
    val idempotentReplay: Boolean = false,
    val transactionId: String? = null,
    val idempotencyKey: String? = null,
    val targetUid: String? = null,
    val deltaCoins: Int = 0,
    val balanceBefore: Long = 0L,
    val balanceAfter: Long = 0L
)

@JsonClass(generateAdapter = false)
data class UnlockChapterRequest(
    val contentId: String,
    val chapterId: String
)

@JsonClass(generateAdapter = false)
data class UnlockChapterResponse(
    val unlocked: Boolean = false,
    val alreadyUnlocked: Boolean = false,
    val isFree: Boolean = false,
    val contentId: String? = null,
    val chapterId: String? = null,
    val coinCost: Long = 0L,
    val balanceAfter: Long = 0L,
    val contentType: String? = null,
    val textContent: String? = null,
    val imageUrls: List<String>? = null
)

// ==================== App Settings & Coin Packages ====================

@JsonClass(generateAdapter = false)
data class UpdateAppSettingsRequest(
    val appName: String? = null,
    val appDescription: String? = null,
    val kbzPayAccountName: String? = null,
    val kbzPayPhone: String? = null,
    val kbzPayEnabled: Boolean? = null,
    val wavePayAccountName: String? = null,
    val wavePayPhone: String? = null,
    val wavePayEnabled: Boolean? = null,
    val paymentContactInfo: String? = null,
    val defaultChapterCoinCost: Long? = null,
    val supportedLanguages: List<String>? = null,
    val enabledCategories: List<String>? = null,
    val maintenanceMode: Boolean? = null,
    val maintenanceMessage: String? = null,
    val minSupportedAppVersion: String? = null,
    val minSupportedVersionCode: Long? = null,
    val coinPurchaseEnabled: Boolean? = null,
    val coinDisplayLabel: String? = null,
    val maxPagesPerChapterRead: Int? = null
)

@JsonClass(generateAdapter = false)
data class UpdateAppSettingsResponse(
    val updated: Boolean = false,
    val documentPath: String? = null,
    val updatedFields: List<String> = emptyList()
)

@JsonClass(generateAdapter = false)
data class UpsertCoinPackageRequest(
    val packageId: String? = null,
    val mode: String? = null,
    val createOnly: Boolean? = null,
    val name: String,
    val coins: Long,
    val bonusCoins: Long,
    val priceMmk: Long,
    val active: Boolean,
    val sortOrder: Long
)

@JsonClass(generateAdapter = false)
data class UpsertCoinPackageResponse(
    val saved: Boolean = false,
    val created: Boolean = false,
    val updated: Boolean = false,
    val packageId: String? = null,
    val name: String? = null,
    val coins: Long = 0L,
    val bonusCoins: Long = 0L,
    val priceMmk: Long = 0L,
    val active: Boolean = true,
    val sortOrder: Long = 0L,
    val packageVersion: Long = 1L,
    val pendingOrdersRetained: Long = 0L
)

@JsonClass(generateAdapter = false)
data class DeleteCoinPackageRequest(
    val packageId: String,
    val deactivateOnly: Boolean? = null
)

@JsonClass(generateAdapter = false)
data class DeleteCoinPackageResponse(
    val deleted: Boolean = false,
    val softDeleted: Boolean = false,
    val deactivated: Boolean = false,
    val packageId: String? = null,
    val historicalOrdersPreserved: Long = 0L
)

// ==================== Resumable Content Cascade Deletion ====================

@JsonClass(generateAdapter = false)
data class DeleteContentCascadeRequest(
    val contentId: String,
    val jobId: String? = null,
    val cursor: String? = null,
    val chunkSize: Int? = null,
    val maxDocuments: Int? = null
)

@JsonClass(generateAdapter = false)
data class DeletedCountsDto(
    val comments: Long = 0L,
    val reviews: Long = 0L,
    val library: Long = 0L,
    val history: Long = 0L,
    val unlockedChapters: Long = 0L,
    val chapterBodies: Long = 0L,
    val chapters: Long = 0L,
    val parent: Long = 0L
)

@JsonClass(generateAdapter = false)
data class DeleteContentCascadeResponse(
    val deleted: Boolean = false,
    val completed: Boolean = false,
    val alreadyCompleted: Boolean = false,
    val status: String = "",
    val contentId: String = "",
    val jobId: String? = null,
    val stage: String = "",
    val cursor: String? = null,
    val hasMore: Boolean = false,
    val deletedCounts: DeletedCountsDto = DeletedCountsDto(),
    val totalDeletedCount: Long = 0L,
    val retryable: Boolean = false
)
