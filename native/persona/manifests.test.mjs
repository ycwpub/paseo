import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const YAML = require("yaml");
const JSON5 = require("json5");
const root = path.resolve(import.meta.dirname, "../..");
const apple = path.join(root, "native/persona/apple");
const harmony = path.join(root, "native/persona/harmony");
const module = path.join(root, "packages/app/modules/persona-device");
const spec = YAML.parseDocument(readFileSync(path.join(apple, "project.yml"), "utf8"));
assert.deepEqual(spec.errors, []);
const project = spec.toJS();

test("Apple target source/package/dependency paths exist", () => {
  assert.deepEqual(
    Object.keys(project.targets).sort(),
    [
      "PaseoPhone",
      "PaseoCarPlay",
      "PaseoVision",
      "PaseoWatch",
      "PaseoWidgets",
      "PaseoBroadcast",
      "PaseoDesktop",
    ].sort(),
  );
  for (const dependency of Object.values(project.packages))
    assert.ok(existsSync(path.join(apple, dependency.path, "Package.swift")));
  for (const target of Object.values(project.targets)) {
    for (const source of target.sources) assert.ok(existsSync(path.join(apple, source)));
    for (const dependency of target.dependencies ?? []) {
      if (dependency.target) assert.ok(project.targets[dependency.target]);
      if (dependency.package) assert.ok(project.packages[dependency.package]);
    }
  }
});
test("embedded Apple bundle IDs, usage descriptions and groups are coherent", () => {
  const phone = project.targets.PaseoPhone;
  const id = project.options.bundleIdPrefix + ".PaseoPhone";
  for (const dependency of phone.dependencies.filter((entry) => entry.embed))
    assert.ok(
      project.targets[dependency.target].settings.base.PRODUCT_BUNDLE_IDENTIFIER.startsWith(
        id + ".",
      ),
    );
  for (const key of [
    "NSContactsUsageDescription",
    "NSCalendarsFullAccessUsageDescription",
    "NSRemindersFullAccessUsageDescription",
    "NSHealthShareUsageDescription",
    "NSHealthUpdateUsageDescription",
    "NSLocationWhenInUseUsageDescription",
    "NSPhotoLibraryUsageDescription",
    "NSHomeKitUsageDescription",
    "NSAppleMusicUsageDescription",
  ])
    assert.equal(typeof phone.info.properties[key], "string");
  assert.deepEqual(
    phone.entitlements.properties["com.apple.security.application-groups"],
    project.targets.PaseoWidgets.entitlements.properties["com.apple.security.application-groups"],
  );
});
test("HarmonyOS JSON manifests parse and point to real ability/page/form sources", () => {
  function visit(directory) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const file = path.join(directory, entry.name);
      if (entry.isDirectory()) visit(file);
      else if (entry.name.endsWith(".json") || entry.name.endsWith(".json5"))
        JSON5.parse(readFileSync(file, "utf8"));
    }
  }
  visit(harmony);
  const main = path.join(harmony, "entry/src/main");
  const config = JSON5.parse(readFileSync(path.join(main, "module.json5"), "utf8")).module;
  for (const ability of [...config.abilities, ...config.extensionAbilities])
    assert.ok(existsSync(path.join(main, ability.srcEntry)));
  const forms = JSON5.parse(
    readFileSync(path.join(main, "resources/base/profile/form_config.json"), "utf8"),
  ).forms;
  for (const form of forms) assert.ok(existsSync(path.join(main, form.src)));
  const pages = JSON5.parse(
    readFileSync(path.join(main, "resources/base/profile/main_pages.json"), "utf8"),
  ).src;
  for (const page of pages) assert.ok(existsSync(path.join(main, "ets", page + ".ets")));
  const icon = readFileSync(path.join(main, "resources/rawfile/paseo_live.png"));
  assert.equal(icon.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
});
test("native microphone, background audio, CarPlay role and vision restoration are declared", () => {
  for (const name of ["PaseoPhone", "PaseoWatch", "PaseoCarPlay", "PaseoVision", "PaseoDesktop"])
    assert.equal(
      typeof project.targets[name].info.properties.NSMicrophoneUsageDescription,
      "string",
    );
  for (const name of ["PaseoPhone", "PaseoWatch", "PaseoCarPlay"])
    assert.ok(project.targets[name].info.properties.UIBackgroundModes.includes("audio"));
  assert.equal(
    project.targets.PaseoCarPlay.entitlements.properties[
      "com.apple.developer.carplay-communication"
    ],
    true,
  );
  const role =
    project.targets.PaseoCarPlay.info.properties.UIApplicationSceneManifest.UISceneConfigurations
      .CPTemplateApplicationSceneSessionRoleApplication;
  assert.equal(role[0].UISceneDelegateClassName, "PersonaSurfaces.CarPlayScene");
  assert.equal(
    project.targets.PaseoVision.info.properties.UIApplicationSceneManifest
      .UIApplicationSupportsMultipleScenes,
    true,
  );
  for (const name of ["PaseoPhone", "PaseoCarPlay"])
    assert.deepEqual(project.targets[name].info.properties.CFBundleURLTypes[0].CFBundleURLSchemes, [
      "paseo-persona",
    ]);
});
test("Expo registrations resolve to actual Apple and Android source", () => {
  const config = JSON.parse(readFileSync(path.join(module, "expo-module.config.json"), "utf8"));
  assert.deepEqual(config.apple.modules, ["PersonaDeviceModule"]);
  assert.ok(existsSync(path.join(module, "apple/PersonaDeviceModule.swift")));
  for (const name of config.android.modules)
    assert.ok(existsSync(path.join(module, "android/src/expo", ...name.split(".")) + ".kt"));
});
test("Persona MIT notice is retained with the Android distribution", () => {
  const notice = readFileSync(path.join(root, "native/persona/LICENSE.persona"), "utf8");
  assert.equal(readFileSync(path.join(module, "LICENSE.persona"), "utf8"), notice);
  assert.equal(
    readFileSync(path.join(module, "android/src/main/resources/META-INF/LICENSE.persona"), "utf8"),
    notice,
  );
  assert.ok(notice.includes("Copyright (c) 2026 nwverse"));
});
