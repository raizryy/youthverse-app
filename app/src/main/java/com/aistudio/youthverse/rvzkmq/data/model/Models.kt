package com.aistudio.youthverse.rvzkmq.data.model

import com.google.firebase.Timestamp
import com.google.firebase.firestore.DocumentId
import com.google.firebase.firestore.IgnoreExtraProperties
import com.google.firebase.firestore.PropertyName
import com.google.firebase.firestore.ServerTimestamp

@IgnoreExtraProperties
data class UserProfile(
    @DocumentId val id: String = "",
    val uid: String = "",
    val username: String = "",
    val usernameLower: String = "",
    val displayName: String = "",
    val email: String = "",
    val emailVerified: Boolean = false,
    val photoUrl: String = "",
    val provider: String = "password",
    val role: String = "USER", // "USER" or "ADMIN"
    val preferredLanguage: String = "my", // "my" or "en"
    val coinBalance: Long = 0L,
    val accountStatus: String = "ACTIVE", // "ACTIVE" or "RESTRICTED"
    @ServerTimestamp val createdAt: Timestamp? = null,
    @ServerTimestamp val updatedAt: Timestamp? = null
)

@IgnoreExtraProperties
data class ContentItem(
    @DocumentId val id: String = "",
    val title: String = "",
    val alternativeTitle: String = "",
    val description: String = "",
    val author: String = "",
    val translator: String = "",
    val coverUrl: String = "",
    val thumbnailUrl: String = "",
    val contentType: String = "NOVEL", // "NOVEL", "MANGA", "MANHUA", "MANHWA", "LIGHT_NOVEL"
    val genres: List<String> = emptyList(),
    val language: String = "my",
    val status: String = "ONGOING", // "ONGOING", "COMPLETED"
    val visibility: Boolean = true,
    val published: Boolean = true,
    @get:PropertyName("isPremium") @set:PropertyName("isPremium")
    var isPremium: Boolean = false,
    val defaultCoinCost: Long = 0L,
    val ratingAverage: Double = 0.0,
    val ratingCount: Long = 0L,
    val publishedChapterCount: Long = 0L,
    @ServerTimestamp val createdAt: Timestamp? = null,
    @ServerTimestamp val updatedAt: Timestamp? = null
)

@IgnoreExtraProperties
data class ChapterItem(
    @DocumentId val id: String = "",
    val contentId: String = "",
    val chapterNumber: Double = 1.0,
    val title: String = "",
    val contentType: String = "TEXT", // "TEXT" or "IMAGE"
    val textContent: String = "",
    val imageUrls: List<String> = emptyList(),
    val published: Boolean = true,
    @get:PropertyName("isPremium") @set:PropertyName("isPremium")
    var isPremium: Boolean = false,
    val coinCost: Long = 0L,
    @ServerTimestamp val createdAt: Timestamp? = null,
    @ServerTimestamp val updatedAt: Timestamp? = null
)

@IgnoreExtraProperties
data class ChapterBody(
    @DocumentId val id: String = "",
    val contentId: String = "",
    val chapterId: String = "",
    val textContent: String = "",
    val imageUrls: List<String> = emptyList(),
    @ServerTimestamp val updatedAt: Timestamp? = null
)

@IgnoreExtraProperties
data class LibraryEntry(
    @DocumentId val id: String = "",
    val contentId: String = "",
    val userId: String = "",
    val status: String = "READING", // "READING", "COMPLETED", "WANT_TO_READ", "ON_HOLD"
    @get:PropertyName("isFavorite") @set:PropertyName("isFavorite")
    var isFavorite: Boolean = false,
    @get:PropertyName("isBookmarked") @set:PropertyName("isBookmarked")
    var isBookmarked: Boolean = false,
    val lastReadChapterId: String = "",
    val lastReadChapterNumber: Double = 1.0,
    val progressPercentage: Double = 0.0,
    @ServerTimestamp val createdAt: Timestamp? = null,
    @ServerTimestamp val updatedAt: Timestamp? = null
)

@IgnoreExtraProperties
data class HistoryEntry(
    @DocumentId val id: String = "",
    val contentId: String = "",
    val userId: String = "",
    val chapterId: String = "",
    val chapterNumber: Double = 1.0,
    val chapterTitle: String = "",
    val progressPercentage: Double = 0.0,
    val scrollPosition: Long = 0L,
    val pageIndex: Long = 0L,
    @ServerTimestamp val createdAt: Timestamp? = null,
    @ServerTimestamp val updatedAt: Timestamp? = null
)

@IgnoreExtraProperties
data class Comment(
    @DocumentId val id: String = "",
    val contentId: String = "",
    val chapterId: String = "",
    val userId: String = "",
    val userName: String = "",
    val userPhotoUrl: String = "",
    val text: String = "",
    @ServerTimestamp val createdAt: Timestamp? = null,
    @ServerTimestamp val updatedAt: Timestamp? = null
)

@IgnoreExtraProperties
data class Review(
    @DocumentId val id: String = "",
    val contentId: String = "",
    val userId: String = "",
    val userName: String = "",
    val userPhotoUrl: String = "",
    val rating: Double = 5.0,
    val reviewText: String = "",
    @ServerTimestamp val createdAt: Timestamp? = null,
    @ServerTimestamp val updatedAt: Timestamp? = null
)

@IgnoreExtraProperties
data class CoinPackage(
    @DocumentId val id: String = "",
    val name: String = "",
    val coins: Long = 0L,
    val bonusCoins: Long = 0L,
    val priceMmk: Long = 0L,
    val active: Boolean = true,
    val sortOrder: Long = 0L,
    @ServerTimestamp val updatedAt: Timestamp? = null
)

@IgnoreExtraProperties
data class PaymentOrder(
    @DocumentId val id: String = "",
    val userId: String = "",
    val userEmail: String = "",
    val packageId: String = "",
    val packageName: String = "",
    val coinsGranted: Long = 0L,
    val amountMmk: Long = 0L,
    val paymentMethod: String = "KBZPAY", // "KBZPAY" or "WAVEPAY"
    val referenceId: String = "",
    val receiptImageUrl: String = "",
    val status: String = "PENDING", // "PENDING", "APPROVED", "REJECTED"
    val reviewedBy: String = "",
    val reviewNote: String = "",
    val reviewedAt: Timestamp? = null,
    @ServerTimestamp val createdAt: Timestamp? = null,
    @ServerTimestamp val updatedAt: Timestamp? = null
)

@IgnoreExtraProperties
data class CoinTransaction(
    @DocumentId val id: String = "",
    val userId: String = "",
    val type: String = "", // "PAYMENT_TOPUP", "PAYMENT_REJECTED", "ADMIN_CREDIT", "ADMIN_DEBIT", "CHAPTER_UNLOCK"
    val amountCoins: Long = 0L,
    val balanceBefore: Long = 0L,
    val balanceAfter: Long = 0L,
    val orderId: String = "",
    val contentId: String = "",
    val chapterId: String = "",
    val paymentMethod: String = "",
    val referenceId: String = "",
    val note: String = "",
    val createdBy: String = "",
    @ServerTimestamp val createdAt: Timestamp? = null
)

@IgnoreExtraProperties
data class UnlockedChapter(
    @DocumentId val id: String = "",
    val contentId: String = "",
    val chapterId: String = "",
    val coinCost: Long = 0L,
    @ServerTimestamp val unlockedAt: Timestamp? = null
)

@IgnoreExtraProperties
data class AppSettings(
    @DocumentId val id: String = "config",
    val kbzPayAccountName: String = "",
    val kbzPayPhone: String = "",
    val kbzPayEnabled: Boolean = true,
    val wavePayAccountName: String = "",
    val wavePayPhone: String = "",
    val wavePayEnabled: Boolean = true,
    val paymentContactInfo: String = "",
    val defaultChapterCoinCost: Long = 20L,
    val supportedLanguages: List<String> = listOf("my", "en"),
    val enabledCategories: List<String> = listOf("NOVEL", "MANGA", "MANHWA", "MANHUA", "LIGHT_NOVEL"),
    val maintenanceMode: Boolean = false,
    val updatedBy: String = "",
    @ServerTimestamp val updatedAt: Timestamp? = null
)

@IgnoreExtraProperties
data class AdminAuditLog(
    @DocumentId val id: String = "",
    val action: String = "",
    val actorUid: String = "",
    val targetId: String = "",
    @ServerTimestamp val createdAt: Timestamp? = null
)
