plugins {
    id("com.android.application")
}

val keystore: String? = System.getenv("TEMMO_ANDROID_KEYSTORE")

android {
    namespace = "io.github.bcmyguest.temmo"
    compileSdk = 36

    defaultConfig {
        applicationId = "io.github.bcmyguest.temmo"
        minSdk = 26
        targetSdk = 36
        versionCode = 1
        versionName = "0.1.0"
    }

    // Without the environment values a release build stays unsigned.
    if (keystore != null) {
        signingConfigs.create("release") {
            storeFile = file(keystore)
            storePassword = System.getenv("TEMMO_ANDROID_KEYSTORE_PASSWORD")
            keyAlias = System.getenv("TEMMO_ANDROID_KEY_ALIAS")
            keyPassword = System.getenv("TEMMO_ANDROID_KEY_PASSWORD")
        }
    }

    buildTypes {
        debug { applicationIdSuffix = ".debug" }
        release { signingConfig = signingConfigs.findByName("release") }
    }

    buildFeatures { buildConfig = true }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

dependencies {
    implementation("androidx.activity:activity-ktx:1.13.1")
    implementation("androidx.core:core-ktx:1.18.0")
    implementation("androidx.webkit:webkit:1.18.0")
    // The connector names the JVM build of Tink, whose classes clash with the Android one.
    implementation("org.unifiedpush.android:connector:3.3.6") { exclude(group = "com.google.crypto.tink", module = "tink") }
    implementation("com.google.crypto.tink:tink-android:1.24.0")
    implementation("org.unifiedpush.android:embedded-fcm-distributor:3.1.0")
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20261213")
}
