plugins { id("com.android.library"); id("org.jetbrains.kotlin.android") }
android {
    namespace = "sh.paseo.persona"
    compileSdk = 35
    defaultConfig { minSdk = 30 }
    compileOptions { sourceCompatibility = JavaVersion.VERSION_17; targetCompatibility = JavaVersion.VERSION_17 }
}
kotlin { jvmToolchain(17) }
dependencies {
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")
    implementation("androidx.health.connect:connect-client:1.1.0")
    // Parent Expo build supplies ExpoModulesCore. Standalone AAR excludes the Expo glue.
    if (rootProject.findProject(":expo-modules-core") != null) {
        compileOnly(project(":expo-modules-core"))
        android.sourceSets["main"].java.srcDir("src/expo")
    }
}
