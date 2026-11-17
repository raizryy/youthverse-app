package com.aistudio.youthverse.rvzkmq.data.role

sealed class RoleState {
    data object Loading : RoleState()

    data class Admin(
        val uid: String,
        val email: String,
        val username: String = AdminConstants.AUTHORIZED_ADMIN_USERNAME,
        val isInitialAdmin: Boolean,
        val serverVerified: Boolean
    ) : RoleState()

    data class User(
        val uid: String,
        val email: String,
        val username: String = "",
        val canBootstrapInitialAdmin: Boolean = false
    ) : RoleState()

    data class Unauthorized(
        val reason: String
    ) : RoleState()

    data class Error(
        val message: String,
        val canRetry: Boolean = true
    ) : RoleState()
}
