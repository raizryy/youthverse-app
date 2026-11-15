package com.aistudio.youthverse.rvzkmq.data.repository

import android.content.Context
import com.aistudio.youthverse.rvzkmq.R
import com.aistudio.youthverse.rvzkmq.data.OperationType
import com.aistudio.youthverse.rvzkmq.data.handleFirestoreError
import com.aistudio.youthverse.rvzkmq.data.model.AppSettings
import com.aistudio.youthverse.rvzkmq.data.model.ChapterItem
import com.aistudio.youthverse.rvzkmq.data.model.CoinPackage
import com.aistudio.youthverse.rvzkmq.data.model.CoinTransaction
import com.aistudio.youthverse.rvzkmq.data.model.ContentItem
import com.aistudio.youthverse.rvzkmq.data.model.PaymentOrder
import com.aistudio.youthverse.rvzkmq.data.model.UserProfile
import com.aistudio.youthverse.rvzkmq.data.role.AdminConstants
import com.google.firebase.firestore.FirebaseFirestore
import com.google.firebase.firestore.Query
import com.google.firebase.functions.FirebaseFunctions
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.tasks.await

class AdminRepository(
    private val db: FirebaseFirestore,
    private val functions: FirebaseFunctions = FirebaseFunctions.getInstance(AdminConstants.FUNCTIONS_REGION)
) {
    constructor(context: Context) : this(
        db = FirebaseFirestore.getInstance(
            context.applicationContext.getString(R.string.firestore_database_id)
        )
    )

    fun observeAllUsersForAdmin(): Flow<List<UserProfile>> = callbackFlow {
        val registration = db.collection("users")
            .addSnapshotListener { snapshot, error ->
                if (error != null) {
                    handleFirestoreError(error, OperationType.LIST, "users")
                    close(error)
                    return@addSnapshotListener
                }
                val users = (snapshot?.toObjects(UserProfile::class.java) ?: emptyList())
                    .sortedByDescending { it.createdAt?.seconds ?: 0L }
                trySend(users)
            }
        awaitClose { registration.remove() }
    }

    fun observeAllOrdersForAdmin(): Flow<List<PaymentOrder>> = callbackFlow {
        val registration = db.collection("orders")
            .orderBy("createdAt", Query.Direction.DESCENDING)
            .addSnapshotListener { snapshot, error ->
                if (error != null) {
                    handleFirestoreError(error, OperationType.LIST, "orders")
                    close(error)
                    return@addSnapshotListener
                }
                trySend(snapshot?.toObjects(PaymentOrder::class.java) ?: emptyList())
            }
        awaitClose { registration.remove() }
    }

    fun observeAllTransactionsForAdmin(): Flow<List<CoinTransaction>> = callbackFlow {
        val registration = db.collection("transactions")
            .orderBy("createdAt", Query.Direction.DESCENDING)
            .limit(200)
            .addSnapshotListener { snapshot, error ->
                if (error != null) {
                    handleFirestoreError(error, OperationType.LIST, "transactions")
                    close(error)
                    return@addSnapshotListener
                }
                trySend(snapshot?.toObjects(CoinTransaction::class.java) ?: emptyList())
            }
        awaitClose { registration.remove() }
    }

    fun observeAllCoinPackagesForAdmin(): Flow<List<CoinPackage>> = callbackFlow {
        val registration = db.collection("coinPackages")
            .addSnapshotListener { snapshot, error ->
                if (error != null) {
                    handleFirestoreError(error, OperationType.LIST, "coinPackages")
                    close(error)
                    return@addSnapshotListener
                }
                val packages = (snapshot?.toObjects(CoinPackage::class.java) ?: emptyList())
                    .sortedWith(compareBy<CoinPackage> { it.sortOrder }.thenBy { it.priceMmk })
                trySend(packages)
            }
        awaitClose { registration.remove() }
    }

    fun observeAllChaptersSummaryForAdmin(): Flow<List<ChapterItem>> = callbackFlow {
        val registration = db.collectionGroup("chapters")
            .addSnapshotListener { snapshot, error ->
                if (error != null) {
                    handleFirestoreError(error, OperationType.LIST, "collectionGroup/chapters")
                    trySend(emptyList())
                    return@addSnapshotListener
                }
                trySend(snapshot?.toObjects(ChapterItem::class.java) ?: emptyList())
            }
        awaitClose { registration.remove() }
    }

    fun observeAppSettingsForAdmin(): Flow<AppSettings> = callbackFlow {
        val docRef = db.collection("appSettings").document("config")
        val registration = docRef.addSnapshotListener { snapshot, error ->
            if (error != null) {
                handleFirestoreError(error, OperationType.GET, docRef.path)
                trySend(AppSettings())
                return@addSnapshotListener
            }
            trySend(snapshot?.toObject(AppSettings::class.java) ?: AppSettings())
        }
        awaitClose { registration.remove() }
    }

    suspend fun updateAdminRole(targetUid: String, makeAdmin: Boolean): Result<Unit> = callAdminFunction(
        name = if (makeAdmin) "updateAdminRole" else "revokeAdminRole",
        payload = mapOf("targetUid" to targetUid, "admin" to makeAdmin)
    )

    suspend fun revokeAdminRole(targetUid: String): Result<Unit> = callAdminFunction(
        name = "revokeAdminRole",
        payload = mapOf("targetUid" to targetUid)
    )

    suspend fun updateUserAccountStatus(targetUid: String, status: String): Result<Unit> = callAdminFunction(
        name = "updateUserAccountStatus",
        payload = mapOf("targetUid" to targetUid, "status" to status)
    )

    suspend fun updateUserCoins(targetUid: String, deltaCoins: Int, reason: String): Result<Long> {
        return try {
            val result = functions.getHttpsCallable("updateUserCoins")
                .call(mapOf("targetUid" to targetUid, "deltaCoins" to deltaCoins, "reason" to reason))
                .await()
            val data = result.data as? Map<*, *>
            val balanceAfter = (data?.get("balanceAfter") as? Number)?.toLong() ?: 0L
            Result.success(balanceAfter)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    suspend fun approvePaymentOrder(orderId: String, reviewNote: String = ""): Result<Unit> = callAdminFunction(
        name = "approvePaymentOrder",
        payload = mapOf("orderId" to orderId, "reviewNote" to reviewNote)
    )

    suspend fun rejectPaymentOrder(orderId: String, reviewNote: String): Result<Unit> = callAdminFunction(
        name = "rejectPaymentOrder",
        payload = mapOf("orderId" to orderId, "reviewNote" to reviewNote)
    )

    suspend fun upsertCoinPackage(pkg: CoinPackage): Result<String> {
        return try {
            val payload = hashMapOf<String, Any>(
                "name" to pkg.name,
                "coins" to pkg.coins,
                "bonusCoins" to pkg.bonusCoins,
                "priceMmk" to pkg.priceMmk,
                "active" to pkg.active,
                "sortOrder" to pkg.sortOrder
            )
            if (pkg.id.isNotBlank()) payload["packageId"] = pkg.id
            val result = functions.getHttpsCallable("upsertCoinPackage").call(payload).await()
            val id = (result.data as? Map<*, *>)?.get("packageId") as? String ?: pkg.id
            Result.success(id)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    suspend fun deleteCoinPackage(packageId: String): Result<Unit> = callAdminFunction(
        name = "deleteCoinPackage",
        payload = mapOf("packageId" to packageId)
    )

    suspend fun updateAppSettings(settings: AppSettings): Result<Unit> = callAdminFunction(
        name = "updateAppSettings",
        payload = hashMapOf(
            "kbzPayAccountName" to settings.kbzPayAccountName,
            "kbzPayPhone" to settings.kbzPayPhone,
            "kbzPayEnabled" to settings.kbzPayEnabled,
            "wavePayAccountName" to settings.wavePayAccountName,
            "wavePayPhone" to settings.wavePayPhone,
            "wavePayEnabled" to settings.wavePayEnabled,
            "paymentContactInfo" to settings.paymentContactInfo,
            "defaultChapterCoinCost" to settings.defaultChapterCoinCost,
            "supportedLanguages" to settings.supportedLanguages,
            "enabledCategories" to settings.enabledCategories,
            "maintenanceMode" to settings.maintenanceMode
        )
    )

    suspend fun createSeries(item: ContentItem): Result<String> {
        return try {
            val result = functions.getHttpsCallable("createSeries").call(seriesToPayload(item)).await()
            val contentId = (result.data as? Map<*, *>)?.get("contentId") as? String
                ?: return Result.failure(IllegalStateException("Missing series ID from server"))
            Result.success(contentId)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    suspend fun updateSeries(item: ContentItem): Result<Unit> {
        if (item.id.isBlank()) return Result.failure(IllegalArgumentException("contentId is required"))
        val payload = seriesToPayload(item).apply { put("contentId", item.id) }
        return callAdminFunction("updateSeries", payload)
    }

    suspend fun deleteSeries(contentId: String): Result<Unit> = callAdminFunction(
        name = "deleteSeries",
        payload = mapOf("contentId" to contentId)
    )

    suspend fun createChapter(chapter: ChapterItem): Result<String> {
        return try {
            val result = functions.getHttpsCallable("createChapter").call(chapterToPayload(chapter)).await()
            val chapterId = (result.data as? Map<*, *>)?.get("chapterId") as? String
                ?: return Result.failure(IllegalStateException("Missing chapter ID from server"))
            Result.success(chapterId)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    suspend fun updateChapter(chapter: ChapterItem): Result<Unit> {
        if (chapter.id.isBlank() || chapter.contentId.isBlank()) {
            return Result.failure(IllegalArgumentException("contentId and chapterId are required"))
        }
        val payload = chapterToPayload(chapter).apply { put("chapterId", chapter.id) }
        return callAdminFunction("updateChapter", payload)
    }

    suspend fun deleteChapter(contentId: String, chapterId: String): Result<Unit> = callAdminFunction(
        name = "deleteChapter",
        payload = mapOf("contentId" to contentId, "chapterId" to chapterId)
    )

    private fun seriesToPayload(item: ContentItem): HashMap<String, Any> = hashMapOf(
        "title" to item.title,
        "alternativeTitle" to item.alternativeTitle,
        "description" to item.description,
        "author" to item.author,
        "translator" to item.translator,
        "coverUrl" to item.coverUrl,
        "thumbnailUrl" to item.thumbnailUrl,
        "contentType" to item.contentType,
        "genres" to item.genres,
        "language" to item.language,
        "status" to item.status,
        "visibility" to item.visibility,
        "published" to item.published,
        "isPremium" to item.isPremium,
        "defaultCoinCost" to item.defaultCoinCost
    )

    private fun chapterToPayload(chapter: ChapterItem): HashMap<String, Any> = hashMapOf(
        "contentId" to chapter.contentId,
        "chapterNumber" to chapter.chapterNumber,
        "title" to chapter.title,
        "contentType" to chapter.contentType,
        "textContent" to chapter.textContent,
        "imageUrls" to chapter.imageUrls,
        "published" to chapter.published,
        "isPremium" to chapter.isPremium,
        "coinCost" to chapter.coinCost
    )

    private suspend fun callAdminFunction(name: String, payload: Map<String, Any>): Result<Unit> {
        return try {
            functions.getHttpsCallable(name).call(payload).await()
            Result.success(Unit)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Result.failure(e)
        }
    }
}
