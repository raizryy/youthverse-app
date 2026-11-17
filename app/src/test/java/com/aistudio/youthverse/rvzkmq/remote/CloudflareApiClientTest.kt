package com.aistudio.youthverse.rvzkmq.remote

import com.aistudio.youthverse.rvzkmq.data.model.AppSettings
import com.aistudio.youthverse.rvzkmq.data.remote.cloudflare.ChapterDeleteRequest
import com.aistudio.youthverse.rvzkmq.data.remote.cloudflare.ChapterUpsertRequest
import com.aistudio.youthverse.rvzkmq.data.remote.cloudflare.ClaimUsernameRequest
import com.aistudio.youthverse.rvzkmq.data.remote.cloudflare.CloudflareApiClient
import com.aistudio.youthverse.rvzkmq.data.remote.cloudflare.CloudflareApiResult
import com.aistudio.youthverse.rvzkmq.data.remote.cloudflare.CloudflareAppCheckProvider
import com.aistudio.youthverse.rvzkmq.data.remote.cloudflare.CloudflareAuthTokenProvider
import com.aistudio.youthverse.rvzkmq.data.remote.cloudflare.CloudflareBackendConfig
import com.aistudio.youthverse.rvzkmq.data.remote.cloudflare.CloudinaryUploadSignatureRequest
import com.aistudio.youthverse.rvzkmq.data.remote.cloudflare.DeleteCoinPackageRequest
import com.aistudio.youthverse.rvzkmq.data.remote.cloudflare.DeleteContentCascadeRequest
import com.aistudio.youthverse.rvzkmq.data.remote.cloudflare.DeleteSeriesRequest
import com.aistudio.youthverse.rvzkmq.data.remote.cloudflare.PaymentOrderActionRequest
import com.aistudio.youthverse.rvzkmq.data.remote.cloudflare.PaymentReceiptSignatureRequest
import com.aistudio.youthverse.rvzkmq.data.remote.cloudflare.RegisterWithUsernameRequest
import com.aistudio.youthverse.rvzkmq.data.remote.cloudflare.ResetPasswordByUsernameRequest
import com.aistudio.youthverse.rvzkmq.data.remote.cloudflare.RevokeAdminRoleRequest
import com.aistudio.youthverse.rvzkmq.data.remote.cloudflare.SeriesUpsertRequest
import com.aistudio.youthverse.rvzkmq.data.remote.cloudflare.SignInWithUsernameRequest
import com.aistudio.youthverse.rvzkmq.data.remote.cloudflare.UnlockChapterRequest
import com.aistudio.youthverse.rvzkmq.data.remote.cloudflare.UpdateAdminRoleRequest
import com.aistudio.youthverse.rvzkmq.data.remote.cloudflare.UpdateAppSettingsRequest
import com.aistudio.youthverse.rvzkmq.data.remote.cloudflare.UpdateUserCoinsRequest
import com.aistudio.youthverse.rvzkmq.data.remote.cloudflare.UpdateUserStatusRequest
import com.aistudio.youthverse.rvzkmq.data.remote.cloudflare.UpsertCoinPackageRequest
import kotlinx.coroutines.test.runTest
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.SocketPolicy
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

class CloudflareApiClientTest {

    private lateinit var server: MockWebServer

    @Before
    fun setUp() {
        server = MockWebServer()
        server.start()
    }

    @After
    fun tearDown() {
        server.shutdown()
    }

    private class FakeAuthTokenProvider(
        override val currentUid: String? = "uid_test_1",
        var initialToken: String? = "id_token_initial_secret",
        var refreshedToken: String? = "id_token_refreshed_secret"
    ) : CloudflareAuthTokenProvider {
        var calls = 0
        var refreshCalls = 0
        override suspend fun getIdToken(forceRefresh: Boolean): String? {
            calls++
            return if (forceRefresh) {
                refreshCalls++
                refreshedToken
            } else {
                initialToken
            }
        }
    }

    private class FakeAppCheckProvider(
        var token: String? = "appcheck_token_secret"
    ) : CloudflareAppCheckProvider {
        var calls = 0
        override suspend fun getAppCheckToken(forceRefresh: Boolean): String {
            calls++
            return token.orEmpty()
        }
    }

    private fun createClient(
        authProvider: CloudflareAuthTokenProvider = FakeAuthTokenProvider(),
        appCheckProvider: CloudflareAppCheckProvider = FakeAppCheckProvider(),
        readTimeoutSeconds: Long = 5L
    ): CloudflareApiClient {
        val config = CloudflareBackendConfig(
            baseUrl = server.url("/").toString(),
            useCloudflareBackend = true,
            isDebug = true,
            connectTimeoutSeconds = 5L,
            readTimeoutSeconds = readTimeoutSeconds,
            writeTimeoutSeconds = 5L
        )
        return CloudflareApiClient(
            config = config,
            authTokenProvider = authProvider,
            appCheckProvider = appCheckProvider
        )
    }

    @Test
    fun config_enforcesHttpsInRelease_andAllowsLocalhostOnlyInDebug() {
        val emptyRelease = CloudflareBackendConfig(baseUrl = "", useCloudflareBackend = true, isDebug = false)
        assertFalse(emptyRelease.isConfiguredAndValid())

        val httpRelease = CloudflareBackendConfig(baseUrl = "http://youthverse-api.workers.dev", useCloudflareBackend = true, isDebug = false)
        assertFalse(httpRelease.isConfiguredAndValid())

        val httpsRelease = CloudflareBackendConfig(baseUrl = "https://youthverse-api.workers.dev", useCloudflareBackend = true, isDebug = false)
        assertEquals("https://youthverse-api.workers.dev/", httpsRelease.validatedBaseUrl())

        val localDebug = CloudflareBackendConfig(baseUrl = "http://10.0.2.2:8787", useCloudflareBackend = true, isDebug = true)
        assertEquals("http://10.0.2.2:8787/", localDebug.validatedBaseUrl())

        val externalHttpDebug = CloudflareBackendConfig(baseUrl = "http://example.com:8787", useCloudflareBackend = true, isDebug = true)
        assertFalse(externalHttpDebug.isConfiguredAndValid())
    }

    @Test
    fun healthEndpoint_omitsAuthAndAppCheckHeaders() = runTest {
        server.enqueue(
            MockResponse().setResponseCode(200).setBody(
                """{"ok":true,"service":"youthverse-api","runtime":"cloudflare-workers","projectId":"youthverse-yadanarlynn","firebasePlan":"spark"}"""
            )
        )
        val client = createClient()
        val result = client.getHealth()
        assertTrue(result is CloudflareApiResult.Success)
        val data = (result as CloudflareApiResult.Success).data
        assertTrue(data.ok)
        assertEquals("spark", data.firebasePlan)

        val recorded = server.takeRequest()
        assertEquals("GET", recorded.method)
        assertEquals("/api/v1/health", recorded.path)
        assertNull(recorded.getHeader("Authorization"))
        assertNull(recorded.getHeader("X-Firebase-AppCheck"))
    }

    @Test
    fun publicEndpoint_sendsAppCheckWithoutAuthorizationHeader() = runTest {
        server.enqueue(
            MockResponse().setResponseCode(200).setBody(
                """{"customToken":"ct_123","username":"Aizel"}"""
            )
        )
        val client = createClient()
        val res = client.signInWithUsername(SignInWithUsernameRequest("Aizel", "secretpass"))
        assertTrue(res is CloudflareApiResult.Success)
        val req = server.takeRequest()
        assertEquals("POST", req.method)
        assertEquals("/api/v1/auth/signin-username", req.path)
        assertNull(req.getHeader("Authorization"))
        assertEquals("appcheck_token_secret", req.getHeader("X-Firebase-AppCheck"))
    }

    @Test
    fun authenticatedEndpoint_missingTokens_failsBeforeNetwork() = runTest {
        val noAuthClient = createClient(authProvider = FakeAuthTokenProvider(initialToken = null))
        val authFailure = noAuthClient.verifyAdminAccess()
        assertTrue(authFailure is CloudflareApiResult.Failure)
        assertEquals(401, (authFailure as CloudflareApiResult.Failure).error.httpStatus)
        assertEquals(0, server.requestCount)

        val noAppCheckClient = createClient(appCheckProvider = FakeAppCheckProvider(token = null))
        val appCheckFailure = noAppCheckClient.verifyAdminAccess()
        assertTrue(appCheckFailure is CloudflareApiResult.Failure)
        assertEquals(0, server.requestCount)
    }

    @Test
    fun authenticatedEndpoint_refreshesIdTokenOnceOn401_andNeverLogsSecretsInExceptions() = runTest {
        val authProvider = FakeAuthTokenProvider(
            initialToken = "SENSITIVE_EXPIRED_JWT_ABC123",
            refreshedToken = "SENSITIVE_FRESH_JWT_XYZ789"
        )
        server.enqueue(
            MockResponse().setResponseCode(401).setBody(
                """{"error":{"code":"unauthenticated","message":"Token expired"}}"""
            )
        )
        server.enqueue(
            MockResponse().setResponseCode(200).setBody(
                """{"authorized":true,"uid":"R5idvX3ZhUUieWCi0mYFCESwPSA3","username":"Aizel","admin":true,"role":"admin","isInitialAdmin":true}"""
            )
        )

        val client = createClient(authProvider = authProvider)
        val result = client.verifyAdminAccess()
        assertTrue(result is CloudflareApiResult.Success)
        assertEquals(1, authProvider.refreshCalls)
        assertEquals(2, server.requestCount)

        val req1 = server.takeRequest()
        assertEquals("Bearer SENSITIVE_EXPIRED_JWT_ABC123", req1.getHeader("Authorization"))
        assertEquals("appcheck_token_secret", req1.getHeader("X-Firebase-AppCheck"))

        val req2 = server.takeRequest()
        assertEquals("Bearer SENSITIVE_FRESH_JWT_XYZ789", req2.getHeader("Authorization"))

        // Verify persistent 401 never exposes tokens in error message/toString
        server.enqueue(
            MockResponse().setResponseCode(401).setBody(
                """{"error":{"code":"unauthenticated","message":"Session invalid"}}"""
            )
        )
        server.enqueue(
            MockResponse().setResponseCode(401).setBody(
                """{"error":{"code":"unauthenticated","message":"Session invalid"}}"""
            )
        )
        val secondAttempt = client.verifyAdminAccess()
        assertTrue(secondAttempt is CloudflareApiResult.Failure)
        val err = (secondAttempt as CloudflareApiResult.Failure).error
        assertEquals(401, err.httpStatus)
        assertFalse(err.message.contains("SENSITIVE_"))
        assertFalse(err.toString().contains("SENSITIVE_"))
    }

    @Test
    fun errorMapping_coversAllStandardStatusCodesAndCheckpoint() = runTest {
        val client = createClient()
        val statusExpectations = listOf(
            400 to "invalid-argument",
            403 to "permission-denied",
            404 to "not-found",
            409 to "already-exists",
            412 to "failed-precondition",
            429 to "resource-exhausted",
            500 to "internal",
            503 to "unavailable"
        )
        for ((status, code) in statusExpectations) {
            server.enqueue(
                MockResponse().setResponseCode(status).setBody(
                    """{"error":{"code":"$code","message":"Msg $status"}}"""
                )
            )
            val res = client.deleteSeries(DeleteSeriesRequest("series_1"))
            assertTrue(res is CloudflareApiResult.Failure)
            val err = (res as CloudflareApiResult.Failure).error
            assertEquals(status, err.httpStatus)
            assertEquals(code, err.code)
            assertEquals("Msg $status", err.message)
        }

        // Verify cascade checkpoint extraction on 503 FAILED_RETRYABLE
        server.enqueue(
            MockResponse().setResponseCode(503).setBody(
                """{"error":{"code":"unavailable","message":"Retry chunk"},"deleted":false,"completed":false,"status":"FAILED_RETRYABLE","retryable":true,"contentId":"c1","jobId":"job_1","stage":"comments","cursor":"cur_2","totalDeletedCount":42}"""
            )
        )
        val retryRes = client.deleteContentCascade(DeleteContentCascadeRequest(contentId = "c1"))
        assertTrue(retryRes is CloudflareApiResult.Failure)
        val cp = (retryRes as CloudflareApiResult.Failure).error.cascadeCheckpoint
        assertEquals("job_1", cp?.jobId)
        assertEquals("FAILED_RETRYABLE", cp?.status)
        assertEquals("comments", cp?.stage)
        assertEquals("cur_2", cp?.cursor)
        assertEquals(true, cp?.retryable)
        assertEquals(42L, cp?.totalDeletedCount)
    }

    @Test
    fun socketTimeout_doesNotRetryPost_andMarksAmbiguous() = runTest {
        val client = createClient(readTimeoutSeconds = 1L)
        server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.NO_RESPONSE))

        val res = client.approvePaymentOrder(PaymentOrderActionRequest(orderId = "ord_1", reviewNote = "ok"))
        assertTrue(res is CloudflareApiResult.Failure)
        val err = (res as CloudflareApiResult.Failure).error
        assertTrue(err.isAmbiguousNetworkError)
        assertEquals("deadline-exceeded", err.code)
        assertEquals(1, server.requestCount)
    }

    @Test
    fun all25Endpoints_hitExpectedPathsAndDeserialize() = runTest {
        val client = createClient()
        val expectedResponses = listOf<Pair<String, String>>(
            "/api/v1/auth/register-username" to """{"created":true,"uid":"u1","username":"reader1","customToken":"ct1"}""",
            "/api/v1/auth/signin-username" to """{"customToken":"ct2","username":"reader1"}""",
            "/api/v1/auth/claim-username" to """{"claimed":true,"username":"reader1","usernameLower":"reader1"}""",
            "/api/v1/auth/reset-password-username" to """{"accepted":true}""",
            "/api/v1/admin/bootstrap" to """{"bootstrapped":true,"uid":"R5idvX3ZhUUieWCi0mYFCESwPSA3","username":"Aizel","email":"lwin09528@gmail.com","admin":true,"role":"admin"}""",
            "/api/v1/admin/verify-access" to """{"authorized":true,"uid":"R5idvX3ZhUUieWCi0mYFCESwPSA3","username":"Aizel","admin":true,"role":"admin","isInitialAdmin":true}""",
            "/api/v1/admin/update-role" to """{"revoked":true,"targetUid":"u2","admin":false,"role":"user"}""",
            "/api/v1/admin/revoke-role" to """{"revoked":true,"targetUid":"u2","admin":false,"role":"user"}""",
            "/api/v1/admin/update-user-status" to """{"updated":true,"targetUid":"u2","accountStatus":"RESTRICTED"}""",
            "/api/v1/media/cloudinary-upload-signature" to """{"cloudName":"do95w9n91","apiKey":"k","timestamp":1700000000,"expiresAt":1899999999,"folder":"youthverse/covers","resourceType":"image","publicId":"p1","signature":"sig"}""",
            "/api/v1/media/payment-receipt-signature" to """{"cloudName":"do95w9n91","apiKey":"k","timestamp":1700000000,"expiresAt":1899999999,"folder":"youthverse/payments","resourceType":"image","publicId":"p2","signature":"sig"}""",
            "/api/v1/admin/create-series" to """{"created":true,"contentId":"c1"}""",
            "/api/v1/admin/update-series" to """{"updated":true,"contentId":"c1"}""",
            "/api/v1/admin/delete-series" to """{"deleted":true,"contentId":"c1","deletedRefsCount":2}""",
            "/api/v1/admin/create-chapter" to """{"created":true,"contentId":"c1","chapterId":"ch1"}""",
            "/api/v1/admin/update-chapter" to """{"updated":true,"contentId":"c1","chapterId":"ch1"}""",
            "/api/v1/admin/delete-chapter" to """{"deleted":true,"contentId":"c1","chapterId":"ch1"}""",
            "/api/v1/admin/approve-payment-order" to """{"approved":true,"orderId":"o1","userId":"u1","packageId":"pkg1","amountMmk":3000,"coinsGranted":100,"balanceBefore":0,"balanceAfter":100}""",
            "/api/v1/admin/reject-payment-order" to """{"rejected":true,"orderId":"o1","userId":"u1","reviewNote":"Invalid"}""",
            "/api/v1/admin/update-user-coins" to """{"updated":true,"idempotentReplay":false,"transactionId":"tx1","idempotencyKey":"k1","targetUid":"u1","deltaCoins":50,"balanceBefore":100,"balanceAfter":150}""",
            "/api/v1/coins/unlock-chapter" to """{"unlocked":true,"alreadyUnlocked":false,"isFree":false,"contentId":"c1","chapterId":"ch1","coinCost":10,"balanceAfter":140,"contentType":"NOVEL","textContent":"Hello"}""",
            "/api/v1/admin/update-app-settings" to """{"updated":true,"documentPath":"appSettings/config","updatedFields":["maintenanceMode"]}""",
            "/api/v1/admin/upsert-coin-package" to """{"saved":true,"created":true,"packageId":"pkg1","name":"Starter","coins":100,"bonusCoins":10,"priceMmk":3000,"active":true,"sortOrder":3000}""",
            "/api/v1/admin/delete-coin-package" to """{"deleted":true,"packageId":"pkg1","historicalOrdersPreserved":0}""",
            "/api/v1/admin/delete-content-cascade" to """{"deleted":true,"completed":true,"status":"COMPLETED","contentId":"c1","jobId":"j1","stage":"completed","hasMore":false,"totalDeletedCount":5}"""
        )

        expectedResponses.forEach { (_, body) ->
            server.enqueue(MockResponse().setResponseCode(200).setBody(body))
        }

        assertTrue(client.registerWithUsername(RegisterWithUsernameRequest("reader1", "r@example.com", "password123", "my")) is CloudflareApiResult.Success)
        assertTrue(client.signInWithUsername(SignInWithUsernameRequest("reader1", "password123")) is CloudflareApiResult.Success)
        assertTrue(client.claimUsername(ClaimUsernameRequest("reader1")) is CloudflareApiResult.Success)
        assertTrue(client.requestPasswordResetByUsername(ResetPasswordByUsernameRequest("reader1")) is CloudflareApiResult.Success)
        assertTrue(client.bootstrapInitialAdmin() is CloudflareApiResult.Success)
        assertTrue(client.verifyAdminAccess() is CloudflareApiResult.Success)
        assertTrue(client.updateAdminRole(UpdateAdminRoleRequest("u2", false)) is CloudflareApiResult.Success)
        assertTrue(client.revokeAdminRole(RevokeAdminRoleRequest("u2")) is CloudflareApiResult.Success)
        assertTrue(client.updateUserAccountStatus(UpdateUserStatusRequest("u2", "RESTRICTED")) is CloudflareApiResult.Success)
        assertTrue(client.createCloudinaryUploadSignature(CloudinaryUploadSignatureRequest("youthverse/covers")) is CloudflareApiResult.Success)
        assertTrue(client.createPaymentReceiptSignature(PaymentReceiptSignatureRequest("youthverse/payments")) is CloudflareApiResult.Success)
        assertTrue(client.createSeries(SeriesUpsertRequest(null, "T", "", "", "A", "", "", "", "NOVEL", emptyList(), "my", "ONGOING", true, true, false, 0)) is CloudflareApiResult.Success)
        assertTrue(client.updateSeries(SeriesUpsertRequest("c1", "T", "", "", "A", "", "", "", "NOVEL", emptyList(), "my", "ONGOING", true, true, false, 0)) is CloudflareApiResult.Success)
        assertTrue(client.deleteSeries(DeleteSeriesRequest("c1")) is CloudflareApiResult.Success)
        assertTrue(client.createChapter(ChapterUpsertRequest("c1", null, 1.0, "Ch1", "NOVEL", "Hi", emptyList(), true, false, 0)) is CloudflareApiResult.Success)
        assertTrue(client.updateChapter(ChapterUpsertRequest("c1", "ch1", 1.0, "Ch1", "NOVEL", "Hi", emptyList(), true, false, 0)) is CloudflareApiResult.Success)
        assertTrue(client.deleteChapter(ChapterDeleteRequest("c1", "ch1")) is CloudflareApiResult.Success)
        assertTrue(client.approvePaymentOrder(PaymentOrderActionRequest("o1", "Verified")) is CloudflareApiResult.Success)
        assertTrue(client.rejectPaymentOrder(PaymentOrderActionRequest("o1", "Invalid")) is CloudflareApiResult.Success)
        assertTrue(client.updateUserCoins(UpdateUserCoinsRequest("u1", "k1", 50, "Bonus")) is CloudflareApiResult.Success)
        assertTrue(client.unlockPremiumChapter(UnlockChapterRequest("c1", "ch1")) is CloudflareApiResult.Success)
        assertTrue(client.updateAppSettings(UpdateAppSettingsRequest(maintenanceMode = AppSettings().maintenanceMode)) is CloudflareApiResult.Success)
        assertTrue(client.upsertCoinPackage(UpsertCoinPackageRequest("pkg1", name = "Starter", coins = 100, bonusCoins = 10, priceMmk = 3000, active = true, sortOrder = 3000)) is CloudflareApiResult.Success)
        assertTrue(client.deleteCoinPackage(DeleteCoinPackageRequest("pkg1")) is CloudflareApiResult.Success)
        assertTrue(client.deleteContentCascade(DeleteContentCascadeRequest("c1")) is CloudflareApiResult.Success)

        val actualPaths = (0 until 25).map {
            val req = server.takeRequest()
            assertEquals("POST", req.method)
            req.path!!
        }
        assertEquals(expectedResponses.map { it.first }, actualPaths)
    }
}
