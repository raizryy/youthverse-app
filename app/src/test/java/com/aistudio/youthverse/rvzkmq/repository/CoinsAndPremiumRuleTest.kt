package com.aistudio.youthverse.rvzkmq.repository

import com.aistudio.youthverse.rvzkmq.base.FirestoreEmulatorTestBase
import com.aistudio.youthverse.rvzkmq.data.model.CoinPackage
import com.aistudio.youthverse.rvzkmq.data.repository.CoinsRepository
import com.aistudio.youthverse.rvzkmq.data.repository.ContentRepository
import com.aistudio.youthverse.rvzkmq.data.repository.UserRepository
import com.google.firebase.firestore.FieldValue
import com.google.firebase.firestore.FirebaseFirestoreException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.tasks.await
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.UUID

class CoinsAndPremiumRuleTest : FirestoreEmulatorTestBase() {

    @Test
    fun regularUser_cannotModifyOwnCoinBalanceOrAccountStatus(): Unit = runBlocking {
        val uid = signInTestUser("coins_user_${UUID.randomUUID()}@youthverse.test")
        val userRepo = UserRepository(db = firestore, auth = auth)
        withContext(Dispatchers.IO) {
            withTimeout(TIMEOUT_MS) {
                userRepo.getOrCreateProfile(preferredLanguageOverride = "en").getOrThrow()
            }
        }

        val balanceHack = withContext(Dispatchers.IO) {
            runCatching {
                withTimeout(TIMEOUT_MS) {
                    firestore.collection("users").document(uid)
                        .update(mapOf("coinBalance" to 999999L))
                        .await()
                }
            }
        }
        assertTrue("Direct coinBalance tampering must fail", balanceHack.isFailure)
        assertEquals(FirebaseFirestoreException.Code.PERMISSION_DENIED, balanceHack.exceptionOrNull()?.unwrapFirestoreException()?.code)

        val statusHack = withContext(Dispatchers.IO) {
            runCatching {
                withTimeout(TIMEOUT_MS) {
                    firestore.collection("users").document(uid)
                        .update(mapOf("accountStatus" to "VIP"))
                        .await()
                }
            }
        }
        assertTrue("Direct accountStatus tampering must fail", statusHack.isFailure)
        assertEquals(FirebaseFirestoreException.Code.PERMISSION_DENIED, statusHack.exceptionOrNull()?.unwrapFirestoreException()?.code)
    }

    @Test
    fun paymentOrder_userCanCreatePendingAndCannotForgeApproved() = runBlocking {
        val uid = signInTestUser("payer_${UUID.randomUUID()}@youthverse.test")
        val coinsRepo = CoinsRepository(db = firestore, auth = auth)

        val pkg = CoinPackage(
            id = "pack_starter",
            name = "Starter Pack",
            coins = 100L,
            bonusCoins = 10L,
            priceMmk = 3000L,
            active = true
        )
        val orderRes = withContext(Dispatchers.IO) {
            withTimeout(TIMEOUT_MS) {
                coinsRepo.submitPaymentOrder(
                    selectedPackage = pkg,
                    paymentMethod = "KBZPAY",
                    referenceId = "KBZ-${UUID.randomUUID().toString().take(8)}",
                    receiptImageUrl = "https://res.cloudinary.com/demo/image/upload/receipt.jpg"
                )
            }
        }
        assertTrue("Submitting PENDING payment order should succeed: ${orderRes.exceptionOrNull()?.message}", orderRes.isSuccess)
        val orderId = orderRes.getOrThrow()

        val readBack = withContext(Dispatchers.IO) {
            withTimeout(TIMEOUT_MS) {
                firestore.collection("orders").document(orderId).get().await()
            }
        }
        assertEquals("PENDING", readBack.getString("status"))
        assertEquals(uid, readBack.getString("userId"))

        // Forging an APPROVED order directly from client must fail
        val forgedRes = withContext(Dispatchers.IO) {
            runCatching {
                withTimeout(TIMEOUT_MS) {
                    firestore.collection("orders").document("forged_${UUID.randomUUID()}").set(
                        mapOf(
                            "userId" to uid,
                            "packageId" to "pack_starter",
                            "coinsGranted" to 5000,
                            "amountMmk" to 1000,
                            "paymentMethod" to "WAVEPAY",
                            "referenceId" to "FAKE-TX",
                            "status" to "APPROVED",
                            "createdAt" to FieldValue.serverTimestamp()
                        )
                    ).await()
                }
            }
        }
        assertTrue("Forging APPROVED order must fail", forgedRes.isFailure)
        assertEquals(FirebaseFirestoreException.Code.PERMISSION_DENIED, forgedRes.exceptionOrNull()?.unwrapFirestoreException()?.code)
    }

    @Test
    fun premiumChapterBody_isDeniedToLockedUserAndReadableByAdmin() = runBlocking {
        signInTestUser("lwin09528@gmail.com")
        val contentId = "series_${UUID.randomUUID()}"
        val chapterId = "ch_premium_1"

        withContext(Dispatchers.IO) {
            withTimeout(TIMEOUT_MS) {
                firestore.collection("content").document(contentId).set(
                    mapOf(
                        "title" to "Premium Novel",
                        "author" to "Author",
                        "contentType" to "NOVEL",
                        "published" to true,
                        "visibility" to true,
                        "isPremium" to true,
                        "defaultCoinCost" to 25,
                        "createdAt" to FieldValue.serverTimestamp(),
                        "updatedAt" to FieldValue.serverTimestamp()
                    )
                ).await()
                firestore.collection("content").document(contentId)
                    .collection("chapters").document(chapterId).set(
                        mapOf(
                            "contentId" to contentId,
                            "chapterNumber" to 1.0,
                            "title" to "Secret Vault",
                            "contentType" to "TEXT",
                            "published" to true,
                            "isPremium" to true,
                            "coinCost" to 25,
                            "textContent" to "",
                            "createdAt" to FieldValue.serverTimestamp(),
                            "updatedAt" to FieldValue.serverTimestamp()
                        )
                    ).await()
                firestore.collection("content").document(contentId)
                    .collection("chapterBodies").document(chapterId).set(
                        mapOf(
                            "contentId" to contentId,
                            "chapterId" to chapterId,
                            "textContent" to "Top secret premium novel body."
                        )
                    ).await()
            }
        }

        // Admin can read premium body directly via ContentRepository
        val adminRepo = ContentRepository(firestore)
        val adminChapter = withContext(Dispatchers.IO) {
            withTimeout(TIMEOUT_MS) {
                adminRepo.getChapter(contentId, chapterId)
            }
        }
        assertTrue(
            "Admin should read premium chapter body: ${adminChapter.exceptionOrNull()?.stackTraceToString()}",
            adminChapter.isSuccess
        )
        assertEquals("Top secret premium novel body.", adminChapter.getOrThrow()?.textContent)

        // Regular reader without unlock must receive PERMISSION_DENIED on chapterBodies
        signInTestUser("locked_reader_${UUID.randomUUID()}@youthverse.test")
        val readerRepo = ContentRepository(firestore)
        val readerChapter = withContext(Dispatchers.IO) {
            withTimeout(TIMEOUT_MS) {
                readerRepo.getChapter(contentId, chapterId)
            }
        }
        assertTrue("Locked reader must fail reading premium chapter body", readerChapter.isFailure)
        assertEquals(
            FirebaseFirestoreException.Code.PERMISSION_DENIED,
            readerChapter.exceptionOrNull()?.unwrapFirestoreException()?.code
        )
    }

    private companion object {
        const val TIMEOUT_MS = 8000L
    }
}
