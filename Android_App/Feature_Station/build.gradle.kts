plugins {
    alias(libs.plugins.android.library)
    alias(libs.plugins.kotlin.compose)
}

android {
    namespace = "com.carservices.feature.station"
    compileSdk = 36
    defaultConfig { minSdk = 26 }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    buildFeatures { compose = true }
}

// On-phone plate model (phase 4): the ONNX package from AI_Models is copied into the app's assets at build time
// (the package itself is not in git). Without it the app still works: it reads plates on the server instead.
// Override with -PplatePackageDir=<folder>.
abstract class CopyPlateModel : DefaultTask() {
    @get:Internal abstract val packageDir: Property<String>
    @get:OutputDirectory abstract val outputDir: DirectoryProperty

    @TaskAction
    fun copy() {
        val out = outputDir.get().asFile.resolve("plate").apply { deleteRecursively(); mkdirs() }
        val src = File(packageDir.get())
        val files = listOf("plate_detector.onnx", "plate_line_reader.onnx", "vocab.json", "layout.json", "model_card.json")
        if (!src.resolve(files[0]).exists()) { logger.warn("Plate model package not found at $src - the app will read plates on the server"); out.deleteRecursively(); return }
        files.forEach { name -> src.resolve(name).takeIf { it.exists() }?.copyTo(out.resolve(name), overwrite = true) }
    }
}
val copyPlateModel = tasks.register<CopyPlateModel>("copyPlateModel") {
    packageDir.set(providers.gradleProperty("platePackageDir").orElse(rootDir.resolve("../AI_Models/Plate_Recognition/plate_package_2.0.1-kw").absolutePath))
    outputs.upToDateWhen { false }
}
androidComponents {
    onVariants { variant -> variant.sources.assets?.addGeneratedSourceDirectory(copyPlateModel, CopyPlateModel::outputDir) }
}

// Station screens. Phases 2-4 screens (set-up, workers, cars, customers, services, orders, plate scan) are wired to the
// API through Station_Repository; the others still show sample data until their phase.
dependencies {
    testImplementation(libs.junit)
    implementation(project(":Core_Designsystem"))
    implementation(project(":Core_Network"))
    implementation(libs.androidx.lifecycle.viewmodel.compose)
    implementation(libs.androidx.lifecycle.runtime.compose)
    implementation(libs.kotlinx.coroutines.android)
    implementation(libs.androidx.core.ktx)
    implementation(platform(libs.compose.bom))
    implementation(libs.compose.ui)
    implementation(libs.compose.material3)
    implementation(libs.compose.material.icons)
    implementation(libs.compose.ui.tooling.preview)
    implementation(libs.androidx.activity.compose)
    implementation(libs.androidx.camera.camera2)
    implementation(libs.androidx.camera.lifecycle)
    implementation(libs.androidx.camera.view)
    implementation(libs.onnxruntime.android)
    debugImplementation(libs.compose.ui.tooling)
}
