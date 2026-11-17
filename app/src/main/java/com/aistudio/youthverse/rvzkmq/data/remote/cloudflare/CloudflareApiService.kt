package com.aistudio.youthverse.rvzkmq.data.remote.cloudflare

import retrofit2.Response
import retrofit2.http.Body
import retrofit2.http.GET
import retrofit2.http.POST

@Retention(AnnotationRetention.RUNTIME)
@Target(AnnotationTarget.FUNCTION)
annotation class PublicEndpoint

@Retention(AnnotationRetention.RUNTIME)
@Target(AnnotationTarget.FUNCTION)
annotation class NoAppCheck

interface CloudflareApiService {

    @PublicEndpoint
    @NoAppCheck
    @GET("api/v1/health")
    suspend fun getHealth(): Response<HealthResponse>

    // ==================== Auth & Username Identity (4) ====================

    @PublicEndpoint
    @POST("api/v1/auth/register-username")
    suspend fun registerWithUsername(
        @Body body: RegisterWithUsernameRequest
    ): Response<RegisterWithUsernameResponse>

    @PublicEndpoint
    @POST("api/v1/auth/signin-username")
    suspend fun signInWithUsername(
        @Body body: SignInWithUsernameRequest
    ): Response<SignInWithUsernameResponse>

    @POST("api/v1/auth/claim-username")
    suspend fun claimUsername(
        @Body body: ClaimUsernameRequest
    ): Response<ClaimUsernameResponse>

    @PublicEndpoint
    @POST("api/v1/auth/reset-password-username")
    suspend fun requestPasswordResetByUsername(
        @Body body: ResetPasswordByUsernameRequest
    ): Response<ResetPasswordByUsernameResponse>

    // ==================== Admin Identity & Account Status (5) ====================

    @POST("api/v1/admin/bootstrap")
    suspend fun bootstrapInitialAdmin(
        @Body body: EmptyRequest = EmptyRequest()
    ): Response<BootstrapInitialAdminResponse>

    @POST("api/v1/admin/verify-access")
    suspend fun verifyAdminAccess(
        @Body body: EmptyRequest = EmptyRequest()
    ): Response<VerifyAdminAccessResponse>

    @POST("api/v1/admin/update-role")
    suspend fun updateAdminRole(
        @Body body: UpdateAdminRoleRequest
    ): Response<AdminRoleMutationResponse>

    @POST("api/v1/admin/revoke-role")
    suspend fun revokeAdminRole(
        @Body body: RevokeAdminRoleRequest
    ): Response<AdminRoleMutationResponse>

    @POST("api/v1/admin/update-user-status")
    suspend fun updateUserAccountStatus(
        @Body body: UpdateUserStatusRequest
    ): Response<UpdateUserStatusResponse>

    // ==================== Cloudinary Signing (2) ====================

    @POST("api/v1/media/cloudinary-upload-signature")
    suspend fun createCloudinaryUploadSignature(
        @Body body: CloudinaryUploadSignatureRequest
    ): Response<CloudinarySignatureResponse>

    @POST("api/v1/media/payment-receipt-signature")
    suspend fun createPaymentReceiptSignature(
        @Body body: PaymentReceiptSignatureRequest
    ): Response<CloudinarySignatureResponse>

    // ==================== Catalog Series & Chapters (6) ====================

    @POST("api/v1/admin/create-series")
    suspend fun createSeries(
        @Body body: SeriesUpsertRequest
    ): Response<SeriesMutationResponse>

    @POST("api/v1/admin/update-series")
    suspend fun updateSeries(
        @Body body: SeriesUpsertRequest
    ): Response<SeriesMutationResponse>

    @POST("api/v1/admin/delete-series")
    suspend fun deleteSeries(
        @Body body: DeleteSeriesRequest
    ): Response<SeriesMutationResponse>

    @POST("api/v1/admin/create-chapter")
    suspend fun createChapter(
        @Body body: ChapterUpsertRequest
    ): Response<ChapterMutationResponse>

    @POST("api/v1/admin/update-chapter")
    suspend fun updateChapter(
        @Body body: ChapterUpsertRequest
    ): Response<ChapterMutationResponse>

    @POST("api/v1/admin/delete-chapter")
    suspend fun deleteChapter(
        @Body body: ChapterDeleteRequest
    ): Response<ChapterMutationResponse>

    // ==================== Coins, Payments & Unlock (4) ====================

    @POST("api/v1/admin/approve-payment-order")
    suspend fun approvePaymentOrder(
        @Body body: PaymentOrderActionRequest
    ): Response<ApprovePaymentOrderResponse>

    @POST("api/v1/admin/reject-payment-order")
    suspend fun rejectPaymentOrder(
        @Body body: PaymentOrderActionRequest
    ): Response<RejectPaymentOrderResponse>

    @POST("api/v1/admin/update-user-coins")
    suspend fun updateUserCoins(
        @Body body: UpdateUserCoinsRequest
    ): Response<UpdateUserCoinsResponse>

    @POST("api/v1/coins/unlock-chapter")
    suspend fun unlockPremiumChapter(
        @Body body: UnlockChapterRequest
    ): Response<UnlockChapterResponse>

    // ==================== App Settings & Coin Packages (3) ====================

    @POST("api/v1/admin/update-app-settings")
    suspend fun updateAppSettings(
        @Body body: UpdateAppSettingsRequest
    ): Response<UpdateAppSettingsResponse>

    @POST("api/v1/admin/upsert-coin-package")
    suspend fun upsertCoinPackage(
        @Body body: UpsertCoinPackageRequest
    ): Response<UpsertCoinPackageResponse>

    @POST("api/v1/admin/delete-coin-package")
    suspend fun deleteCoinPackage(
        @Body body: DeleteCoinPackageRequest
    ): Response<DeleteCoinPackageResponse>

    // ==================== Resumable Content Cascade Deletion (1) ====================

    @POST("api/v1/admin/delete-content-cascade")
    suspend fun deleteContentCascade(
        @Body body: DeleteContentCascadeRequest
    ): Response<DeleteContentCascadeResponse>
}
