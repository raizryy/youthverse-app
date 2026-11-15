package com.aistudio.youthverse.rvzkmq.ui.role

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import com.aistudio.youthverse.rvzkmq.data.role.AdminModeController
import com.aistudio.youthverse.rvzkmq.data.role.AppMode
import com.aistudio.youthverse.rvzkmq.data.role.RoleRepository
import com.aistudio.youthverse.rvzkmq.data.role.RoleState
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

class RoleViewModel(
    private val roleRepository: RoleRepository,
    val modeController: AdminModeController
) : ViewModel() {

    private val _roleState = MutableStateFlow<RoleState>(RoleState.Loading)
    val roleState: StateFlow<RoleState> = _roleState.asStateFlow()

    val appMode: StateFlow<AppMode> = modeController.currentMode

    private val _isVerifying = MutableStateFlow(false)
    val isVerifying: StateFlow<Boolean> = _isVerifying.asStateFlow()

    private val _isBootstrapping = MutableStateFlow(false)
    val isBootstrapping: StateFlow<Boolean> = _isBootstrapping.asStateFlow()

    private val _feedbackMessage = MutableStateFlow<String?>(null)
    val feedbackMessage: StateFlow<String?> = _feedbackMessage.asStateFlow()

    init {
        observeTokens()
    }

    private fun observeTokens() {
        viewModelScope.launch {
            roleRepository.observeAuthTokenUpdates().collect { user ->
                if (user == null) {
                    _roleState.value = RoleState.Unauthorized("Signed out")
                    modeController.resetToUserMode()
                } else {
                    refreshRole(forceRefresh = false, verifyWithServer = false)
                }
            }
        }
    }

    fun refreshRole(forceRefresh: Boolean = true, verifyWithServer: Boolean = false) {
        viewModelScope.launch {
            _isVerifying.value = true
            val evaluated = roleRepository.evaluateCurrentRole(
                forceRefresh = forceRefresh,
                verifyWithServer = verifyWithServer
            )
            _roleState.value = evaluated
            modeController.syncWithRoleState(evaluated)
            _isVerifying.value = false
        }
    }

    fun switchToAdminMode() {
        if (_isVerifying.value) return
        viewModelScope.launch {
            _isVerifying.value = true
            _feedbackMessage.value = null
            val verifiedState = roleRepository.evaluateCurrentRole(
                forceRefresh = true,
                verifyWithServer = true
            )
            when (verifiedState) {
                is RoleState.Admin -> {
                    _roleState.value = verifiedState
                    modeController.switchMode(AppMode.ADMIN_MODE, verifiedState)
                }
                is RoleState.User -> {
                    _roleState.value = verifiedState
                    modeController.resetToUserMode()
                    _feedbackMessage.value = "Administrator permissions are required for Admin Mode."
                }
                is RoleState.Unauthorized -> {
                    _roleState.value = verifiedState
                    modeController.resetToUserMode()
                    _feedbackMessage.value = verifiedState.reason
                }
                is RoleState.Error -> {
                    modeController.resetToUserMode()
                    _feedbackMessage.value = verifiedState.message
                }
                is RoleState.Loading -> Unit
            }
            _isVerifying.value = false
        }
    }

    fun switchToUserMode() {
        modeController.switchMode(AppMode.USER_MODE, _roleState.value)
        _feedbackMessage.value = "Switched to User Mode"
    }

    fun bootstrapInitialAdmin() {
        if (_isBootstrapping.value) return
        viewModelScope.launch {
            _isBootstrapping.value = true
            _feedbackMessage.value = null
            val res = roleRepository.bootstrapInitialAdmin()
            res.fold(
                onSuccess = { evaluated ->
                    _roleState.value = evaluated
                    if (evaluated is RoleState.Admin) {
                        modeController.switchMode(AppMode.ADMIN_MODE, evaluated)
                        _feedbackMessage.value = "Initial administrator permissions activated."
                    } else {
                        _feedbackMessage.value = "Bootstrap completed, please refresh your session."
                    }
                },
                onFailure = { err ->
                    _feedbackMessage.value = err.message ?: "Unable to complete initial admin bootstrap."
                }
            )
            _isBootstrapping.value = false
        }
    }

    fun clearFeedback() {
        _feedbackMessage.value = null
    }

    companion object {
        fun factory(
            roleRepository: RoleRepository,
            modeController: AdminModeController
        ): ViewModelProvider.Factory {
            return object : ViewModelProvider.Factory {
                @Suppress("UNCHECKED_CAST")
                override fun <T : ViewModel> create(modelClass: Class<T>): T {
                    if (modelClass.isAssignableFrom(RoleViewModel::class.java)) {
                        return RoleViewModel(roleRepository, modeController) as T
                    }
                    throw IllegalArgumentException("Unknown ViewModel class: ${modelClass.name}")
                }
            }
        }
    }
}
