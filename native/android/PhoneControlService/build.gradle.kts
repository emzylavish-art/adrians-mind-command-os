plugins {
    id("com.android.application") version "8.7.3"
    id("org.jetbrains.kotlin.android") version "2.0.21"
}

android {
    namespace = "com.adriansmindos.phonecontrol"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.adriansmindos.phonecontrol"
        minSdk = 26
        targetSdk = 35
        versionCode = 1
        versionName = "0.1.0"
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }

    // Preserve flat repository layout so contract checks and existing paths remain stable.
    sourceSets {
        getByName("main") {
            manifest.srcFile("AndroidManifest.xml")
            res.setSrcDirs(listOf("res"))
            kotlin.setSrcDirs(listOf("."))
            kotlin.exclude("*Test.kt", "build/**")
        }
        getByName("test") {
            kotlin.setSrcDirs(listOf("."))
            kotlin.include("*Test.kt")
            kotlin.exclude("build/**")
        }
    }
}

dependencies {
    testImplementation("junit:junit:4.13.2")
}
