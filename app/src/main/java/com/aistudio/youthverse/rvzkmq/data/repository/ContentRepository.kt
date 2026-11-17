package com.aistudio.youthverse.rvzkmq.data.repository

import android.content.Context
import com.aistudio.youthverse.rvzkmq.R
import com.aistudio.youthverse.rvzkmq.data.OperationType
import com.aistudio.youthverse.rvzkmq.data.handleFirestoreError
import com.aistudio.youthverse.rvzkmq.data.model.ChapterItem
import com.aistudio.youthverse.rvzkmq.data.model.ContentItem
import com.aistudio.youthverse.rvzkmq.data.remote.cloudflare.CloudflareApiClient
import com.aistudio.youthverse.rvzkmq.data.remote.cloudflare.CloudflareApiResult
import com.aistudio.youthverse.rvzkmq.data.remote.cloudflare.CloudflareBackendProvider
import com.aistudio.youthverse.rvzkmq.data.remote.cloudflare.DeleteContentCascadeRequest
import com.google.firebase.firestore.FieldValue
import com.google.firebase.firestore.FirebaseFirestore
import com.google.firebase.firestore.Query
import com.google.firebase.functions.FirebaseFunctions
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.tasks.await

enum class CascadeDeletionPhase {
    STARTING,
    IN_PROGRESS,
    RETRYING,
    COMPLETED,
    FAILED
}

data class CascadeDeletionProgress(
    val contentId: String,
    val jobId: String? = null,
    val stage: String = "",
    val cursor: String? = null,
    val phase: CascadeDeletionPhase = CascadeDeletionPhase.STARTING,
    val totalDeletedCount: Long = 0L,
    val completed: Boolean = false,
    val message: String? = null
)

class ContentRepository(
    private val db: FirebaseFirestore?,
    private val functionsProvider: () -> FirebaseFunctions,
    private val clientProvider: () -> CloudflareApiClient = { CloudflareBackendProvider.getOrCreateClient() },
    private val useCloudflareBackend: () -> Boolean = { CloudflareBackendProvider.isCloudflareEnabled() },
    private val retryDelayMsProvider: (Int) -> Long = { attempt -> 500L * (attempt + 1) },
    private val maxRetryableFailures: Int = 4,
    private val maxChunks: Int = 250
) {

    constructor(db: FirebaseFirestore) : this(
        db = db,
        functionsProvider = { FirebaseFunctions.getInstance("us-central1") }
    )

    constructor(context: Context) : this(
        db = FirebaseFirestore.getInstance(
            context.applicationContext.getString(R.string.firestore_database_id)
        )
    )

    private val _deletionProgress = MutableStateFlow<CascadeDeletionProgress?>(null)
    val deletionProgress: StateFlow<CascadeDeletionProgress?> = _deletionProgress.asStateFlow()

    fun clearDeletionProgress() {
        _deletionProgress.value = null
    }

    fun observePublishedContent(contentType: String? = null, genre: String? = null): Flow<List<ContentItem>> = callbackFlow {
        val firestore = db ?: run {
            trySend(emptyList())
            close()
            return@callbackFlow
        }
        var query: Query = firestore.collection("content")
            .whereEqualTo("published", true)
            .whereEqualTo("visibility", true)

        if (!contentType.isNullOrBlank() && contentType != "ALL") {
            query = query.whereEqualTo("contentType", contentType)
        }
        if (!genre.isNullOrBlank() && genre != "ALL") {
            query = query.whereArrayContains("genres", genre)
        }

        val registration = query.addSnapshotListener { snapshot, error ->
            if (error != null) {
                handleFirestoreError(error, OperationType.LIST, "content")
                close(error)
                return@addSnapshotListener
            }
            val items = snapshot?.toObjects(ContentItem::class.java) ?: emptyList()
            trySend(items)
        }
        awaitClose { registration.remove() }
    }

    fun observeAllContentForAdmin(): Flow<List<ContentItem>> = callbackFlow {
        val firestore = db ?: run {
            trySend(emptyList())
            close()
            return@callbackFlow
        }
        val query = firestore.collection("content")
        val registration = query.addSnapshotListener { snapshot, error ->
            if (error != null) {
                handleFirestoreError(error, OperationType.LIST, "content")
                close(error)
                return@addSnapshotListener
            }
            val items = snapshot?.toObjects(ContentItem::class.java) ?: emptyList()
            trySend(items)
        }
        awaitClose { registration.remove() }
    }

    suspend fun getContent(id: String): Result<ContentItem?> {
        val firestore = db ?: return Result.failure(IllegalStateException("Database unavailable."))
        val docRef = firestore.collection("content").document(id)
        return try {
            val snapshot = docRef.get().await()
            val item = snapshot.toObject(ContentItem::class.java)
            Result.success(item)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            handleFirestoreError(e, OperationType.GET, docRef.path)
            Result.failure(e)
        }
    }

    fun observeChapters(contentId: String, adminMode: Boolean = false): Flow<List<ChapterItem>> = callbackFlow {
        val firestore = db ?: run {
            trySend(emptyList())
            close()
            return@callbackFlow
        }
        var query = firestore.collection("content").document(contentId).collection("chapters")
            .orderBy("chapterNumber", Query.Direction.ASCENDING)

        if (!adminMode) {
            query = query.whereEqualTo("published", true)
        }

        val registration = query.addSnapshotListener { snapshot, error ->
            if (error != null) {
                handleFirestoreError(error, OperationType.LIST, "content/$contentId/chapters")
                close(error)
                return@addSnapshotListener
            }
            val items = snapshot?.toObjects(ChapterItem::class.java) ?: emptyList()
            trySend(items)
        }
        awaitClose { registration.remove() }
    }

    suspend fun getChapter(contentId: String, chapterId: String): Result<ChapterItem?> {
        val firestore = db ?: return Result.failure(IllegalStateException("Database unavailable."))
        val docRef = firestore.collection("content").document(contentId).collection("chapters").document(chapterId)
        return try {
            val snapshot = docRef.get().await()
            val item = snapshot.toObject(ChapterItem::class.java)
            if (item != null && item.isPremium && item.coinCost > 0L) {
                val bodyRef = firestore.collection("content").document(contentId)
                    .collection("chapterBodies").document(chapterId)
                val bodySnapshot = bodyRef.get().await()
                if (bodySnapshot.exists()) {
                    val bodyText = bodySnapshot.getString("textContent").orEmpty()
                    @Suppress("UNCHECKED_CAST")
                    val bodyImages = (bodySnapshot.get("imageUrls") as? List<String>).orEmpty()
                    return Result.success(
                        item.copy(
                            textContent = bodyText.ifBlank { item.textContent },
                            imageUrls = if (bodyImages.isNotEmpty()) bodyImages else item.imageUrls
                        )
                    )
                }
            }
            Result.success(item)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            handleFirestoreError(e, OperationType.GET, docRef.path)
            Result.failure(e)
        }
    }

    suspend fun createContent(item: ContentItem): Result<String> {
        val firestore = db ?: return Result.failure(IllegalStateException("Database unavailable."))
        val docRef = firestore.collection("content").document()
        val payload = hashMapOf<String, Any>(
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
            "defaultCoinCost" to item.defaultCoinCost,
            "ratingAverage" to item.ratingAverage,
            "ratingCount" to item.ratingCount,
            "publishedChapterCount" to item.publishedChapterCount,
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

    suspend fun updateContent(item: ContentItem): Result<Unit> {
        if (item.id.isBlank()) return Result.failure(IllegalArgumentException("Item ID is required for update"))
        val firestore = db ?: return Result.failure(IllegalStateException("Database unavailable."))
        val docRef = firestore.collection("content").document(item.id)
        val payload = hashMapOf<String, Any>(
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
            "defaultCoinCost" to item.defaultCoinCost,
            "ratingAverage" to item.ratingAverage,
            "ratingCount" to item.ratingCount,
            "publishedChapterCount" to item.publishedChapterCount,
            "updatedAt" to FieldValue.serverTimestamp()
        )
        return try {
            docRef.update(payload).await()
            Result.success(Unit)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            handleFirestoreError(e, OperationType.UPDATE, docRef.path)
            Result.failure(e)
        }
    }

    suspend fun deleteContent(contentId: String): Result<Unit> {
        return deleteContentCascade(contentId).map { Unit }
    }

    suspend fun deleteContentCascade(
        contentId: String,
        chunkSize: Int? = null,
        maxDocuments: Int? = null,
        onProgress: (CascadeDeletionProgress) -> Unit = {}
    ): Result<CascadeDeletionProgress> {
        val cleanId = contentId.trim()
        if (cleanId.isBlank() || cleanId.length > 128 || !cleanId.matches(Regex("^[A-Za-z0-9_-]+$"))) {
            return Result.failure(IllegalArgumentException("A valid content ID is required"))
        }

        fun publish(progress: CascadeDeletionProgress) {
            _deletionProgress.value = progress
            onProgress(progress)
        }

        if (!useCloudflareBackend()) {
            val docPath = "content/$cleanId"
            publish(CascadeDeletionProgress(contentId = cleanId, phase = CascadeDeletionPhase.STARTING, stage = "legacy"))
            return try {
                functionsProvider()
                    .getHttpsCallable("deleteContentCascade")
                    .call(mapOf("contentId" to cleanId)).await()
                val completed = CascadeDeletionProgress(
                    contentId = cleanId,
                    phase = CascadeDeletionPhase.COMPLETED,
                    stage = "completed",
                    completed = true
                )
                publish(completed)
                Result.success(completed)
            } catch (e: CancellationException) {
                publish(CascadeDeletionProgress(contentId = cleanId, phase = CascadeDeletionPhase.FAILED, message = "Cancelled"))
                throw e
            } catch (e: Exception) {
                handleFirestoreError(e, OperationType.DELETE, docPath)
                publish(CascadeDeletionProgress(contentId = cleanId, phase = CascadeDeletionPhase.FAILED, message = e.message))
                Result.failure(e)
            }
        }

        var currentJobId: String? = null
        var currentCursor: String? = null
        var totalDeleted = 0L
        var lastStage = "initializing"
        var retryCount = 0
        var chunkIndex = 0

        publish(
            CascadeDeletionProgress(
                contentId = cleanId,
                phase = CascadeDeletionPhase.STARTING,
                stage = lastStage
            )
        )

        try {
            while (chunkIndex < maxChunks) {
                currentCoroutineContext().ensureActive()
                val response = clientProvider().deleteContentCascade(
                    DeleteContentCascadeRequest(
                        contentId = cleanId,
                        jobId = currentJobId,
                        cursor = currentCursor,
                        chunkSize = chunkSize,
                        maxDocuments = maxDocuments
                    )
                )

                when (response) {
                    is CloudflareApiResult.Success -> {
                        val data = response.data
                        retryCount = 0
                        currentJobId = data.jobId ?: currentJobId
                        currentCursor = data.cursor
                        if (data.stage.isNotBlank()) {
                            lastStage = data.stage
                        }
                        totalDeleted = maxOf(totalDeleted, data.totalDeletedCount)

                        if (data.completed && data.deleted) {
                            val finished = CascadeDeletionProgress(
                                contentId = cleanId,
                                jobId = currentJobId,
                                stage = lastStage,
                                cursor = currentCursor,
                                phase = CascadeDeletionPhase.COMPLETED,
                                totalDeletedCount = totalDeleted,
                                completed = true
                            )
                            publish(finished)
                            return Result.success(finished)
                        }

                        if (data.status == "IN_PROGRESS" || data.hasMore) {
                            chunkIndex++
                            publish(
                                CascadeDeletionProgress(
                                    contentId = cleanId,
                                    jobId = currentJobId,
                                    stage = lastStage,
                                    cursor = currentCursor,
                                    phase = CascadeDeletionPhase.IN_PROGRESS,
                                    totalDeletedCount = totalDeleted,
                                    completed = false
                                )
                            )
                            continue
                        }

                        val incompleteError = IllegalStateException(
                            "Cascade deletion ended in unexpected state (${data.status})."
                        )
                        publish(
                            CascadeDeletionProgress(
                                contentId = cleanId,
                                jobId = currentJobId,
                                stage = lastStage,
                                cursor = currentCursor,
                                phase = CascadeDeletionPhase.FAILED,
                                totalDeletedCount = totalDeleted,
                                completed = false,
                                message = incompleteError.message
                            )
                        )
                        return Result.failure(incompleteError)
                    }

                    is CloudflareApiResult.Failure -> {
                        val err = response.error
                        err.cascadeCheckpoint?.let { checkpoint ->
                            currentJobId = checkpoint.jobId ?: currentJobId
                            if (checkpoint.cursor != null) {
                                currentCursor = checkpoint.cursor
                            }
                            checkpoint.stage?.takeIf { it.isNotBlank() }?.let { lastStage = it }
                            totalDeleted = maxOf(totalDeleted, checkpoint.totalDeletedCount)
                        }

                        val canRetry = err.isRetryable || err.cascadeCheckpoint?.retryable == true
                        if (canRetry && retryCount < maxRetryableFailures) {
                            publish(
                                CascadeDeletionProgress(
                                    contentId = cleanId,
                                    jobId = currentJobId,
                                    stage = lastStage,
                                    cursor = currentCursor,
                                    phase = CascadeDeletionPhase.RETRYING,
                                    totalDeletedCount = totalDeleted,
                                    completed = false,
                                    message = err.message
                                )
                            )
                            val delayMs = retryDelayMsProvider(retryCount)
                            if (delayMs > 0L) {
                                delay(delayMs)
                            }
                            retryCount++
                            continue
                        }

                        handleFirestoreError(err, OperationType.DELETE, "content/$cleanId")
                        publish(
                            CascadeDeletionProgress(
                                contentId = cleanId,
                                jobId = currentJobId,
                                stage = lastStage,
                                cursor = currentCursor,
                                phase = CascadeDeletionPhase.FAILED,
                                totalDeletedCount = totalDeleted,
                                completed = false,
                                message = err.message
                            )
                        )
                        return Result.failure(err)
                    }
                }
            }

            val limitError = IllegalStateException(
                "Cascade deletion reached the chunk limit ($maxChunks). Resume later to finish remaining documents."
            )
            publish(
                CascadeDeletionProgress(
                    contentId = cleanId,
                    jobId = currentJobId,
                    stage = lastStage,
                    cursor = currentCursor,
                    phase = CascadeDeletionPhase.FAILED,
                    totalDeletedCount = totalDeleted,
                    completed = false,
                    message = limitError.message
                )
            )
            return Result.failure(limitError)
        } catch (e: CancellationException) {
            publish(
                CascadeDeletionProgress(
                    contentId = cleanId,
                    jobId = currentJobId,
                    stage = lastStage,
                    cursor = currentCursor,
                    phase = CascadeDeletionPhase.FAILED,
                    totalDeletedCount = totalDeleted,
                    completed = false,
                    message = "Deletion cancelled before completion."
                )
            )
            throw e
        }
    }

    suspend fun createChapter(chapter: ChapterItem): Result<String> {
        if (chapter.contentId.isBlank()) {
            return Result.failure(IllegalArgumentException("Content ID is required"))
        }
        val firestore = db ?: return Result.failure(IllegalStateException("Database unavailable."))
        val parentRef = firestore.collection("content").document(chapter.contentId)
        val docRef = parentRef.collection("chapters").document()
        val bodyRef = parentRef.collection("chapterBodies").document(docRef.id)
        val storeProtectedBody = chapter.isPremium && chapter.coinCost > 0L
        val payload = hashMapOf<String, Any>(
            "contentId" to chapter.contentId,
            "chapterNumber" to chapter.chapterNumber,
            "title" to chapter.title,
            "contentType" to chapter.contentType,
            "textContent" to if (storeProtectedBody) "" else chapter.textContent,
            "imageUrls" to if (storeProtectedBody) emptyList<String>() else chapter.imageUrls,
            "published" to chapter.published,
            "isPremium" to chapter.isPremium,
            "coinCost" to if (chapter.isPremium) chapter.coinCost else 0L,
            "createdAt" to FieldValue.serverTimestamp(),
            "updatedAt" to FieldValue.serverTimestamp()
        )
        return try {
            db.runTransaction { transaction ->
                val parent = transaction.get(parentRef)
                require(parent.exists()) { "Parent content does not exist" }
                transaction.set(docRef, payload)
                if (storeProtectedBody) {
                    transaction.set(
                        bodyRef,
                        hashMapOf<String, Any>(
                            "contentId" to chapter.contentId,
                            "chapterId" to docRef.id,
                            "textContent" to chapter.textContent,
                            "imageUrls" to chapter.imageUrls,
                            "updatedAt" to FieldValue.serverTimestamp()
                        )
                    )
                }
                if (chapter.published) {
                    transaction.update(parentRef, "publishedChapterCount", FieldValue.increment(1))
                }
                docRef.id
            }.await().let { Result.success(it) }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            handleFirestoreError(e, OperationType.CREATE, docRef.path)
            Result.failure(e)
        }
    }

    suspend fun updateChapter(chapter: ChapterItem): Result<Unit> {
        if (chapter.id.isBlank() || chapter.contentId.isBlank()) {
            return Result.failure(IllegalArgumentException("Chapter and content IDs are required for update"))
        }
        val firestore = db ?: return Result.failure(IllegalStateException("Database unavailable."))
        val parentRef = firestore.collection("content").document(chapter.contentId)
        val docRef = parentRef.collection("chapters").document(chapter.id)
        val bodyRef = parentRef.collection("chapterBodies").document(chapter.id)
        val storeProtectedBody = chapter.isPremium && chapter.coinCost > 0L
        val payload = hashMapOf<String, Any>(
            "chapterNumber" to chapter.chapterNumber,
            "title" to chapter.title,
            "contentType" to chapter.contentType,
            "textContent" to if (storeProtectedBody) "" else chapter.textContent,
            "imageUrls" to if (storeProtectedBody) emptyList<String>() else chapter.imageUrls,
            "published" to chapter.published,
            "isPremium" to chapter.isPremium,
            "coinCost" to if (chapter.isPremium) chapter.coinCost else 0L,
            "updatedAt" to FieldValue.serverTimestamp()
        )
        return try {
            firestore.runTransaction { transaction ->
                val existing = transaction.get(docRef)
                require(existing.exists()) { "Chapter does not exist" }
                val wasPublished = existing.getBoolean("published") == true
                transaction.update(docRef, payload)
                if (storeProtectedBody) {
                    transaction.set(
                        bodyRef,
                        hashMapOf<String, Any>(
                            "contentId" to chapter.contentId,
                            "chapterId" to chapter.id,
                            "textContent" to chapter.textContent,
                            "imageUrls" to chapter.imageUrls,
                            "updatedAt" to FieldValue.serverTimestamp()
                        )
                    )
                } else {
                    transaction.delete(bodyRef)
                }
                if (wasPublished != chapter.published) {
                    val delta = if (chapter.published) 1L else -1L
                    transaction.update(parentRef, "publishedChapterCount", FieldValue.increment(delta))
                }
                Unit
            }.await()
            Result.success(Unit)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            handleFirestoreError(e, OperationType.UPDATE, docRef.path)
            Result.failure(e)
        }
    }

    suspend fun deleteChapter(contentId: String, chapterId: String): Result<Unit> {
        if (contentId.isBlank() || chapterId.isBlank()) {
            return Result.failure(IllegalArgumentException("Content and chapter IDs are required"))
        }
        val firestore = db ?: return Result.failure(IllegalStateException("Database unavailable."))
        val parentRef = firestore.collection("content").document(contentId)
        val docRef = parentRef.collection("chapters").document(chapterId)
        val bodyRef = parentRef.collection("chapterBodies").document(chapterId)
        return try {
            firestore.runTransaction { transaction ->
                val existing = transaction.get(docRef)
                if (existing.exists()) {
                    val wasPublished = existing.getBoolean("published") == true
                    transaction.delete(docRef)
                    transaction.delete(bodyRef)
                    if (wasPublished) {
                        transaction.update(parentRef, "publishedChapterCount", FieldValue.increment(-1))
                    }
                }
                Unit
            }.await()
            Result.success(Unit)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            handleFirestoreError(e, OperationType.DELETE, docRef.path)
            Result.failure(e)
        }
    }

}
