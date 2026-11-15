package com.aistudio.youthverse.rvzkmq

import android.os.Bundle
import android.util.Log
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.credentials.CredentialManager
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import com.aistudio.youthverse.rvzkmq.data.repository.AdminRepository
import com.aistudio.youthverse.rvzkmq.data.repository.AuthRepository
import com.aistudio.youthverse.rvzkmq.data.repository.CoinsRepository
import com.aistudio.youthverse.rvzkmq.data.repository.ContentRepository
import com.aistudio.youthverse.rvzkmq.data.repository.LibraryRepository
import com.aistudio.youthverse.rvzkmq.data.repository.SocialRepository
import com.aistudio.youthverse.rvzkmq.data.repository.UserRepository
import com.aistudio.youthverse.rvzkmq.data.role.AdminModeController
import com.aistudio.youthverse.rvzkmq.data.role.AppMode
import com.aistudio.youthverse.rvzkmq.data.role.RoleRepository
import com.aistudio.youthverse.rvzkmq.data.role.RoleState
import com.aistudio.youthverse.rvzkmq.data.role.SharedPrefsModeStore
import com.aistudio.youthverse.rvzkmq.ui.admin.AdminNavigation
import com.aistudio.youthverse.rvzkmq.ui.auth.AuthFlow
import com.aistudio.youthverse.rvzkmq.ui.auth.AuthLoadingScreen
import com.aistudio.youthverse.rvzkmq.ui.auth.AuthState
import com.aistudio.youthverse.rvzkmq.ui.auth.AuthViewModel
import com.aistudio.youthverse.rvzkmq.ui.navigation.MainAppNavigation
import com.aistudio.youthverse.rvzkmq.ui.navigation.Screen
import com.aistudio.youthverse.rvzkmq.ui.role.RoleViewModel
import com.aistudio.youthverse.rvzkmq.ui.theme.AppThemeMode
import com.aistudio.youthverse.rvzkmq.ui.theme.YouthVerseTheme
import com.google.firebase.FirebaseApp
import com.google.firebase.appcheck.FirebaseAppCheck
import com.google.firebase.appcheck.debug.DebugAppCheckProviderFactory
import com.google.firebase.appcheck.playintegrity.PlayIntegrityAppCheckProviderFactory

class MainActivity : ComponentActivity() {

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    enableEdgeToEdge()
    if (FirebaseApp.getApps(this).isEmpty()) {
      runCatching { FirebaseApp.initializeApp(this) }
    }
    val appCheck = FirebaseAppCheck.getInstance()
    if (BuildConfig.DEBUG) appCheck.installAppCheckProviderFactory(DebugAppCheckProviderFactory.getInstance())
    else appCheck.installAppCheckProviderFactory(PlayIntegrityAppCheckProviderFactory.getInstance())

    val prefs = getSharedPreferences("youthverse_prefs", MODE_PRIVATE)
    val userRepository = UserRepository(this)
    val authRepository = AuthRepository(userRepository)
    val contentRepository = ContentRepository(this)
    val libraryRepository = LibraryRepository(this)
    val socialRepository = SocialRepository(this)
    val adminRepository = AdminRepository(this)
    val coinsRepository = CoinsRepository(this)
    val roleRepository = RoleRepository()
    val adminModeController = AdminModeController(SharedPrefsModeStore(prefs))
    val credentialManager = CredentialManager.create(this)

    val initialThemeMode = runCatching {
      AppThemeMode.valueOf(prefs.getString("theme_mode", AppThemeMode.DARK.name) ?: AppThemeMode.DARK.name)
    }.getOrDefault(AppThemeMode.DARK)

    setContent {
      var currentThemeMode by remember { mutableStateOf(initialThemeMode) }
      val authViewModel: AuthViewModel = viewModel(factory = AuthViewModel.factory(authRepository))
      val roleViewModel: RoleViewModel = viewModel(
        factory = RoleViewModel.factory(roleRepository, adminModeController)
      )
      val authState by authViewModel.authState.collectAsStateWithLifecycle()
      val authNotice by authViewModel.authNotice.collectAsStateWithLifecycle()
      val roleState by roleViewModel.roleState.collectAsStateWithLifecycle()
      val appMode by roleViewModel.appMode.collectAsStateWithLifecycle()
      val isVerifyingRole by roleViewModel.isVerifying.collectAsStateWithLifecycle()
      val isBootstrapping by roleViewModel.isBootstrapping.collectAsStateWithLifecycle()
      val roleFeedback by roleViewModel.feedbackMessage.collectAsStateWithLifecycle()
      val rootSnackbarHostState = remember { SnackbarHostState() }

      LaunchedEffect(roleFeedback) {
        val msg = roleFeedback
        if (!msg.isNullOrBlank()) {
          rootSnackbarHostState.showSnackbar(msg)
          roleViewModel.clearFeedback()
        }
      }

      YouthVerseTheme(themeMode = currentThemeMode) {
        Surface(modifier = Modifier.fillMaxSize()) {
          Box(modifier = Modifier.fillMaxSize()) {
            when (val state = authState) {
              is AuthState.Loading -> {
                AuthLoadingScreen()
              }
              is AuthState.SignedOut,
              is AuthState.SigningIn,
              is AuthState.SigningUp,
              is AuthState.Error -> {
                AuthFlow(
                  authViewModel = authViewModel,
                  authState = state
                )
              }
              is AuthState.SignedIn -> {
                val uid = state.user.uid
                LaunchedEffect(uid) {
                  Log.d("YouthVerseNav", "stage=NAVIGATION_ENTER_HOME status=SUCCESS hasProfile=${state.profile != null}")
                  roleViewModel.refreshRole(forceRefresh = true, verifyWithServer = false)
                }
                key(uid) {
                  var userBackStack by remember { mutableStateOf(listOf<Screen>(Screen.Home)) }
                  val isInAdminMode = roleState is RoleState.Admin && appMode == AppMode.ADMIN_MODE
                  if (isInAdminMode) {
                    AdminNavigation(
                      roleState = roleState,
                      contentRepository = contentRepository,
                      adminRepository = adminRepository,
                      onSwitchToUserMode = { roleViewModel.switchToUserMode() },
                      onRefreshVerification = {
                        roleViewModel.refreshRole(forceRefresh = true, verifyWithServer = true)
                      }
                    )
                  } else {
                    MainAppNavigation(
                      userRepository = userRepository,
                      contentRepository = contentRepository,
                      libraryRepository = libraryRepository,
                      socialRepository = socialRepository,
                      currentThemeMode = currentThemeMode,
                      onThemeChange = { mode ->
                        currentThemeMode = mode
                        prefs.edit().putString("theme_mode", mode.name).apply()
                      },
                      onSignOut = {
                        adminModeController.resetToUserMode()
                        authViewModel.signOut(credentialManager)
                      },
                      authNotice = authNotice,
                      onDismissAuthNotice = { authViewModel.clearAuthNotice() },
                      coinsRepository = coinsRepository,
                      adminRepository = adminRepository,
                      roleState = roleState,
                      isVerifyingRole = isVerifyingRole,
                      isBootstrapping = isBootstrapping,
                      onSwitchToAdminMode = { roleViewModel.switchToAdminMode() },
                      onBootstrapInitialAdmin = { roleViewModel.bootstrapInitialAdmin() },
                      externalBackStack = userBackStack,
                      onBackStackChange = { userBackStack = it }
                    )
                  }
                }
              }
            }

            SnackbarHost(
              hostState = rootSnackbarHostState,
              modifier = Modifier
                .align(Alignment.BottomCenter)
                .padding(bottom = 72.dp)
            )
          }
        }
      }
    }
  }
}
