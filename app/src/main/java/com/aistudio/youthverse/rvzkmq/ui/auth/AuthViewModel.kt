package com.aistudio.youthverse.rvzkmq.ui.auth

import android.util.Log
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import com.aistudio.youthverse.rvzkmq.data.repository.AuthRepository
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

class AuthViewModel(
    private val authRepository: AuthRepository
) : ViewModel() {

    private val _authState = MutableStateFlow<AuthState>(AuthState.Loading)
    val authState: StateFlow<AuthState> = _authState.asStateFlow()

    private val _authNotice = MutableStateFlow<String?>(null)
    val authNotice: StateFlow<String?> = _authNotice.asStateFlow()

    private val _authLanguage = MutableStateFlow(AuthLanguage.EN)
    val authLanguage: StateFlow<AuthLanguage> = _authLanguage.asStateFlow()

    private val _passwordResetState = MutableStateFlow<PasswordResetState>(PasswordResetState.Idle)
    val passwordResetState: StateFlow<PasswordResetState> = _passwordResetState.asStateFlow()

    private val authOperationMutex = Mutex()
    private var lastSyncedUid: String? = null

    init {
        observeAuthenticationState()
    }

    private fun observeAuthenticationState() {
        viewModelScope.launch {
            authRepository.observeAuthUser().collect { user ->
                // Let explicit interactive signIn / signUp / signOut finalize state transitions without racing.
                if (authOperationMutex.isLocked) return@collect

                if (user == null) {
                    lastSyncedUid = null
                    if (_authState.value !is AuthState.Error) {
                        Log.d(TAG, "stage=AUTH_STATE_TRANSITION state=SignedOut")
                        _authState.value = AuthState.SignedOut
                    }
                    return@collect
                }

                val currentState = _authState.value
                if (currentState is AuthState.SignedIn &&
                    currentState.user.uid == user.uid &&
                    currentState.profile != null
                ) {
                    return@collect
                }
                if (lastSyncedUid == user.uid && currentState is AuthState.SignedIn) {
                    return@collect
                }

                authOperationMutex.withLock {
                    val activeUser = authRepository.currentUser
                    if (activeUser == null) {
                        lastSyncedUid = null
                        _authState.value = AuthState.SignedOut
                        return@withLock
                    }

                    if (_authState.value !is AuthState.SignedIn) {
                        _authState.value = AuthState.Loading
                    }
                    val syncResult = authRepository.syncProfileForCurrentUser(_authLanguage.value.code)
                    syncResult.fold(
                        onSuccess = { (syncedUser, profile) ->
                            lastSyncedUid = syncedUser.uid
                            Log.d(TAG, "stage=AUTH_STATE_TRANSITION state=SignedIn source=SESSION_RESTORE role=${profile.role}")
                            _authState.value = AuthState.SignedIn(syncedUser, profile)
                        },
                        onFailure = { error ->
                            Log.w(TAG, "stage=AUTH_STATE_TRANSITION state=SignedIn_WITHOUT_PROFILE source=SESSION_RESTORE errorType=${error::class.simpleName}")
                            lastSyncedUid = activeUser.uid
                            _authState.value = AuthState.SignedIn(activeUser, null)
                        }
                    )
                }
            }
        }
    }

    fun setAuthLanguage(language: AuthLanguage) {
        _authLanguage.value = language
    }

    fun clearError() {
        if (_authState.value is AuthState.Error) {
            _authState.value = AuthState.SignedOut
        }
    }

    fun clearAuthNotice() {
        _authNotice.value = null
    }

    fun resetPasswordUiState() {
        _passwordResetState.value = PasswordResetState.Idle
    }

    fun signIn(identifier: String, password: String) {
        if (_authState.value is AuthState.SigningIn || _authState.value is AuthState.SigningUp) return
        _authNotice.value = null
        _authState.value = AuthState.SigningIn

        viewModelScope.launch {
            authOperationMutex.withLock {
                authRepository.signInWithUsernameOrEmail(identifier, password, _authLanguage.value.code).fold(
                    onSuccess = { (user, profile) ->
                        lastSyncedUid = user.uid
                        Log.d(TAG, "stage=AUTH_STATE_TRANSITION state=SignedIn source=USERNAME_OR_EMAIL")
                        _authState.value = AuthState.SignedIn(user, profile)
                    },
                    onFailure = { error ->
                        Log.e(TAG, "stage=AUTH_STATE_TRANSITION state=Error source=USERNAME_OR_EMAIL errorType=${error::class.simpleName}")
                        _authState.value = AuthState.Error(authRepository.mapAuthException(error))
                    }
                )
            }
        }
    }

    fun signUp(username: String, email: String, password: String, confirmPassword: String) {
        if (_authState.value is AuthState.SigningIn || _authState.value is AuthState.SigningUp) return
        _authNotice.value = null
        _authState.value = AuthState.SigningUp

        viewModelScope.launch {
            authOperationMutex.withLock {
                authRepository.signUpWithUsernameAndEmail(
                    username = username,
                    email = email,
                    password = password,
                    confirmPassword = confirmPassword,
                    preferredLanguage = _authLanguage.value.code
                ).fold(
                    onSuccess = { outcome ->
                        lastSyncedUid = outcome.user.uid
                        Log.d(TAG, "stage=AUTH_STATE_TRANSITION state=SignedIn source=USERNAME_SIGNUP")
                        _authNotice.value = if (outcome.verificationEmailSent) {
                            "Account @${outcome.profile.username.ifBlank { username.trim() }} created! Verification email sent to ${outcome.user.email ?: email.trim()}."
                        } else {
                            "Account @${outcome.profile.username.ifBlank { username.trim() }} created! Welcome to YouthVerse."
                        }
                        _authState.value = AuthState.SignedIn(outcome.user, outcome.profile)
                    },
                    onFailure = { error ->
                        Log.e(TAG, "stage=AUTH_STATE_TRANSITION state=Error source=USERNAME_SIGNUP errorType=${error::class.simpleName}")
                        _authState.value = AuthState.Error(authRepository.mapAuthException(error))
                    }
                )
            }
        }
    }

    fun sendPasswordReset(identifier: String) {
        if (_passwordResetState.value is PasswordResetState.Sending) return
        _passwordResetState.value = PasswordResetState.Sending

        viewModelScope.launch {
            authRepository.sendPasswordReset(identifier).fold(
                onSuccess = { outcome ->
                    _passwordResetState.value = PasswordResetState.Sent(
                        targetLabel = outcome.targetLabel,
                        isUsernameLookup = outcome.isUsernameLookup
                    )
                },
                onFailure = { error ->
                    _passwordResetState.value = PasswordResetState.Error(authRepository.mapAuthException(error))
                }
            )
        }
    }

    fun signOut() {
        viewModelScope.launch {
            authOperationMutex.withLock {
                lastSyncedUid = null
                _authNotice.value = null
                authRepository.signOut()
                _authState.value = AuthState.SignedOut
            }
        }
    }

    companion object {
        private const val TAG = "YouthVerseAuth"

        fun factory(authRepository: AuthRepository): ViewModelProvider.Factory {
            return object : ViewModelProvider.Factory {
                @Suppress("UNCHECKED_CAST")
                override fun <T : ViewModel> create(modelClass: Class<T>): T {
                    if (modelClass.isAssignableFrom(AuthViewModel::class.java)) {
                        return AuthViewModel(authRepository) as T
                    }
                    throw IllegalArgumentException("Unknown ViewModel class: ${modelClass.name}")
                }
            }
        }
    }
}
