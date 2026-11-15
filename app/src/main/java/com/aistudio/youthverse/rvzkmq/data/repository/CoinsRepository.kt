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

class CoinsRepository(
    private val db: FirebaseFirestore,
    private val auth: FirebaseAuth = Firebase.auth,
    private val functions: FirebaseFunctions = FirebaseFunctions.getInstance(AdminConstants.FUNCTIONS_REGION)
) {
    constructor(context: Context) : this(
        db = FirebaseFirestore.getInstance(
            context.applicationContext.getString(R.string.firestore_database_id)
        )
    )

    fun observeActiveCoinPackages(): Flow<List<CoinPackage>> = callbackFlow {
        val registration = db.collection("coinPackages")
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
        val docRef = db.collection("appSettings").document("config")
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
        val registration = db.collection("orders")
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
        val registration = db.collection("transactions")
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
        val registration = db.collection("users").document(userId)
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
        val user = auth.currentUser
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

        val docRef = db.collection("orders").document()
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

    suspend fun unlockPremiumChapter(contentId: String, chapterId: String): Result<Long> {
        return try {
            val result = functions
                .getHttpsCallable("unlockPremiumChapter")
                .call(mapOf("contentId" to contentId, "chapterId" to chapterId))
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
}
