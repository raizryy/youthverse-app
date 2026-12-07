package com.aistudio.youthverse.rvzkmq.remote

import com.aistudio.youthverse.rvzkmq.data.model.AppSettings
import com.aistudio.youthverse.rvzkmq.data.model.ChapterItem
import com.aistudio.youthverse.rvzkmq.data.model.CoinPackage
import com.aistudio.youthverse.rvzkmq.data.model.ContentItem
import com.aistudio.youthverse.rvzkmq.data.remote.CloudinaryService
import com.aistudio.youthverse.rvzkmq.data.remote.cloudflare.CloudflareApiClient
import com.aistudio.youthverse.rvzkmq.data.remote.cloudflare.CloudflareApiException
import com.aistudio.youthverse.rvzkmq.data.remote.cloudflare.CloudflareAppCheckProvider
import com.aistudio.youthverse.rvzkmq.data.remote.cloudflare.CloudflareAuthTokenProvider
import com.aistudio.youthverse.rvzkmq.data.remote.cloudflare.CloudflareBackendConfig
import com.aistudio.youthverse.rvzkmq.data.repository.AdminRepository
import com.aistudio.youthverse.rvzkmq.data.repository.CascadeDeletionPhase
import com.aistudio.youthverse.rvzkmq.data.repository.CascadeDeletionProgress
import com.aistudio.youthverse.rvzkmq.data.repository.CloudflareUsernameAuthGateway
import com.aistudio.youthverse.rvzkmq.data.repository.CoinsRepository
import com.aistudio.youthverse.rvzkmq.data.repository.ConfiguredUsernameAuthGateway
import com.aistudio.youthverse.rvzkmq.data.repository.ContentRepository
import com.aistudio.youthverse.rvzkmq.data.repository.UsernameAuthGateway
import com.aistudio.youthverse.rvzkmq.data.repository.UsernameLoginToken
import com.aistudio.youthverse.rvzkmq.data.repository.UsernameRegistrationToken
import com.aistudio.youthverse.rvzkmq.data.role.AdminAuthorizationService
import com.aistudio.youthverse.rvzkmq.data.role.AdminConstants
import com.aistudio.youthverse.rvzkmq.data.role.CloudflareAdminGateway
import com.aistudio.youthverse.rvzkmq.data.role.RoleRepository
import com.aistudio.youthverse.rvzkmq.data.role.RoleState
import com.aistudio.youthverse.rvzkmq.data.role.RoleUser
import com.aistudio.youthverse.rvzkmq.data.role.TokenClaimsProvider
import com.google.firebase.functions.FirebaseFunctions
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.SocketPolicy
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.util.concurrent.TimeUnit

@RunWith(RobolectricTestRunner::class)
@Config(manifest = Config.NONE, sdk = [36])
class CloudflareRepositoriesIntegrationTest {

    private lateinit var server: MockWebServer
    private lateinit var client: CloudflareApiClient

    private val unusedFunctionsProvider: () -> FirebaseFunctions = {
        throw AssertionError("Legacy FirebaseFunctions MUST NOT be invoked when Cloudflare backend is enabled")
    }

    @Before
    fun setUp() {
        server = MockWebServer()
        server.start()
        client = CloudflareApiClient(
            config = CloudflareBackendConfig(
                baseUrl = server.url("/").toString(),
                useCloudflareBackend = true,
                isDebug = true,
                connectTimeoutSeconds = 2L,
                readTimeoutSeconds = 1L,
                writeTimeoutSeconds = 2L
            ),
            authTokenProvider = object : CloudflareAuthTokenProvider {
                override val currentUid: String = "uid_test_1"
                override suspend fun getIdToken(forceRefresh: Boolean): String = "test_firebase_id_token"
            },
            appCheckProvider = object : CloudflareAppCheckProvider {
                override suspend fun getAppCheckToken(forceRefresh: Boolean): String = "test_appcheck_token"
            }
        )
    }

    @After
    fun tearDown() {
        server.shutdown()
    }

    private fun createAdminRepository(): AdminRepository = AdminRepository(
        db = null,
        functionsProvider = unusedFunctionsProvider,
        clientProvider = { client },
        useCloudflareBackend = { true }
    )

    private fun createCoinsRepository(): CoinsRepository = CoinsRepository(
        db = null,
        authProvider = { null },
        functionsProvider = unusedFunctionsProvider,
        clientProvider = { client },
        useCloudflareBackend = { true }
    )

    private fun createContentRepository(
        maxRetryableFailures: Int = 3,
        maxChunks: Int = 20
    ): ContentRepository = ContentRepository(
        db = null,
        functionsProvider = unusedFunctionsProvider,
        clientProvider = { client },
        useCloudflareBackend = { true },
        retryDelayMsProvider = { 0L },
        maxRetryableFailures = maxRetryableFailures,
        maxChunks = maxChunks
    )

    @Test
    fun authGateway_routesAll4UsernameEndpoints_andNeverFallsBackOnError() = runTest {
        val forbiddenFirebase = object : UsernameAuthGateway {
            override suspend fun registerWithUsername(username: String, email: String, password: String, preferredLanguage: String): Result<UsernameRegistrationToken> =
                throw AssertionError("Firebase fallback must not be called")
            override suspend fun signInWithUsername(username: String, password: String): Result<UsernameLoginToken> =
                throw AssertionError("Firebase fallback must not be called")
            override suspend fun claimUsername(username: String): Result<String> =
                throw AssertionError("Firebase fallback must not be called")
            override suspend fun requestPasswordResetByUsername(username: String): Result<Unit> =
                throw AssertionError("Firebase fallback must not be called")
        }
        val gateway = ConfiguredUsernameAuthGateway(
            useCloudflareBackend = { true },
            cloudflareGateway = CloudflareUsernameAuthGateway { client },
            firebaseGateway = forbiddenFirebase
        )

        server.enqueue(MockResponse().setResponseCode(200).setBody("""{"created":true,"uid":"u1","username":"Reader1","customToken":"ct_reg"}"""))
        val reg = gateway.registerWithUsername("Reader1", "r@example.com", "password123", "my")
        assertTrue(reg.isSuccess)
        assertEquals("/api/v1/auth/register-username", server.takeRequest().path)

        server.enqueue(MockResponse().setResponseCode(200).setBody("""{"customToken":"ct_login","username":"Reader1"}"""))
        val login = gateway.signInWithUsername("Reader1", "password123")
        assertTrue(login.isSuccess)
        assertEquals("/api/v1/auth/signin-username", server.takeRequest().path)

        server.enqueue(MockResponse().setResponseCode(200).setBody("""{"claimed":true,"username":"Reader1","usernameLower":"reader1"}"""))
        val claim = gateway.claimUsername("Reader1")
        assertEquals("Reader1", claim.getOrNull())
        assertEquals("/api/v1/auth/claim-username", server.takeRequest().path)

        server.enqueue(MockResponse().setResponseCode(200).setBody("""{"accepted":true}"""))
        val reset = gateway.requestPasswordResetByUsername("Reader1")
        assertTrue(reset.isSuccess)
        assertEquals("/api/v1/auth/reset-password-username", server.takeRequest().path)

        // Error case never falls back to Firebase gateway
        server.enqueue(MockResponse().setResponseCode(401).setBody("""{"error":{"code":"unauthenticated","message":"Invalid username or password."}}"""))
        val failedLogin = gateway.signInWithUsername("Reader1", "wrongpass")
        assertTrue(failedLogin.isFailure)
    }

    @Test
    fun roleRepository_withCloudflareAdminGateway_verifiesAndBootstrapsSingleAdmin() = runTest {
        val claimsProvider = object : TokenClaimsProvider {
            override val currentUser = RoleUser(
                uid = AdminConstants.AUTHORIZED_ADMIN_UID,
                email = AdminConstants.AUTHORIZED_ADMIN_EMAIL,
                usernameLower = AdminConstants.AUTHORIZED_ADMIN_USERNAME_LOWER
            )
            override fun observeTokenChanges(): Flow<RoleUser?> = MutableStateFlow(currentUser)
            override suspend fun getClaims(user: RoleUser, forceRefresh: Boolean): Result<Map<String, Any>> =
                Result.success(mapOf("admin" to true, "role" to "admin"))
        }
        val roleRepo = RoleRepository(
            claimsProvider = claimsProvider,
            adminGateway = CloudflareAdminGateway { client },
            authService = AdminAuthorizationService()
        )

        server.enqueue(
            MockResponse().setResponseCode(200).setBody(
                """{"authorized":true,"uid":"${AdminConstants.AUTHORIZED_ADMIN_UID}","username":"Aizel","admin":true,"role":"admin","isInitialAdmin":true}"""
            )
        )
        val verified = roleRepo.evaluateCurrentRole(forceRefresh = true, verifyWithServer = true)
        assertTrue(verified is RoleState.Admin)
        assertEquals("/api/v1/admin/verify-access", server.takeRequest().path)

        server.enqueue(
            MockResponse().setResponseCode(403).setBody(
                """{"error":{"code":"permission-denied","message":"Administrator privileges revoked"}}"""
            )
        )
        val unauthorized = roleRepo.evaluateCurrentRole(forceRefresh = true, verifyWithServer = true)
        assertTrue(unauthorized is RoleState.Unauthorized)
        assertEquals("/api/v1/admin/verify-access", server.takeRequest().path)

        // Bootstrap calls /api/v1/admin/bootstrap then /api/v1/admin/verify-access
        server.enqueue(MockResponse().setResponseCode(200).setBody("""{"bootstrapped":true,"uid":"${AdminConstants.AUTHORIZED_ADMIN_UID}","admin":true,"role":"admin"}"""))
        server.enqueue(MockResponse().setResponseCode(200).setBody("""{"authorized":true,"uid":"${AdminConstants.AUTHORIZED_ADMIN_UID}","admin":true,"role":"admin","isInitialAdmin":true}"""))
        val boot = roleRepo.bootstrapInitialAdmin()
        assertTrue(boot.isSuccess)
        assertTrue(boot.getOrNull() is RoleState.Admin)
        assertEquals("/api/v1/admin/bootstrap", server.takeRequest().path)
        assertEquals("/api/v1/admin/verify-access", server.takeRequest().path)
    }

    @Test
    fun cloudinaryService_fetchesSignedUploadParametersViaCloudflare() = runTest {
        val cloudinary = CloudinaryService(
            clientProvider = { client },
            useCloudflareBackend = { true }
        )

        server.enqueue(
            MockResponse().setResponseCode(200).setBody(
                """{"cloudName":"do95w9n91","apiKey":"key_123","timestamp":1710000000,"expiresAt":1899999999,"folder":"youthverse/covers","resourceType":"image","publicId":"cover_1","signature":"sha1_sig"}"""
            )
        )
        val catSig = cloudinary.requestCatalogUploadSignature("youthverse/covers")
        assertTrue(catSig.isSuccess)
        assertEquals("youthverse/covers", catSig.getOrNull()?.folder)
        assertEquals("/api/v1/media/cloudinary-upload-signature", server.takeRequest().path)

        server.enqueue(
            MockResponse().setResponseCode(200).setBody(
                """{"cloudName":"do95w9n91","apiKey":"key_123","timestamp":1710000000,"expiresAt":1899999999,"folder":"youthverse/payments","resourceType":"image","publicId":"rcpt_1","signature":"sha1_sig"}"""
            )
        )
        val receiptSig = cloudinary.requestPaymentReceiptSignature()
        assertTrue(receiptSig.isSuccess)
        assertEquals("youthverse/payments", receiptSig.getOrNull()?.folder)
        assertEquals("/api/v1/media/payment-receipt-signature", server.takeRequest().path)
    }

    @Test
    fun adminRepository_updateUserCoins_reusesSameIdempotencyKeyAcrossRetries_andHandles409Conflict() = runTest {
        val adminRepo = createAdminRepository()
        val fixedKey = "coinadj_retry_test_key_001"

        // First attempt times out -> second attempt reuses exact same key & gets idempotentReplay=true
        server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.NO_RESPONSE))
        val firstTry = adminRepo.updateUserCoins("u_target", 50, "Promo reward", fixedKey)
        assertTrue(firstTry.isFailure)
        val req1 = server.takeRequest()
        assertEquals("/api/v1/admin/update-user-coins", req1.path)
        assertTrue(req1.body.readUtf8().contains(""""idempotencyKey":"$fixedKey""""))

        server.enqueue(
            MockResponse().setResponseCode(200).setBody(
                """{"updated":true,"idempotentReplay":true,"transactionId":"tx_1","idempotencyKey":"$fixedKey","targetUid":"u_target","deltaCoins":50,"balanceBefore":100,"balanceAfter":150}"""
            )
        )
        val retry = adminRepo.updateUserCoins("u_target", 50, "Promo reward", fixedKey)
        assertEquals(150L, retry.getOrNull())
        val req2 = server.takeRequest()
        assertTrue(req2.body.readUtf8().contains(""""idempotencyKey":"$fixedKey""""))

        // Reusing key with mismatched amount returns 409 conflict clearly
        server.enqueue(
            MockResponse().setResponseCode(409).setBody(
                """{"error":{"code":"already-exists","message":"Idempotency key already used with different parameters"}}"""
            )
        )
        val mismatch = adminRepo.updateUserCoins("u_target", 99, "Promo reward", fixedKey)
        assertTrue(mismatch.isFailure)
        val err = mismatch.exceptionOrNull() as CloudflareApiException
        assertEquals(409, err.httpStatus)
        assertEquals(3, server.requestCount)
    }

    @Test
    fun adminRepository_paymentApproval_guardsDuplicates_andNeverAutoRetriesTimeout() = runTest {
        val adminRepo = createAdminRepository()

        // Timeout rejects without automatic retry & without Firebase fallback.
        // Inspect the actual request queue rather than relying on requestCount, whose
        // semantics vary across MockWebServer versions.
        server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.NO_RESPONSE))
        val timedOut = adminRepo.approvePaymentOrder("ord_100", "Verified")
        assertTrue(timedOut.isFailure)
        val timeoutRequest = withContext(Dispatchers.IO) {
            server.takeRequest(2, TimeUnit.SECONDS)
        }
        assertNotNull("The timed-out payment action must reach the server once.", timeoutRequest)
        assertEquals("/api/v1/admin/approve-payment-order", timeoutRequest?.path)

        // Hold one request open, then verify a competing action is rejected locally.
        server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.NO_RESPONSE))
        val firstAction = async(start = CoroutineStart.UNDISPATCHED) {
            adminRepo.approvePaymentOrder("ord_concurrent", "Verified")
        }
        val firstRequest = withContext(Dispatchers.IO) {
            server.takeRequest(2, TimeUnit.SECONDS)
        }
        assertNotNull("The first concurrent payment action must reach the server.", firstRequest)
        assertTrue(firstRequest?.body?.readUtf8()?.contains("ord_concurrent") == true)

        val duplicate = adminRepo.rejectPaymentOrder("ord_concurrent", "Duplicate")
        assertTrue(duplicate.isFailure)
        assertTrue(duplicate.exceptionOrNull() is IllegalStateException)

        val firstResult = firstAction.await()
        assertTrue("The held request should end as a timeout/network failure.", firstResult.isFailure)
        val unexpectedDuplicateRequest = withContext(Dispatchers.IO) {
            server.takeRequest(200, TimeUnit.MILLISECONDS)
        }
        assertTrue(
            "A duplicate approve/reject action must not reach the network.",
            unexpectedDuplicateRequest == null
        )
    }

    @Test
    fun adminRepository_routesCatalogSettingsPackagesAndRolesViaCloudflare() = runTest {
        val adminRepo = createAdminRepository()

        server.enqueue(MockResponse().setResponseCode(200).setBody("""{"revoked":true,"targetUid":"u2","admin":false,"role":"user"}"""))
        assertTrue(adminRepo.updateAdminRole("u2", false).isSuccess)
        assertEquals("/api/v1/admin/update-role", server.takeRequest().path)

        server.enqueue(MockResponse().setResponseCode(200).setBody("""{"revoked":true,"targetUid":"u2","admin":false,"role":"user"}"""))
        assertTrue(adminRepo.revokeAdminRole("u2").isSuccess)
        assertEquals("/api/v1/admin/revoke-role", server.takeRequest().path)

        server.enqueue(MockResponse().setResponseCode(200).setBody("""{"updated":true,"targetUid":"u2","accountStatus":"RESTRICTED"}"""))
        assertTrue(adminRepo.updateUserAccountStatus("u2", "RESTRICTED").isSuccess)
        assertEquals("/api/v1/admin/update-user-status", server.takeRequest().path)

        server.enqueue(MockResponse().setResponseCode(200).setBody("""{"saved":true,"created":true,"packageId":"pkg_new"}"""))
        assertEquals("pkg_new", adminRepo.upsertCoinPackage(CoinPackage(name = "Starter", coins = 100, priceMmk = 3000)).getOrNull())
        assertEquals("/api/v1/admin/upsert-coin-package", server.takeRequest().path)

        server.enqueue(MockResponse().setResponseCode(200).setBody("""{"deleted":true,"packageId":"pkg_new"}"""))
        assertTrue(adminRepo.deleteCoinPackage("pkg_new").isSuccess)
        assertEquals("/api/v1/admin/delete-coin-package", server.takeRequest().path)

        server.enqueue(MockResponse().setResponseCode(200).setBody("""{"updated":true}"""))
        assertTrue(adminRepo.updateAppSettings(AppSettings(maintenanceMode = false)).isSuccess)
        assertEquals("/api/v1/admin/update-app-settings", server.takeRequest().path)

        val item = ContentItem(id = "c1", title = "Novel A", author = "Aizel", contentType = "NOVEL")
        server.enqueue(MockResponse().setResponseCode(200).setBody("""{"created":true,"contentId":"c_created"}"""))
        assertEquals("c_created", adminRepo.createSeries(item).getOrNull())
        assertEquals("/api/v1/admin/create-series", server.takeRequest().path)

        server.enqueue(MockResponse().setResponseCode(200).setBody("""{"updated":true,"contentId":"c1"}"""))
        assertTrue(adminRepo.updateSeries(item).isSuccess)
        assertEquals("/api/v1/admin/update-series", server.takeRequest().path)

        server.enqueue(MockResponse().setResponseCode(200).setBody("""{"deleted":true,"contentId":"c1"}"""))
        assertTrue(adminRepo.deleteSeries("c1").isSuccess)
        assertEquals("/api/v1/admin/delete-series", server.takeRequest().path)

        val ch = ChapterItem(id = "ch1", contentId = "c1", chapterNumber = 1.0, title = "Ch 1", contentType = "NOVEL")
        server.enqueue(MockResponse().setResponseCode(200).setBody("""{"created":true,"contentId":"c1","chapterId":"ch_created"}"""))
        assertEquals("ch_created", adminRepo.createChapter(ch).getOrNull())
        assertEquals("/api/v1/admin/create-chapter", server.takeRequest().path)

        server.enqueue(MockResponse().setResponseCode(200).setBody("""{"updated":true,"contentId":"c1","chapterId":"ch1"}"""))
        assertTrue(adminRepo.updateChapter(ch).isSuccess)
        assertEquals("/api/v1/admin/update-chapter", server.takeRequest().path)

        server.enqueue(MockResponse().setResponseCode(200).setBody("""{"deleted":true,"contentId":"c1","chapterId":"ch1"}"""))
        assertTrue(adminRepo.deleteChapter("c1", "ch1").isSuccess)
        assertEquals("/api/v1/admin/delete-chapter", server.takeRequest().path)
    }

    @Test
    fun coinsRepository_unlockChapter_handlesFreeAlreadyUnlockedPaidInsufficientUnpublishedDeletingAndNetworkErrors() = runTest {
        val coinsRepo = createCoinsRepository()

        // 1. Free chapter unlock
        server.enqueue(MockResponse().setResponseCode(200).setBody("""{"unlocked":true,"alreadyUnlocked":false,"isFree":true,"contentId":"c1","chapterId":"ch_free","coinCost":0,"balanceAfter":100,"contentType":"NOVEL","textContent":"Free text"}"""))
        val freeRes = coinsRepo.unlockChapterDetailed("c1", "ch_free").getOrThrow()
        assertTrue(freeRes.isFree)
        assertEquals("Free text", freeRes.textContent)
        assertEquals("/api/v1/coins/unlock-chapter", server.takeRequest().path)

        // 2. Paid chapter newly unlocked
        server.enqueue(MockResponse().setResponseCode(200).setBody("""{"unlocked":true,"alreadyUnlocked":false,"isFree":false,"contentId":"c1","chapterId":"ch_paid","coinCost":15,"balanceAfter":85,"contentType":"NOVEL","textContent":"VIP content"}"""))
        val paidBalance = coinsRepo.unlockPremiumChapter("c1", "ch_paid").getOrThrow()
        assertEquals(85L, paidBalance)
        assertEquals("/api/v1/coins/unlock-chapter", server.takeRequest().path)

        // 3. Already unlocked
        server.enqueue(MockResponse().setResponseCode(200).setBody("""{"unlocked":true,"alreadyUnlocked":true,"isFree":false,"contentId":"c1","chapterId":"ch_paid","coinCost":0,"balanceAfter":85,"contentType":"NOVEL","textContent":"VIP content"}"""))
        val alreadyRes = coinsRepo.unlockChapterDetailed("c1", "ch_paid").getOrThrow()
        assertTrue(alreadyRes.alreadyUnlocked)
        assertEquals(0L, alreadyRes.coinCost)
        server.takeRequest()

        // 4. Insufficient balance (412)
        server.enqueue(MockResponse().setResponseCode(412).setBody("""{"error":{"code":"failed-precondition","message":"Insufficient coin balance"}}"""))
        val insufficient = coinsRepo.unlockChapterDetailed("c1", "ch_paid2")
        assertTrue(insufficient.isFailure)
        assertEquals(412, (insufficient.exceptionOrNull() as CloudflareApiException).httpStatus)
        server.takeRequest()

        // 5. Unpublished / deleting series (404 / 412) -> never exposes protected body
        server.enqueue(MockResponse().setResponseCode(404).setBody("""{"error":{"code":"not-found","message":"Chapter is not published"}}"""))
        val unpublished = coinsRepo.unlockChapterDetailed("c1", "ch_draft")
        assertTrue(unpublished.isFailure)
        server.takeRequest()

        // 6. Unlocked == false guard prevents accidental body leak
        server.enqueue(MockResponse().setResponseCode(200).setBody("""{"unlocked":false,"contentId":"c1","chapterId":"ch_bad","textContent":"SHOULD_NOT_LEAK"}"""))
        val rejectedBody = coinsRepo.unlockChapterDetailed("c1", "ch_bad")
        assertTrue(rejectedBody.isFailure)
        server.takeRequest()
    }

    @Test
    fun contentRepository_deleteContentCascade_resumesAcrossChunksAndTransient503Or409Lease() = runTest {
        val repo = createContentRepository(maxRetryableFailures = 4, maxChunks = 10)
        val observed = mutableListOf<CascadeDeletionProgress>()

        // Chunk 1 -> IN_PROGRESS (job_99, stage=comments, cursor=c_1)
        server.enqueue(
            MockResponse().setResponseCode(200).setBody(
                """{"deleted":false,"completed":false,"status":"IN_PROGRESS","contentId":"series_1","jobId":"job_99","stage":"comments","cursor":"c_1","hasMore":true,"totalDeletedCount":25}"""
            )
        )
        // Transient 503 FAILED_RETRYABLE preserving cursor=c_1 -> should retry with SAME cursor & jobId
        server.enqueue(
            MockResponse().setResponseCode(503).setBody(
                """{"error":{"code":"unavailable","message":"Temporary Firestore timeout"},"deleted":false,"completed":false,"status":"FAILED_RETRYABLE","retryable":true,"contentId":"series_1","jobId":"job_99","stage":"comments","cursor":"c_1","totalDeletedCount":25}"""
            )
        )
        // Lease conflict 409 already-exists -> should retry cleanly preserving jobId & cursor
        server.enqueue(
            MockResponse().setResponseCode(409).setBody(
                """{"error":{"code":"already-exists","message":"Another deletion worker holds the lease"},"contentId":"series_1","jobId":"job_99","stage":"comments","cursor":"c_1"}"""
            )
        )
        // Chunk 2 -> COMPLETED
        server.enqueue(
            MockResponse().setResponseCode(200).setBody(
                """{"deleted":true,"completed":true,"status":"COMPLETED","contentId":"series_1","jobId":"job_99","stage":"completed","cursor":null,"hasMore":false,"totalDeletedCount":60}"""
            )
        )

        val result = repo.deleteContentCascade("series_1", chunkSize = 25, maxDocuments = 50) {
            observed += it
        }
        assertTrue(result.isSuccess)
        val finalProgress = result.getOrThrow()
        assertTrue(finalProgress.completed)
        assertEquals(CascadeDeletionPhase.COMPLETED, finalProgress.phase)
        assertEquals("job_99", finalProgress.jobId)
        assertEquals(60L, finalProgress.totalDeletedCount)

        // Verify exact request payloads preserved jobId + cursor after IN_PROGRESS, 503, and 409
        val req1Body = server.takeRequest().body.readUtf8()
        assertTrue(req1Body.contains(""""contentId":"series_1""""))
        val req2Body = server.takeRequest().body.readUtf8()
        assertTrue(req2Body.contains(""""jobId":"job_99""""))
        assertTrue(req2Body.contains(""""cursor":"c_1""""))
        val req3Body = server.takeRequest().body.readUtf8()
        assertTrue(req3Body.contains(""""jobId":"job_99""""))
        assertTrue(req3Body.contains(""""cursor":"c_1""""))
        val req4Body = server.takeRequest().body.readUtf8()
        assertTrue(req4Body.contains(""""jobId":"job_99""""))
        assertTrue(req4Body.contains(""""cursor":"c_1""""))

        assertTrue(observed.any { it.phase == CascadeDeletionPhase.IN_PROGRESS })
        assertTrue(observed.any { it.phase == CascadeDeletionPhase.RETRYING })
        assertEquals(CascadeDeletionPhase.COMPLETED, observed.last().phase)
    }

    @Test
    fun contentRepository_deleteContentCascade_cancellationDoesNotReportCompletion() = runTest {
        val repo = createContentRepository()
        // Slow/unresponsive chunk followed by immediate coroutine cancellation
        server.enqueue(
            MockResponse().setResponseCode(200).setBody(
                """{"deleted":false,"completed":false,"status":"IN_PROGRESS","contentId":"series_cancel","jobId":"job_c","stage":"chapters","cursor":"c_9","hasMore":true,"totalDeletedCount":10}"""
            )
        )
        server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.NO_RESPONSE))

        var caughtCancellation = false
        val job = launch {
            try {
                repo.deleteContentCascade("series_cancel")
            } catch (_: CancellationException) {
                caughtCancellation = true
            }
        }
        // Cancel promptly after launch
        job.cancel()
        job.join()

        val state = repo.deletionProgress.value
        assertFalse(state?.completed == true)
        assertFalse(caughtCancellation && state?.phase == CascadeDeletionPhase.COMPLETED)
    }
}
