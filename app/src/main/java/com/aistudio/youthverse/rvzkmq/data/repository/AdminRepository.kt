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
import com.aistudio.youthverse.rvzkmq.data.remote.cloudflare.ChapterDeleteRequest
import com.aistudio.youthverse.rvzkmq.data.remote.cloudflare.ChapterUpsertRequest
import com.aistudio.youthverse.rvzkmq.data.remote.cloudflare.CloudflareApiClient
import com.aistudio.youthverse.rvzkmq.data.remote.cloudflare.CloudflareApiException
import com.aistudio.youthverse.rvzkmq.data.remote.cloudflare.CloudflareApiResult
import com.aistudio.youthverse.rvzkmq.data.remote.cloudflare.CloudflareBackendProvider
import com.aistudio.youthverse.rvzkmq.data.remote.cloudflare.DeleteCoinPackageRequest
import com.aistudio.youthverse.rvzkmq.data.remote.cloudflare.DeleteSeriesRequest
import com.aistudio.youthverse.rvzkmq.data.remote.cloudflare.PaymentOrderActionRequest
import com.aistudio.youthverse.rvzkmq.data.remote.cloudflare.RevokeAdminRoleRequest
import com.aistudio.youthverse.rvzkmq.data.remote.cloudflare.SeriesUpsertRequest
import com.aistudio.youthverse.rvzkmq.data.remote.cloudflare.UpdateAdminRoleRequest
import com.aistudio.youthverse.rvzkmq.data.remote.cloudflare.UpdateAppSettingsRequest
import com.aistudio.youthverse.rvzkmq.data.remote.cloudflare.UpdateUserCoinsRequest
import com.aistudio.youthverse.rvzkmq.data.remote.cloudflare.UpdateUserStatusRequest
import com.aistudio.youthverse.rvzkmq.data.remote.cloudflare.UpsertCoinPackageRequest
import com.aistudio.youthverse.rvzkmq.data.role.AdminConstants
import com.google.firebase.firestore.FirebaseFirestore
import com.google.firebase.firestore.Query
import com.google.firebase.functions.FirebaseFunctions
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.tasks.await
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap

class AdminRepository(
    private val db: FirebaseFirestore?,
    private val functionsProvider: () -> FirebaseFunctions,
    private val clientProvider: () -> CloudflareApiClient = { CloudflareBackendProvider.getOrCreateClient() },
    private val useCloudflareBackend: () -> Boolean = { CloudflareBackendProvider.isCloudflareEnabled() }
) {
    constructor(
        db: FirebaseFirestore,
        functions: FirebaseFunctions = FirebaseFunctions.getInstance(AdminConstants.FUNCTIONS_REGION)
    ) : this(
        db = db,
        functionsProvider = { functions }
    )

    constructor(context: Context) : this(
        db = FirebaseFirestore.getInstance(
            context.applicationContext.getString(R.string.firestore_database_id)
        )
    )

    private val inFlightOrderActions = ConcurrentHashMap.newKeySet<String>()

    fun observeAllUsersForAdmin(): Flow<List<UserProfile>> = callbackFlow {
        val firestore = db ?: run {
            trySend(emptyList())
            close()
            return@callbackFlow
        }
        val registration = firestore.collection("users")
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
        val firestore = db ?: run {
            trySend(emptyList())
            close()
            return@callbackFlow
        }
        val registration = firestore.collection("orders")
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
        val firestore = db ?: run {
            trySend(emptyList())
            close()
            return@callbackFlow
        }
        val registration = firestore.collection("transactions")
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
        val firestore = db ?: run {
            trySend(emptyList())
            close()
            return@callbackFlow
        }
        val registration = firestore.collection("coinPackages")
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
        val firestore = db ?: run {
            trySend(emptyList())
            close()
            return@callbackFlow
        }
        val registration = firestore.collectionGroup("chapters")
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
        val firestore = db ?: run {
            trySend(AppSettings())
            close()
            return@callbackFlow
        }
        val docRef = firestore.collection("appSettings").document("config")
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

    suspend fun updateAdminRole(targetUid: String, makeAdmin: Boolean): Result<Unit> {
        if (useCloudflareBackend()) {
            return clientProvider()
                .updateAdminRole(UpdateAdminRoleRequest(targetUid = targetUid.trim(), admin = makeAdmin))
                .toKotlinResult()
                .map { Unit }
        }
        return callAdminFunction(
            name = if (makeAdmin) "updateAdminRole" else "revokeAdminRole",
            payload = mapOf("targetUid" to targetUid, "admin" to makeAdmin)
        )
    }

    suspend fun revokeAdminRole(targetUid: String): Result<Unit> {
        if (useCloudflareBackend()) {
            return clientProvider()
                .revokeAdminRole(RevokeAdminRoleRequest(targetUid = targetUid.trim()))
                .toKotlinResult()
                .map { Unit }
        }
        return callAdminFunction(
            name = "revokeAdminRole",
            payload = mapOf("targetUid" to targetUid)
        )
    }

    suspend fun updateUserAccountStatus(targetUid: String, status: String): Result<Unit> {
        if (useCloudflareBackend()) {
            return clientProvider()
                .updateUserAccountStatus(
                    UpdateUserStatusRequest(
                        targetUid = targetUid.trim(),
                        status = status.trim().uppercase()
                    )
                )
                .toKotlinResult()
                .map { Unit }
        }
        return callAdminFunction(
            name = "updateUserAccountStatus",
            payload = mapOf("targetUid" to targetUid, "status" to status)
        )
    }

    suspend fun updateUserCoins(
        targetUid: String,
        deltaCoins: Int,
        reason: String,
        idempotencyKey: String = newCoinAdjustmentIdempotencyKey()
    ): Result<Long> {
        val cleanUid = targetUid.trim()
        val cleanReason = reason.trim()
        val cleanKey = idempotencyKey.trim()
        if (cleanUid.isEmpty()) {
            return Result.failure(IllegalArgumentException("Target user UID is required."))
        }
        if (deltaCoins == 0) {
            return Result.failure(IllegalArgumentException("Coin adjustment delta must be non-zero."))
        }
        if (cleanReason.isEmpty()) {
            return Result.failure(IllegalArgumentException("Adjustment reason is required."))
        }
        if (!IDEMPOTENCY_KEY_REGEX.matches(cleanKey)) {
            return Result.failure(IllegalArgumentException("A valid idempotency key is required."))
        }

        if (useCloudflareBackend()) {
            return when (
                val res = clientProvider().updateUserCoins(
                    UpdateUserCoinsRequest(
                        targetUid = cleanUid,
                        idempotencyKey = cleanKey,
                        deltaCoins = deltaCoins,
                        reason = cleanReason
                    )
                )
            ) {
                is CloudflareApiResult.Success -> {
                    if (!res.data.updated) {
                        Result.failure(IllegalStateException("Coin adjustment was not applied by the server."))
                    } else {
                        Result.success(res.data.balanceAfter)
                    }
                }
                is CloudflareApiResult.Failure -> Result.failure(res.error)
            }
        }

        return try {
            val result = functionsProvider().getHttpsCallable("updateUserCoins")
                .call(
                    mapOf(
                        "targetUid" to cleanUid,
                        "deltaCoins" to deltaCoins,
                        "reason" to cleanReason,
                        "idempotencyKey" to cleanKey
                    )
                )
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

    suspend fun approvePaymentOrder(orderId: String, reviewNote: String = ""): Result<Unit> {
        val cleanOrderId = orderId.trim()
        if (cleanOrderId.isEmpty()) {
            return Result.failure(IllegalArgumentException("Order ID is required."))
        }
        if (!inFlightOrderActions.add(cleanOrderId)) {
            return Result.failure(IllegalStateException("A payment order action is already in progress for this order."))
        }
        return try {
            if (useCloudflareBackend()) {
                when (
                    val res = clientProvider().approvePaymentOrder(
                        PaymentOrderActionRequest(orderId = cleanOrderId, reviewNote = reviewNote.trim())
                    )
                ) {
                    is CloudflareApiResult.Success -> Result.success(Unit)
                    is CloudflareApiResult.Failure -> {
                        Result.failure(inspectAmbiguousOrderOutcome(cleanOrderId, "approve", res.error))
                    }
                }
            } else {
                callAdminFunction(
                    name = "approvePaymentOrder",
                    payload = mapOf("orderId" to cleanOrderId, "reviewNote" to reviewNote)
                )
            }
        } finally {
            inFlightOrderActions.remove(cleanOrderId)
        }
    }

    suspend fun rejectPaymentOrder(orderId: String, reviewNote: String): Result<Unit> {
        val cleanOrderId = orderId.trim()
        if (cleanOrderId.isEmpty()) {
            return Result.failure(IllegalArgumentException("Order ID is required."))
        }
        if (!inFlightOrderActions.add(cleanOrderId)) {
            return Result.failure(IllegalStateException("A payment order action is already in progress for this order."))
        }
        return try {
            if (useCloudflareBackend()) {
                when (
                    val res = clientProvider().rejectPaymentOrder(
                        PaymentOrderActionRequest(orderId = cleanOrderId, reviewNote = reviewNote.trim())
                    )
                ) {
                    is CloudflareApiResult.Success -> Result.success(Unit)
                    is CloudflareApiResult.Failure -> {
                        Result.failure(inspectAmbiguousOrderOutcome(cleanOrderId, "reject", res.error))
                    }
                }
            } else {
                callAdminFunction(
                    name = "rejectPaymentOrder",
                    payload = mapOf("orderId" to cleanOrderId, "reviewNote" to reviewNote)
                )
            }
        } finally {
            inFlightOrderActions.remove(cleanOrderId)
        }
    }

    private suspend fun inspectAmbiguousOrderOutcome(
        orderId: String,
        action: String,
        originalError: CloudflareApiException
    ): CloudflareApiException {
        if (!originalError.isAmbiguousNetworkError) {
            return originalError
        }
        val firestore = db ?: return originalError
        val status = runCatching {
            firestore.collection("orders").document(orderId).get().await().getString("status")?.trim()?.uppercase()
        }.getOrNull()

        return when (status) {
            "APPROVED" -> CloudflareApiException(
                httpStatus = 409,
                code = "already-exists",
                message = "Server response timed out, and Firestore shows order $orderId is already APPROVED. Do not re-submit.",
                isRetryable = false,
                isAmbiguousNetworkError = false,
                cause = originalError
            )
            "REJECTED" -> CloudflareApiException(
                httpStatus = 409,
                code = "already-exists",
                message = "Server response timed out, and Firestore shows order $orderId is already REJECTED. Do not re-submit.",
                isRetryable = false,
                isAmbiguousNetworkError = false,
                cause = originalError
            )
            "PENDING" -> CloudflareApiException(
                httpStatus = originalError.httpStatus,
                code = originalError.code,
                message = "Could not $action order due to a network error; Firestore still shows status PENDING. You may verify receipt and retry.",
                isRetryable = true,
                isAmbiguousNetworkError = true,
                cause = originalError
            )
            else -> originalError
        }
    }

    suspend fun upsertCoinPackage(pkg: CoinPackage): Result<String> {
        if (useCloudflareBackend()) {
            return when (
                val res = clientProvider().upsertCoinPackage(
                    UpsertCoinPackageRequest(
                        packageId = pkg.id.takeIf { it.isNotBlank() },
                        name = pkg.name,
                        coins = pkg.coins,
                        bonusCoins = pkg.bonusCoins,
                        priceMmk = pkg.priceMmk,
                        active = pkg.active,
                        sortOrder = pkg.sortOrder
                    )
                )
            ) {
                is CloudflareApiResult.Success -> {
                    val savedId = res.data.packageId?.takeIf { it.isNotBlank() } ?: pkg.id
                    if (savedId.isBlank()) {
                        Result.failure(IllegalStateException("Missing coin package ID from server"))
                    } else {
                        Result.success(savedId)
                    }
                }
                is CloudflareApiResult.Failure -> Result.failure(res.error)
            }
        }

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
            val result = functionsProvider().getHttpsCallable("upsertCoinPackage").call(payload).await()
            val id = (result.data as? Map<*, *>)?.get("packageId") as? String ?: pkg.id
            Result.success(id)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    suspend fun deleteCoinPackage(packageId: String): Result<Unit> {
        if (useCloudflareBackend()) {
            return clientProvider()
                .deleteCoinPackage(DeleteCoinPackageRequest(packageId = packageId.trim()))
                .toKotlinResult()
                .map { Unit }
        }
        return callAdminFunction(
            name = "deleteCoinPackage",
            payload = mapOf("packageId" to packageId)
        )
    }

    suspend fun updateAppSettings(settings: AppSettings): Result<Unit> {
        if (useCloudflareBackend()) {
            return clientProvider()
                .updateAppSettings(
                    UpdateAppSettingsRequest(
                        kbzPayAccountName = settings.kbzPayAccountName,
                        kbzPayPhone = settings.kbzPayPhone,
                        kbzPayEnabled = settings.kbzPayEnabled,
                        wavePayAccountName = settings.wavePayAccountName,
                        wavePayPhone = settings.wavePayPhone,
                        wavePayEnabled = settings.wavePayEnabled,
                        paymentContactInfo = settings.paymentContactInfo,
                        defaultChapterCoinCost = settings.defaultChapterCoinCost,
                        supportedLanguages = settings.supportedLanguages,
                        enabledCategories = settings.enabledCategories,
                        maintenanceMode = settings.maintenanceMode
                    )
                )
                .toKotlinResult()
                .map { Unit }
        }

        return callAdminFunction(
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
    }

    suspend fun createSeries(item: ContentItem): Result<String> {
        if (useCloudflareBackend()) {
            return when (val res = clientProvider().createSeries(item.toSeriesUpsertRequest(contentId = null))) {
                is CloudflareApiResult.Success -> {
                    val contentId = res.data.contentId?.takeIf { it.isNotBlank() }
                        ?: return Result.failure(IllegalStateException("Missing series ID from server"))
                    Result.success(contentId)
                }
                is CloudflareApiResult.Failure -> Result.failure(res.error)
            }
        }

        return try {
            val result = functionsProvider().getHttpsCallable("createSeries").call(seriesToPayload(item)).await()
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
        if (useCloudflareBackend()) {
            return clientProvider()
                .updateSeries(item.toSeriesUpsertRequest(contentId = item.id))
                .toKotlinResult()
                .map { Unit }
        }
        val payload = seriesToPayload(item).apply { put("contentId", item.id) }
        return callAdminFunction("updateSeries", payload)
    }

    suspend fun deleteSeries(contentId: String): Result<Unit> {
        if (useCloudflareBackend()) {
            return clientProvider()
                .deleteSeries(DeleteSeriesRequest(contentId = contentId.trim()))
                .toKotlinResult()
                .map { Unit }
        }
        return callAdminFunction(
            name = "deleteSeries",
            payload = mapOf("contentId" to contentId)
        )
    }

    suspend fun createChapter(chapter: ChapterItem): Result<String> {
        if (useCloudflareBackend()) {
            return when (val res = clientProvider().createChapter(chapter.toChapterUpsertRequest(chapterId = null))) {
                is CloudflareApiResult.Success -> {
                    val chapterId = res.data.chapterId?.takeIf { it.isNotBlank() }
                        ?: return Result.failure(IllegalStateException("Missing chapter ID from server"))
                    Result.success(chapterId)
                }
                is CloudflareApiResult.Failure -> Result.failure(res.error)
            }
        }

        return try {
            val result = functionsProvider().getHttpsCallable("createChapter").call(chapterToPayload(chapter)).await()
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
        if (useCloudflareBackend()) {
            return clientProvider()
                .updateChapter(chapter.toChapterUpsertRequest(chapterId = chapter.id))
                .toKotlinResult()
                .map { Unit }
        }
        val payload = chapterToPayload(chapter).apply { put("chapterId", chapter.id) }
        return callAdminFunction("updateChapter", payload)
    }

    suspend fun deleteChapter(contentId: String, chapterId: String): Result<Unit> {
        if (useCloudflareBackend()) {
            return clientProvider()
                .deleteChapter(
                    ChapterDeleteRequest(
                        contentId = contentId.trim(),
                        chapterId = chapterId.trim()
                    )
                )
                .toKotlinResult()
                .map { Unit }
        }
        return callAdminFunction(
            name = "deleteChapter",
            payload = mapOf("contentId" to contentId, "chapterId" to chapterId)
        )
    }

    private fun ContentItem.toSeriesUpsertRequest(contentId: String?) = SeriesUpsertRequest(
        contentId = contentId,
        title = title,
        alternativeTitle = alternativeTitle,
        description = description,
        author = author,
        translator = translator,
        coverUrl = coverUrl,
        thumbnailUrl = thumbnailUrl,
        contentType = contentType,
        genres = genres,
        language = language,
        status = status,
        visibility = visibility,
        published = published,
        isPremium = isPremium,
        defaultCoinCost = defaultCoinCost
    )

    private fun ChapterItem.toChapterUpsertRequest(chapterId: String?) = ChapterUpsertRequest(
        contentId = contentId,
        chapterId = chapterId,
        chapterNumber = chapterNumber,
        title = title,
        contentType = contentType,
        textContent = textContent,
        imageUrls = imageUrls,
        published = published,
        isPremium = isPremium,
        coinCost = coinCost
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
            functionsProvider().getHttpsCallable(name).call(payload).await()
            Result.success(Unit)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    companion object {
        private val IDEMPOTENCY_KEY_REGEX = Regex("^[A-Za-z0-9_-]{1,128}$")

        fun newCoinAdjustmentIdempotencyKey(): String {
            return "coinadj_${UUID.randomUUID().toString().replace("-", "")}"
        }
    }
}

