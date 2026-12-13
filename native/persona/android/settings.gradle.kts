pluginManagement { repositories { google(); mavenCentral(); gradlePluginPortal() } }
dependencyResolutionManagement { repositories { google(); mavenCentral() } }
rootProject.name = "PaseoPersonaAndroid"
include(":device")
project(":device").projectDir = file("../../../packages/app/modules/persona-device/android")
