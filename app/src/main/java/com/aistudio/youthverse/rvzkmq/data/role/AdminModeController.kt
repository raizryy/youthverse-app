package com.aistudio.youthverse.rvzkmq.data.role

import android.content.SharedPreferences
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

interface ModePreferenceStore {
    fun getPreferredMode(uid: String): AppMode
    fun savePreferredMode(uid: String, mode: AppMode)
}

class SharedPrefsModeStore(
    private val prefs: SharedPreferences
) : ModePreferenceStore {
    override fun getPreferredMode(uid: String): AppMode {
        val raw = prefs.getString(keyFor(uid), AppMode.USER_MODE.name)
        return runCatching { AppMode.valueOf(raw ?: AppMode.USER_MODE.name) }
            .getOrDefault(AppMode.USER_MODE)
    }

    override fun savePreferredMode(uid: String, mode: AppMode) {
        prefs.edit().putString(keyFor(uid), mode.name).apply()
    }

    private fun keyFor(uid: String) = "app_mode_$uid"
}

/**
 * Coordinates Admin Mode vs User Mode UI presentation without ever trusting local
 * SharedPreferences to grant administrator authorization. Any non-Admin RoleState
 * immediately clamps the active mode back to USER_MODE.
 */
class AdminModeController(
    private val store: ModePreferenceStore
) {
    private val _currentMode = MutableStateFlow(AppMode.USER_MODE)
    val currentMode: StateFlow<AppMode> = _currentMode.asStateFlow()

    fun syncWithRoleState(roleState: RoleState) {
        if (roleState is RoleState.Admin) {
            val saved = store.getPreferredMode(roleState.uid)
            _currentMode.value = saved
        } else {
            _currentMode.value = AppMode.USER_MODE
        }
    }

    fun switchMode(targetMode: AppMode, roleState: RoleState): Boolean {
        if (targetMode == AppMode.ADMIN_MODE) {
            if (roleState !is RoleState.Admin) {
                _currentMode.value = AppMode.USER_MODE
                return false
            }
            store.savePreferredMode(roleState.uid, AppMode.ADMIN_MODE)
            _currentMode.value = AppMode.ADMIN_MODE
            return true
        }

        if (roleState is RoleState.Admin) {
            store.savePreferredMode(roleState.uid, AppMode.USER_MODE)
        }
        _currentMode.value = AppMode.USER_MODE
        return true
    }

    fun resetToUserMode() {
        _currentMode.value = AppMode.USER_MODE
    }
}
