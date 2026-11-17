import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const authRepo = read("app/src/main/java/com/aistudio/youthverse/rvzkmq/data/repository/AuthRepository.kt");
const authVm = read("app/src/main/java/com/aistudio/youthverse/rvzkmq/ui/auth/AuthViewModel.kt");
const authScreen = read("app/src/main/java/com/aistudio/youthverse/rvzkmq/ui/auth/AuthScreen.kt");
const emailAuth = read("app/src/main/java/com/aistudio/youthverse/rvzkmq/ui/auth/EmailAuthScreens.kt");
const users = read("app/src/main/java/com/aistudio/youthverse/rvzkmq/data/repository/UserRepository.kt");
const profile = read("app/src/main/java/com/aistudio/youthverse/rvzkmq/ui/profile/ProfileScreen.kt");
const mainActivity = read("app/src/main/java/com/aistudio/youthverse/rvzkmq/MainActivity.kt");
const rules = read("firestore.rules");
const authFn = read("functions/auth-service.mjs");

const combinedAuthUi = `${authScreen}\n${emailAuth}\n${profile}\n${mainActivity}\n${authRepo}\n${authVm}`;

const checks = [
  ["Google Sign-In / Credential Manager completely removed from app", !/CredentialManager|GoogleAuthProvider|GoogleIdOption|googleid/.test(combinedAuthUi)],
  ["AuthRepository rethrows coroutine cancellation", authRepo.includes("catch (e: CancellationException)") && authRepo.includes("throw e")],
  ["AuthValidator enforces 3-20 alphanumeric/underscore usernames", authRepo.includes("Regex(\"^[A-Za-z0-9_]{3,20}$\")") && authFn.includes("^[A-Za-z0-9_]{3,20}$")],
  ["AuthValidator enforces minimum 8-char passwords", authRepo.includes("MIN_PASSWORD_LENGTH = 8") && authFn.includes("MIN_PASSWORD_LENGTH = 8")],
  ["Sign-in errors map cleanly via mapAuthException", authRepo.includes("fun mapAuthException(") && authVm.includes("authRepository.mapAuthException(")],
  ["Username sign-in uses uniform invalid-credentials message", authFn.includes("\"Invalid username or password.\"")],
  ["Password reset by username never enumerates usernames", authFn.includes("return { accepted: true };")],
  ["Profile sync never changes authorization role", !users.includes('updates["role"]')],
  ["Profile sync never changes UID", !users.includes('updates["uid"]')],
  ["Profile sync never changes creation timestamp", !users.includes('updates["createdAt"]')],
  ["Language values are allowlisted", users.includes('lang !in setOf("my", "en")')],
  ["Sign-out button prevents repeat taps", profile.includes("enabled = !signingOut")],
  ["Firestore profile update preserves existing role and username", rules.includes("incoming().role == existing().role") && rules.includes("data.username == prev.username")],
  ["Firestore restricts isAdmin() to single UID + email + claims + /usernames/aizel", rules.includes("R5idvX3ZhUUieWCi0mYFCESwPSA3") && rules.includes("lwin09528@gmail.com") && rules.includes("usernames/aizel")],
];

for (const [label, passed] of checks) {
  console.log(`${passed ? "PASS" : "FAIL"} ${label}`);
}
const failed = checks.filter(([, passed]) => !passed);
console.log(`${checks.length - failed.length}/${checks.length} Phase 5 checks passed`);
if (failed.length) process.exitCode = 1;
