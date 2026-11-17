package com.aistudio.youthverse.rvzkmq.data.role

enum class UserRole {
    ADMIN,
    USER
}

enum class AppMode {
    USER_MODE,
    ADMIN_MODE
}

object AdminConstants {
    const val AUTHORIZED_ADMIN_UID = "R5idvX3ZhUUieWCi0mYFCESwPSA3"
    const val INITIAL_ADMIN_UID = AUTHORIZED_ADMIN_UID
    const val AUTHORIZED_ADMIN_EMAIL = "lwin09528@gmail.com"
    const val AUTHORIZED_ADMIN_USERNAME = "Aizel"
    const val AUTHORIZED_ADMIN_USERNAME_LOWER = "aizel"
    const val FUNCTIONS_REGION = "us-central1"
}
