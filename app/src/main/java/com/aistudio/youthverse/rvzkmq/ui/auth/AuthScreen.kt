package com.aistudio.youthverse.rvzkmq.ui.auth

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.AutoStories
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.aistudio.youthverse.rvzkmq.ui.theme.CyanAccent
import com.aistudio.youthverse.rvzkmq.ui.theme.DeepSpaceBackground
import com.aistudio.youthverse.rvzkmq.ui.theme.ElevatedSurfaceDark
import com.aistudio.youthverse.rvzkmq.ui.theme.VioletPrimary

enum class AuthRoute {
    LOGIN,
    SIGN_UP,
    FORGOT_PASSWORD
}

@Composable
fun AuthFlow(
    authViewModel: AuthViewModel,
    authState: AuthState
) {
    val language by authViewModel.authLanguage.collectAsStateWithLifecycle()
    val passwordResetState by authViewModel.passwordResetState.collectAsStateWithLifecycle()
    var currentRoute by rememberSaveable { mutableStateOf(AuthRoute.LOGIN) }

    BackHandler(enabled = currentRoute != AuthRoute.LOGIN) {
        authViewModel.clearError()
        authViewModel.resetPasswordUiState()
        currentRoute = AuthRoute.LOGIN
    }

    AnimatedContent(
        targetState = currentRoute,
        transitionSpec = {
            (fadeIn() + slideInHorizontally { width -> if (targetState.ordinal >= initialState.ordinal) width / 4 else -width / 4 })
                .togetherWith(fadeOut() + slideOutHorizontally { width -> if (targetState.ordinal >= initialState.ordinal) -width / 4 else width / 4 })
        },
        label = "auth_route_transition"
    ) { route ->
        when (route) {
            AuthRoute.LOGIN -> {
                LoginScreen(
                    authState = authState,
                    language = language,
                    onLanguageChange = authViewModel::setAuthLanguage,
                    onForgotPasswordClick = {
                        authViewModel.clearError()
                        authViewModel.resetPasswordUiState()
                        currentRoute = AuthRoute.FORGOT_PASSWORD
                    },
                    onCreateAccountClick = {
                        authViewModel.clearError()
                        currentRoute = AuthRoute.SIGN_UP
                    },
                    onClearError = authViewModel::clearError,
                    onSubmitSignIn = authViewModel::signIn
                )
            }
            AuthRoute.SIGN_UP -> {
                SignUpScreen(
                    authState = authState,
                    language = language,
                    onLanguageChange = authViewModel::setAuthLanguage,
                    onBackClick = {
                        authViewModel.clearError()
                        currentRoute = AuthRoute.LOGIN
                    },
                    onSignInClick = {
                        authViewModel.clearError()
                        currentRoute = AuthRoute.LOGIN
                    },
                    onClearError = authViewModel::clearError,
                    onSubmitSignUp = authViewModel::signUp
                )
            }
            AuthRoute.FORGOT_PASSWORD -> {
                ForgotPasswordScreen(
                    passwordResetState = passwordResetState,
                    language = language,
                    onLanguageChange = authViewModel::setAuthLanguage,
                    onBackClick = {
                        authViewModel.resetPasswordUiState()
                        currentRoute = AuthRoute.LOGIN
                    },
                    onClearResetState = authViewModel::resetPasswordUiState,
                    onSubmitReset = authViewModel::sendPasswordReset
                )
            }
        }
    }
}

@Composable
fun AuthLoadingScreen() {
    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(
                Brush.verticalGradient(
                    colors = listOf(
                        DeepSpaceBackground,
                        ElevatedSurfaceDark,
                        DeepSpaceBackground
                    )
                )
            )
            .safeDrawingPadding(),
        contentAlignment = Alignment.Center
    ) {
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            Box(
                modifier = Modifier
                    .size(88.dp)
                    .clip(CircleShape)
                    .background(
                        Brush.radialGradient(
                            colors = listOf(VioletPrimary, DeepSpaceBackground)
                        )
                    ),
                contentAlignment = Alignment.Center
            ) {
                Icon(
                    imageVector = Icons.Default.AutoStories,
                    contentDescription = "YouthVerse",
                    tint = CyanAccent,
                    modifier = Modifier.size(46.dp)
                )
            }
            Spacer(modifier = Modifier.height(20.dp))
            Text(
                text = "YouthVerse",
                style = MaterialTheme.typography.headlineMedium,
                fontWeight = FontWeight.ExtraBold,
                color = Color.White
            )
            Spacer(modifier = Modifier.height(16.dp))
            CircularProgressIndicator(
                color = CyanAccent,
                modifier = Modifier.size(28.dp),
                strokeWidth = 2.5.dp
            )
        }
    }
}
