package com.aistudio.youthverse.rvzkmq.data.remote.cloudflare

import com.squareup.moshi.Moshi
import com.squareup.moshi.kotlin.reflect.KotlinJsonAdapterFactory
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import okhttp3.OkHttpClient
import retrofit2.Response
import retrofit2.Retrofit
import retrofit2.converter.moshi.MoshiConverterFactory
import java.util.concurrent.TimeUnit

class CloudflareApiClient(
    val config: CloudflareBackendConfig,
    private val authTokenProvider: CloudflareAuthTokenProvider = FirebaseAuthTokenProvider(),
    private val appCheckProvider: CloudflareAppCheckProvider = FirebaseAppCheckTokenProvider(),
    baseOkHttpClient: OkHttpClient? = null
) {
    private val tokenCoordinator = CloudflareTokenCoordinator(
        authTokenProvider = authTokenProvider,
        appCheckProvider = appCheckProvider
    )

    private val moshi: Moshi = Moshi.Builder()
        .addLast(KotlinJsonAdapterFactory())
        .build()

    val okHttpClient: OkHttpClient = (baseOkHttpClient?.newBuilder() ?: OkHttpClient.Builder())
        .connectTimeout(config.connectTimeoutSeconds, TimeUnit.SECONDS)
        .readTimeout(config.readTimeoutSeconds, TimeUnit.SECONDS)
        .writeTimeout(config.writeTimeoutSeconds, TimeUnit.SECONDS)
        .retryOnConnectionFailure(false)
        .addInterceptor(CloudflareAppCheckInterceptor(tokenCoordinator))
        .addInterceptor(CloudflareAuthInterceptor(tokenCoordinator))
        .build()

    private val serviceDelegate: Lazy<CloudflareApiService> = lazy {
        val baseUrl = config.validatedBaseUrl()
        Retrofit.Builder()
            .baseUrl(baseUrl)
            .client(okHttpClient)
            .addConverterFactory(MoshiConverterFactory.create(moshi))
            .build()
            .create(CloudflareApiService::class.java)
    }

    val service: CloudflareApiService
        get() = serviceDelegate.value

    // ==================== Health ====================

    suspend fun getHealth(): CloudflareApiResult<HealthResponse> = execute(
        requiresAuth = false,
        requiresAppCheck = false,
        allowUnauthorizedRefreshRetry = false
    ) { getHealth() }

    // ==================== Auth & Username Identity ====================

    suspend fun registerWithUsername(
        request: RegisterWithUsernameRequest
    ): CloudflareApiResult<RegisterWithUsernameResponse> = execute(
        requiresAuth = false,
        requiresAppCheck = true
    ) { registerWithUsername(request) }

    suspend fun signInWithUsername(
        request: SignInWithUsernameRequest
    ): CloudflareApiResult<SignInWithUsernameResponse> = execute(
        requiresAuth = false,
        requiresAppCheck = true
    ) { signInWithUsername(request) }

    suspend fun claimUsername(
        request: ClaimUsernameRequest
    ): CloudflareApiResult<ClaimUsernameResponse> = execute(
        requiresAuth = true,
        requiresAppCheck = true
    ) { claimUsername(request) }

    suspend fun requestPasswordResetByUsername(
        request: ResetPasswordByUsernameRequest
    ): CloudflareApiResult<ResetPasswordByUsernameResponse> = execute(
        requiresAuth = false,
        requiresAppCheck = true
    ) { requestPasswordResetByUsername(request) }

    // ==================== Admin Identity & Account Status ====================

    suspend fun bootstrapInitialAdmin(): CloudflareApiResult<BootstrapInitialAdminResponse> = execute(
        requiresAuth = true,
        requiresAppCheck = true
    ) { bootstrapInitialAdmin() }

    suspend fun verifyAdminAccess(): CloudflareApiResult<VerifyAdminAccessResponse> = execute(
        requiresAuth = true,
        requiresAppCheck = true
    ) { verifyAdminAccess() }

    suspend fun updateAdminRole(
        request: UpdateAdminRoleRequest
    ): CloudflareApiResult<AdminRoleMutationResponse> = execute(
        requiresAuth = true,
        requiresAppCheck = true
    ) { updateAdminRole(request) }

    suspend fun revokeAdminRole(
        request: RevokeAdminRoleRequest
    ): CloudflareApiResult<AdminRoleMutationResponse> = execute(
        requiresAuth = true,
        requiresAppCheck = true
    ) { revokeAdminRole(request) }

    suspend fun updateUserAccountStatus(
        request: UpdateUserStatusRequest
    ): CloudflareApiResult<UpdateUserStatusResponse> = execute(
        requiresAuth = true,
        requiresAppCheck = true
    ) { updateUserAccountStatus(request) }

    // ==================== Cloudinary Signing ====================

    suspend fun createCloudinaryUploadSignature(
        request: CloudinaryUploadSignatureRequest
    ): CloudflareApiResult<CloudinarySignatureResponse> = execute(
        requiresAuth = true,
        requiresAppCheck = true
    ) { createCloudinaryUploadSignature(request) }

    suspend fun createPaymentReceiptSignature(
        request: PaymentReceiptSignatureRequest = PaymentReceiptSignatureRequest()
    ): CloudflareApiResult<CloudinarySignatureResponse> = execute(
        requiresAuth = true,
        requiresAppCheck = true
    ) { createPaymentReceiptSignature(request) }

    // ==================== Catalog Series & Chapters ====================

    suspend fun createSeries(request: SeriesUpsertRequest): CloudflareApiResult<SeriesMutationResponse> =
        execute(requiresAuth = true, requiresAppCheck = true) { createSeries(request) }

    suspend fun updateSeries(request: SeriesUpsertRequest): CloudflareApiResult<SeriesMutationResponse> =
        execute(requiresAuth = true, requiresAppCheck = true) { updateSeries(request) }

    suspend fun deleteSeries(request: DeleteSeriesRequest): CloudflareApiResult<SeriesMutationResponse> =
        execute(requiresAuth = true, requiresAppCheck = true) { deleteSeries(request) }

    suspend fun createChapter(request: ChapterUpsertRequest): CloudflareApiResult<ChapterMutationResponse> =
        execute(requiresAuth = true, requiresAppCheck = true) { createChapter(request) }

    suspend fun updateChapter(request: ChapterUpsertRequest): CloudflareApiResult<ChapterMutationResponse> =
        execute(requiresAuth = true, requiresAppCheck = true) { updateChapter(request) }

    suspend fun deleteChapter(request: ChapterDeleteRequest): CloudflareApiResult<ChapterMutationResponse> =
        execute(requiresAuth = true, requiresAppCheck = true) { deleteChapter(request) }

    // ==================== Coins, Payments & Unlock ====================

    suspend fun approvePaymentOrder(
        request: PaymentOrderActionRequest
    ): CloudflareApiResult<ApprovePaymentOrderResponse> = execute(
        requiresAuth = true,
        requiresAppCheck = true
    ) { approvePaymentOrder(request) }

    suspend fun rejectPaymentOrder(
        request: PaymentOrderActionRequest
    ): CloudflareApiResult<RejectPaymentOrderResponse> = execute(
        requiresAuth = true,
        requiresAppCheck = true
    ) { rejectPaymentOrder(request) }

    suspend fun updateUserCoins(
        request: UpdateUserCoinsRequest
    ): CloudflareApiResult<UpdateUserCoinsResponse> = execute(
        requiresAuth = true,
        requiresAppCheck = true
    ) { updateUserCoins(request) }

    suspend fun unlockPremiumChapter(
        request: UnlockChapterRequest
    ): CloudflareApiResult<UnlockChapterResponse> = execute(
        requiresAuth = true,
        requiresAppCheck = true
    ) { unlockPremiumChapter(request) }

    // ==================== App Settings & Coin Packages ====================

    suspend fun updateAppSettings(
        request: UpdateAppSettingsRequest
    ): CloudflareApiResult<UpdateAppSettingsResponse> = execute(
        requiresAuth = true,
        requiresAppCheck = true
    ) { updateAppSettings(request) }

    suspend fun upsertCoinPackage(
        request: UpsertCoinPackageRequest
    ): CloudflareApiResult<UpsertCoinPackageResponse> = execute(
        requiresAuth = true,
        requiresAppCheck = true
    ) { upsertCoinPackage(request) }

    suspend fun deleteCoinPackage(
        request: DeleteCoinPackageRequest
    ): CloudflareApiResult<DeleteCoinPackageResponse> = execute(
        requiresAuth = true,
        requiresAppCheck = true
    ) { deleteCoinPackage(request) }

    // ==================== Resumable Content Cascade Deletion ====================

    suspend fun deleteContentCascade(
        request: DeleteContentCascadeRequest
    ): CloudflareApiResult<DeleteContentCascadeResponse> = execute(
        requiresAuth = true,
        requiresAppCheck = true
    ) { deleteContentCascade(request) }

    // ==================== Centralized Safe Execution Wrapper ====================

    internal suspend fun <Res> execute(
        requiresAuth: Boolean,
        requiresAppCheck: Boolean,
        allowUnauthorizedRefreshRetry: Boolean = true,
        call: suspend CloudflareApiService.() -> Response<Res>
    ): CloudflareApiResult<Res> {
        currentCoroutineContext().ensureActive()
        val apiService = try {
            service
        } catch (e: CancellationException) {
            throw e
        } catch (e: IllegalStateException) {
            return CloudflareApiResult.Failure(
                CloudflareApiException(
                    httpStatus = 412,
                    code = "failed-precondition",
                    message = e.message ?: "Cloudflare backend configuration is invalid.",
                    cause = e
                )
            )
        }

        return try {
            tokenCoordinator.prepareTokens(
                requiresAuth = requiresAuth,
                requiresAppCheck = requiresAppCheck,
                forceRefreshAuth = false,
                forceRefreshAppCheck = false
            )

            var response = apiService.call()
            if (response.code() == 401 && allowUnauthorizedRefreshRetry) {
                val firstErrorBody = runCatching { response.errorBody()?.string() }.getOrNull()
                if (requiresAuth) {
                    val refreshed = tokenCoordinator.fetchFreshIdToken(forceRefresh = true)
                    if (!refreshed.isNullOrBlank()) {
                        currentCoroutineContext().ensureActive()
                        response = apiService.call()
                    } else {
                        return CloudflareApiResult.Failure(
                            CloudflareErrorMapper.fromHttpError(401, firstErrorBody)
                        )
                    }
                } else if (requiresAppCheck && firstErrorBody?.contains("App Check", ignoreCase = true) == true) {
                    tokenCoordinator.fetchFreshAppCheckToken(forceRefresh = true)
                    currentCoroutineContext().ensureActive()
                    response = apiService.call()
                } else {
                    return CloudflareApiResult.Failure(
                        CloudflareErrorMapper.fromHttpError(401, firstErrorBody)
                    )
                }
            }

            if (response.isSuccessful) {
                val body = response.body()
                if (body != null) {
                    CloudflareApiResult.Success(body)
                } else {
                    CloudflareApiResult.Failure(
                        CloudflareApiException(
                            httpStatus = response.code(),
                            code = "internal",
                            message = "Server returned an empty response."
                        )
                    )
                }
            } else {
                val errorBody = runCatching { response.errorBody()?.string() }.getOrNull()
                CloudflareApiResult.Failure(
                    CloudflareErrorMapper.fromHttpError(response.code(), errorBody)
                )
            }
        } catch (e: CancellationException) {
            throw e
        } catch (t: Throwable) {
            CloudflareApiResult.Failure(CloudflareErrorMapper.fromThrowable(t))
        }
    }
}
