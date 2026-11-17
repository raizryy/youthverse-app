package com.aistudio.youthverse.rvzkmq.data.repository

import android.content.Context
import com.aistudio.youthverse.rvzkmq.R
import com.aistudio.youthverse.rvzkmq.data.OperationType
import com.aistudio.youthverse.rvzkmq.data.handleFirestoreError
import com.aistudio.youthverse.rvzkmq.data.model.AppSettings
import com.aistudio.youthverse.rvzkmq.data.model.CoinPackage
import com.aistudio.youthverse.rvzkmq.data.model.CoinTransaction
import com.aistudio.youthverse.rvzkmq.data.model.PaymentOrder
import com.aistudio.youthverse.rvzkmq.data.model.UnlockedChapter
import com.aistudio.youthverse.rvzkmq.data.remote.cloudflare.CloudflareApiClient
import com.aistudio.youthverse.rvzkmq.data.remote.cloudflare.CloudflareApiResult
import com.aistudio.youthverse.rvzkmq.data.remote.cloudflare.CloudflareBackendProvider
import com.aistudio.youthverse.rvzkmq.data.remote.cloudflare.UnlockChapterRequest
import com.aistudio.youthverse.rvzkmq.data.role.AdminConstants
import com.google.firebase.Firebase
import com.google.firebase.auth.FirebaseAuth
import com.google.firebase.auth.auth
import com.google.firebase.firestore.FieldValue
import com.google.firebase.firestore.FirebaseFirestore
import com.google.firebase.firestore.Query
import com.google.firebase.functions.FirebaseFunctions
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.tasks.await

data class ChapterUnlockResult(
    val unlocked: Boolean,
    val alreadyUnlocked: Boolean,
    val isFree: Boolean,
    val contentId: String,
    val chapterId: String,
    val coinCost: Long,
    val balanceAfter: Long,
    val contentType: String = "",
    val textContent: String = "",
    val imageUrls: List<String> = emptyList()
)

class CoinsRepository(
    private val db: FirebaseFirestore?,
    private val authProvider: () -> FirebaseAuth?,
    private val functionsProvider: () -> FirebaseFunctions,
    private val clientProvider: () -> CloudflareApiClient = { CloudflareBackendProvider.getOrCreateClient() },
    private val useCloudflareBackend: () -> Boolean = { CloudflareBackendProvider.isCloudflareEnabled() }
) {
    constructor(
        db: FirebaseFirestore,
        auth: FirebaseAuth = Firebase.auth,
        functions: FirebaseFunctions = FirebaseFunctions.getInstance(AdminConstants.FUNCTIONS_REGION)
    ) : this(
        db = db,
        authProvider = { auth },
        functionsProvider = { functions }
    )

    constructor(context: Context) : this(
        db = FirebaseFirestore.getInstance(
            context.applicationContext.getString(R.string.firestore_database_id)
        )
    )

    fun observeActiveCoinPackages(): Flow<List<CoinPackage>> = callbackFlow {
        val firestore = db ?: run {
            trySend(emptyList())
            close()
            return@callbackFlow
        }
        val registration = firestore.collection("coinPackages")
            .whereEqualTo("active", true)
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

    fun observeAppSettings(): Flow<AppSettings> = callbackFlow {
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
            val settings = snapshot?.toObject(AppSettings::class.java) ?: AppSettings()
            trySend(settings)
        }
        awaitClose { registration.remove() }
    }

    fun observeUserOrders(userId: String): Flow<List<PaymentOrder>> = callbackFlow {
        val firestore = db ?: run {
            trySend(emptyList())
            close()
            return@callbackFlow
        }
        val registration = firestore.collection("orders")
            .whereEqualTo("userId", userId)
            .orderBy("createdAt", Query.Direction.DESCENDING)
            .addSnapshotListener { snapshot, error ->
                if (error != null) {
                    handleFirestoreError(error, OperationType.LIST, "orders")
                    trySend(emptyList())
                    return@addSnapshotListener
                }
                val items = snapshot?.toObjects(PaymentOrder::class.java) ?: emptyList()
                trySend(items)
            }
        awaitClose { registration.remove() }
    }

    fun observeUserTransactions(userId: String): Flow<List<CoinTransaction>> = callbackFlow {
        val firestore = db ?: run {
            trySend(emptyList())
            close()
            return@callbackFlow
        }
        val registration = firestore.collection("transactions")
            .whereEqualTo("userId", userId)
            .orderBy("createdAt", Query.Direction.DESCENDING)
            .addSnapshotListener { snapshot, error ->
                if (error != null) {
                    handleFirestoreError(error, OperationType.LIST, "transactions")
                    trySend(emptyList())
                    return@addSnapshotListener
                }
                val items = snapshot?.toObjects(CoinTransaction::class.java) ?: emptyList()
                trySend(items)
            }
        awaitClose { registration.remove() }
    }

    fun observeUnlockedChapters(userId: String): Flow<Set<String>> = callbackFlow {
        val firestore = db ?: run {
            trySend(emptySet())
            close()
            return@callbackFlow
        }
        val registration = firestore.collection("users").document(userId)
            .collection("unlockedChapters")
            .addSnapshotListener { snapshot, error ->
                if (error != null) {
                    handleFirestoreError(error, OperationType.LIST, "users/$userId/unlockedChapters")
                    trySend(emptySet())
                    return@addSnapshotListener
                }
                val unlocked = snapshot?.toObjects(UnlockedChapter::class.java)
                    ?.map { "${it.contentId}_${it.chapterId}" }
                    ?.toSet()
                    ?: emptySet()
                trySend(unlocked)
            }
        awaitClose { registration.remove() }
    }

    suspend fun submitPaymentOrder(
        selectedPackage: CoinPackage,
        paymentMethod: String,
        referenceId: String,
        receiptImageUrl: String = ""
    ): Result<String> {
        val firestore = db
            ?: return Result.failure(IllegalStateException("Database unavailable."))
        val user = authProvider()?.currentUser
            ?: return Result.failure(IllegalStateException("Sign in is required to submit a payment order."))
        val normalizedMethod = paymentMethod.trim().uppercase()
        if (normalizedMethod !in setOf("KBZPAY", "WAVEPAY")) {
            return Result.failure(IllegalArgumentException("Unsupported payment method."))
        }
        val cleanRef = referenceId.trim()
        if (cleanRef.isBlank() || cleanRef.length > 100) {
            return Result.failure(IllegalArgumentException("Please enter a valid payment reference / transaction ID."))
        }
        val totalCoins = (selectedPackage.coins + selectedPackage.bonusCoins).toInt()
        val amountMmk = selectedPackage.priceMmk.toInt()
        if (totalCoins <= 0 || amountMmk <= 0) {
            return Result.failure(IllegalArgumentException("Invalid coin package selected."))
        }

        val docRef = firestore.collection("orders").document()
        val payload = hashMapOf<String, Any>(
            "userId" to user.uid,
            "userEmail" to user.email.orEmpty().take(200),
            "packageId" to selectedPackage.id,
            "packageName" to selectedPackage.name.ifBlank { "$totalCoins Coins" }.take(100),
            "coinsGranted" to totalCoins,
            "amountMmk" to amountMmk,
            "paymentMethod" to normalizedMethod,
            "referenceId" to cleanRef,
            "receiptImageUrl" to receiptImageUrl.trim().take(500),
            "status" to "PENDING",
            "createdAt" to FieldValue.serverTimestamp(),
            "updatedAt" to FieldValue.serverTimestamp()
        )
        return try {
            docRef.set(payload).await()
            Result.success(docRef.id)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            handleFirestoreError(e, OperationType.CREATE, docRef.path)
            Result.failure(e)
        }
    }

    suspend fun unlockChapterDetailed(
        contentId: String,
        chapterId: String
    ): Result<ChapterUnlockResult> {
        val cleanContentId = contentId.trim()
        val cleanChapterId = chapterId.trim()
        if (cleanContentId.isEmpty() || cleanChapterId.isEmpty()) {
            return Result.failure(IllegalArgumentException("contentId and chapterId are required."))
        }

        if (useCloudflareBackend()) {
            return when (
                val res = clientProvider().unlockPremiumChapter(
                    UnlockChapterRequest(
                        contentId = cleanContentId,
                        chapterId = cleanChapterId
                    )
                )
            ) {
                is CloudflareApiResult.Success -> {
                    val data = res.data
                    if (!data.unlocked) {
                        // Never expose protected chapter bodies if unlocked == false
                        Result.failure(IllegalStateException("Chapter could not be unlocked."))
                    } else {
                        Result.success(
                            ChapterUnlockResult(
                                unlocked = true,
                                alreadyUnlocked = data.alreadyUnlocked,
                                isFree = data.isFree,
                                contentId = data.contentId ?: cleanContentId,
                                chapterId = data.chapterId ?: cleanChapterId,
                                coinCost = data.coinCost,
                                balanceAfter = data.balanceAfter,
                                contentType = data.contentType.orEmpty(),
                                textContent = data.textContent.orEmpty(),
                                imageUrls = data.imageUrls.orEmpty()
                            )
                        )
                    }
                }
                is CloudflareApiResult.Failure -> Result.failure(res.error)
            }
        }

        return try {
            val result = functionsProvider()
                .getHttpsCallable("unlockPremiumChapter")
                .call(mapOf("contentId" to cleanContentId, "chapterId" to cleanChapterId))
                .await()
            val data = result.data as? Map<*, *>
            val unlocked = (data?.get("unlocked") as? Boolean) ?: true
            val alreadyUnlocked = (data?.get("alreadyUnlocked") as? Boolean) ?: false
            val isFree = (data?.get("isFree") as? Boolean) ?: false
            val coinCost = (data?.get("coinCost") as? Number)?.toLong() ?: 0L
            val balanceAfter = (data?.get("balanceAfter") as? Number)?.toLong() ?: 0L
            val contentType = data?.get("contentType") as? String ?: ""
            val textContent = if (unlocked) data?.get("textContent") as? String ?: "" else ""
            @Suppress("UNCHECKED_CAST")
            val imageUrls = if (unlocked) (data?.get("imageUrls") as? List<String>).orEmpty() else emptyList()
            if (!unlocked) {
                Result.failure(IllegalStateException("Chapter could not be unlocked."))
            } else {
                Result.success(
                    ChapterUnlockResult(
                        unlocked = true,
                        alreadyUnlocked = alreadyUnlocked,
                        isFree = isFree,
                        contentId = cleanContentId,
                        chapterId = cleanChapterId,
                        coinCost = coinCost,
                        balanceAfter = balanceAfter,
                        contentType = contentType,
                        textContent = textContent,
                        imageUrls = imageUrls
                    )
                )
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    suspend fun unlockPremiumChapter(contentId: String, chapterId: String): Result<Long> {
        return unlockChapterDetailed(contentId, chapterId).map { it.balanceAfter }
    }
}

