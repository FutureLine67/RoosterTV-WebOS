import { access, cp, mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { constants as fsConstants } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { readAppMetadata, syncVersionFiles } from "./appMetadata.mjs";
import { compatibilityPolicy } from "./compatibilityPolicy.mjs";
import { runWebOsToolsBinary } from "./aresCli.mjs";
import { pruneCssFileForPlatform } from "./pruneCssForPlatform.mjs";
import {
  PRODUCT_CONNECT, PRODUCT_FULL, assertConnectOnlyPackage, buildWebOsConnectIndexHtml,
  connectArtifactName, normalizeRelativePath, readConnectProductArgs,
  shouldCopyDistFile, webOsAppIdentity
} from "./connectProducts.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const distDir = path.join(rootDir, "dist");
const { product, explicit: explicitProduct } = readConnectProductArgs(process.argv.slice(2), process.env);
const appId = webOsAppIdentity(product).appId;

const cacheDir = path.join(rootDir, ".cache");
const stagingDir = path.join(cacheDir, `webos-package-${product}`);
const appStageDir = path.join(stagingDir, "app");
const serviceStageDir = path.join(stagingDir, "cc.nolanslab.roostertv.webos.service");
const connectServiceId = `${appId}.service`;
const connectServiceStageDir = path.join(stagingDir, connectServiceId);
const pluginServiceStageDir = path.join(stagingDir, "cc.nolanslab.roostertv.webos.plugin.service");

const appName = webOsAppIdentity(product).title;
// LG recommends uploading two packages: 1920x1080 for UHD models and 1280x720
// for Full HD models, whose graphics canvas stops at 1280x720.
const DEFAULT_RESOLUTION = "1920x1080";
const SUPPORTED_RESOLUTIONS = new Set([DEFAULT_RESOLUTION, "1280x720"]);
const webOsServiceId = "cc.nolanslab.roostertv.webos.service";
const webOsPluginServiceId = "cc.nolanslab.roostertv.webos.plugin.service";
const webOsServiceSourceDir = path.join(rootDir, "services", "webos");
const webOsPluginServiceSourceDir = path.join(rootDir, "services", "webos", "plugin");
const webOsRuntimeScriptPath = "assets/libs/webOSTV.js";

async function assertDistExists() {
  try {
    await access(path.join(distDir, "connect", "full-boot.js"), fsConstants.R_OK);
    await access(path.join(distDir, "css", "connect.css"), fsConstants.R_OK);
    await access(path.join(distDir, "appinfo.json"), fsConstants.R_OK);
    if (product !== PRODUCT_CONNECT) {
      await access(path.join(distDir, "app.bundle.js"), fsConstants.R_OK);
      await access(path.join(distDir, "app.bundle.legacy.js"), fsConstants.R_OK);
      await access(path.join(distDir, "core-js.legacy.bundle.js"), fsConstants.R_OK);
    }
  } catch {
    throw new Error(`Build output not found at ${distDir}. Run "npm run build" first.`);
  }
}

async function listFiles(dir, baseDir = dir) {
  const files = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...(await listFiles(fullPath, baseDir)));
    else if (entry.isFile() && entry.name !== ".DS_Store") {
      files.push(normalizeRelativePath(path.relative(baseDir, fullPath)));
    }
  }
  return files.sort();
}

async function pathExists(filePath) {
  try {
    await access(filePath, fsConstants.F_OK);
    return true;
  } catch {
    return false;
  }
}

function validateWebOsAppInfo(appInfo) {
  const requiredFields = ["id", "title", "type", "main", "icon", "version"];
  const missingField = requiredFields.find((field) => !String(appInfo?.[field] || "").trim());
  if (missingField) {
    throw new Error(`webOS appinfo.json is missing required field: ${missingField}`);
  }

  if (Object.prototype.hasOwnProperty.call(appInfo, "requiredVersion")) {
    throw new Error(
      "webOS appinfo.json contains unsupported requiredVersion metadata. " +
        "The app runtime compatibility gate is maintained in scripts/compatibilityPolicy.mjs."
    );
  }

  if (!/^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/i.test(String(appInfo.iconColor || ""))) {
    throw new Error("webOS appinfo.json requires a valid iconColor in #RRGGBB or #RRGGBBAA form.");
  }

  if (String(appInfo.title).length > 20) {
    throw new Error("webOS appinfo.json title must be 20 characters or fewer.");
  }
  if (String(appInfo.appDescription || "").length > 60) {
    throw new Error("webOS appinfo.json appDescription must be 60 characters or fewer.");
  }

  const appId = String(appInfo.id);
  const services = Array.isArray(appInfo.services) ? appInfo.services : [];
  if (services.some((serviceId) => !String(serviceId).startsWith(`${appId}.`))) {
    throw new Error("webOS service IDs must begin with the application ID followed by a dot.");
  }
}

async function validatePngDimensions(filePath, expectedWidth, expectedHeight, label) {
  const image = await readFile(filePath);
  const isPng =
    image.length >= 24 &&
    image.readUInt32BE(0) === 0x89504e47 &&
    image.readUInt32BE(4) === 0x0d0a1a0a;
  if (
    !isPng ||
    image.readUInt32BE(16) !== expectedWidth ||
    image.readUInt32BE(20) !== expectedHeight
  ) {
    throw new Error(
      `${label} must be a PNG of exactly ${expectedWidth}x${expectedHeight}: ${filePath}`
    );
  }
}

async function validateOpaquePng(filePath, label) {
  const image = await readFile(filePath);
  const isPng =
    image.length >= 26 &&
    image.readUInt32BE(0) === 0x89504e47 &&
    image.readUInt32BE(4) === 0x0d0a1a0a;
  const colorType = isPng ? image.readUInt8(25) : -1;
  if (!isPng || colorType === 4 || colorType === 6) {
    throw new Error(`${label} must use an opaque PNG color type: ${filePath}`);
  }

  let offset = 8;
  while (offset + 12 <= image.length) {
    const chunkLength = image.readUInt32BE(offset);
    const chunkType = image.toString("ascii", offset + 4, offset + 8);
    if (chunkType === "tRNS") {
      throw new Error(`${label} must not contain a transparency chunk: ${filePath}`);
    }
    offset += chunkLength + 12;
  }
}

function validateWebOsServiceManifest(serviceManifest, expectedId = webOsServiceId) {
  if (String(serviceManifest?.id || "") !== expectedId) {
    throw new Error(`webOS services.json must use service id ${expectedId}.`);
  }

  const services = Array.isArray(serviceManifest?.services) ? serviceManifest.services : [];
  if (
    !services.length ||
    services.some(
      (service) =>
        !String(service?.name || "").startsWith(`${expectedId}.`) &&
        String(service?.name || "") !== expectedId
    )
  ) {
    throw new Error(
      "Every webOS services.json service name must begin with the application service ID."
    );
  }
}

async function resolveWebOsScriptPath(targetDir) {
  const webOsScriptPath = path.join(targetDir, webOsRuntimeScriptPath);
  if (!(await pathExists(webOsScriptPath))) {
    return "";
  }

  return webOsRuntimeScriptPath;
}

async function stageApp(resolution) {
  const { version } = await readAppMetadata();
  await cp(distDir, appStageDir, {
    recursive: true,
    filter: (sourcePath) => {
      const relative = normalizeRelativePath(path.relative(distDir, sourcePath));
      if (!relative) return true;
      return shouldCopyDistFile(relative, product);
    }
  });
  await pruneCssFileForPlatform(path.join(appStageDir, "css", "bundle.css"), "webos");

  const identity = webOsAppIdentity(product);
  const appInfoPath = path.join(appStageDir, "appinfo.json");
  const appInfo = JSON.parse(await readFile(appInfoPath, "utf8"));
  appInfo.id = identity.appId;
  appInfo.vendor = "Nolan's Lab";
  appInfo.title = identity.title;
  appInfo.appDescription = identity.description;
  appInfo.iconColor = "#0B0D10";
  appInfo.version = version;
  appInfo.resolution = resolution;
  appInfo.icon = "icon.png";
  appInfo.largeIcon = "largeIcon.png";
  appInfo.services = identity.services.slice();
  validateWebOsAppInfo(appInfo);
  await writeFile(appInfoPath, `${JSON.stringify(appInfo, null, 2)}\n`, "utf8");

  await Promise.all([
    validatePngDimensions(
      path.join(rootDir, "assets", "images", "icon.png"),
      80,
      80,
      "webOS small icon"
    ),
    validatePngDimensions(
      path.join(rootDir, "assets", "images", "largeIcon.png"),
      130,
      130,
      "webOS large icon"
    ),
    validateOpaquePng(path.join(rootDir, "assets", "images", "icon.png"), "webOS small icon"),
    validateOpaquePng(path.join(rootDir, "assets", "images", "largeIcon.png"), "webOS large icon"),
    validatePngDimensions(
      path.join(rootDir, "assets", "images", "splash.png"),
      1920,
      1080,
      "webOS splash image"
    ),
    cp(path.join(rootDir, "assets", "images", "icon.png"), path.join(appStageDir, "icon.png")),
    cp(
      path.join(rootDir, "assets", "images", "largeIcon.png"),
      path.join(appStageDir, "largeIcon.png")
    ),
    cp(path.join(rootDir, "assets", "images", "splash.png"), path.join(appStageDir, "splash.png"))
  ]);

  const webOsScriptPath = await resolveWebOsScriptPath(appStageDir);
  // Both products cold-launch the Connect receiver. Connect-only packages
  // load the full app only through Connect playback; combined packages also
  // allow "Open full Rooster TV".
  await writeFile(
    path.join(appStageDir, "index.html"),
    buildWebOsConnectIndexHtml({
      product,
      appTitle: identity.title,
      webOsScriptPath,
      pluginServiceId: product === PRODUCT_CONNECT ? "" : webOsPluginServiceId
    }),
    "utf8"
  );
  await writeFile(
    path.join(appStageDir, "product.json"),
    `${JSON.stringify({ product, edition: product === PRODUCT_CONNECT ? "connect" : "full", platform: "webos", title: identity.title }, null, 2)}\n`,
    "utf8"
  );
  if (product === PRODUCT_CONNECT) {
    assertConnectOnlyPackage(await listFiles(appStageDir));
  }
}

async function stageService() {
  const packageJsonPath = path.join(webOsServiceSourceDir, "package.json");
  const servicesManifestPath = path.join(webOsServiceSourceDir, "services.json");
  const packageJson = JSON.parse(await readFile(packageJsonPath, "utf8"));
  const servicesManifest = JSON.parse(await readFile(servicesManifestPath, "utf8"));
  validateWebOsServiceManifest(servicesManifest);

  await mkdir(path.join(serviceStageDir, "src"), { recursive: true });
  await mkdir(path.join(serviceStageDir, "runtime"), { recursive: true });
  await cp(
    path.join(webOsServiceSourceDir, "runtime", "dts"),
    path.join(serviceStageDir, "runtime", "dts"),
    { recursive: true }
  );

  await Promise.all([
    writeFile(
      path.join(serviceStageDir, "package.json"),
      `${JSON.stringify(packageJson, null, 2)}\n`,
      "utf8"
    ),
    writeFile(
      path.join(serviceStageDir, "services.json"),
      `${JSON.stringify(servicesManifest, null, 2)}\n`,
      "utf8"
    ),
    cp(
      path.join(webOsServiceSourceDir, "runtime", "media-http.cjs"),
      path.join(serviceStageDir, "runtime", "media-http.cjs")
    ),
    cp(
      path.join(rootDir, "services", "tizen", "runtime", "usenet-provider-tune.cjs"),
      path.join(serviceStageDir, "runtime", "usenet-provider-tune.cjs")
    ),
    cp(path.join(rootDir, "services", "plugin-ca.pem"), path.join(serviceStageDir, "plugin-ca.pem"))
  ]);

  await build({
    entryPoints: [path.join(webOsServiceSourceDir, "src", "index.js")],
    outfile: path.join(serviceStageDir, "src", "index.js"),
    bundle: true,
    platform: "node",
    format: "cjs",
    target: [`node${compatibilityPolicy.webOsServiceNodeVersion}`],
    external: ["webos-service"],
    logLevel: "silent"
  });
}

async function stageConnectService() {
  const serviceSourceDir = path.join(webOsServiceSourceDir, "src");
  const manifest = JSON.parse(await readFile(path.join(webOsServiceSourceDir, "services.json"), "utf8"));
  const commands = manifest.services[0].commands.filter(({ name }) => name.startsWith("localConnect"));
  await mkdir(connectServiceStageDir, { recursive: true });
  await Promise.all([
    writeFile(path.join(connectServiceStageDir, "package.json"), JSON.stringify({
      name: connectServiceId, private: true, main: "index.js"
    })),
    writeFile(path.join(connectServiceStageDir, "services.json"), JSON.stringify({
      id: connectServiceId,
      description: "Local RoosterTV Connect receiver",
      services: [{ name: connectServiceId, description: "LAN discovery and guest pairing", commands }]
    }))
  ]);
  await build({
    stdin: {
      contents: `const Service = require("webos-service");
require("./localConnectService.cjs").registerLocalConnect(new Service(${JSON.stringify(connectServiceId)}));`,
      resolveDir: serviceSourceDir
    },
    outfile: path.join(connectServiceStageDir, "index.js"),
    bundle: true,
    platform: "node",
    format: "cjs",
    target: [`node${compatibilityPolicy.webOsServiceNodeVersion}`],
    external: ["webos-service"]
  });
}

async function stagePluginService() {
  const packageJsonPath = path.join(webOsPluginServiceSourceDir, "package.json");
  const servicesManifestPath = path.join(webOsPluginServiceSourceDir, "services.json");
  const packageJson = JSON.parse(await readFile(packageJsonPath, "utf8"));
  const servicesManifest = JSON.parse(await readFile(servicesManifestPath, "utf8"));
  validateWebOsServiceManifest(servicesManifest, webOsPluginServiceId);

  await mkdir(path.join(pluginServiceStageDir, "src"), { recursive: true });
  await Promise.all([
    writeFile(
      path.join(pluginServiceStageDir, "package.json"),
      `${JSON.stringify(packageJson, null, 2)}\n`,
      "utf8"
    ),
    writeFile(
      path.join(pluginServiceStageDir, "services.json"),
      `${JSON.stringify(servicesManifest, null, 2)}\n`,
      "utf8"
    )
  ]);

  await build({
    entryPoints: [path.join(webOsPluginServiceSourceDir, "src", "index.js")],
    outfile: path.join(pluginServiceStageDir, "src", "index.js"),
    bundle: true,
    platform: "node",
    format: "cjs",
    target: [`node${compatibilityPolicy.webOsServiceNodeVersion}`],
    external: ["webos-service"],
    logLevel: "silent"
  });
}

function readRequestedResolution() {
  const argument = process.argv.find((value) => value.startsWith("--resolution="));
  const requested = String(
    argument
      ? argument.slice("--resolution=".length)
      : process.env.NUVIO_WEBOS_RESOLUTION || DEFAULT_RESOLUTION
  ).trim();
  if (!SUPPORTED_RESOLUTIONS.has(requested)) {
    throw new Error(
      `Unsupported webOS resolution "${requested}". Use one of: ${[...SUPPORTED_RESOLUTIONS].join(", ")}.`
    );
  }
  return requested;
}

async function packageWebOs(resolution) {
  await syncVersionFiles();
  await assertDistExists();

  console.log(`staging webOS package files (${resolution}) for product ${product}...`);
  await rm(stagingDir, { recursive: true, force: true });
  await mkdir(stagingDir, { recursive: true });
  const stageTasks = product === PRODUCT_CONNECT
    ? [stageApp(resolution), stageConnectService()]
    : [stageApp(resolution), stageService(), stagePluginService()];
  await Promise.all(stageTasks);

  console.log("creating webOS IPK...");
  const { version } = await readAppMetadata();
  const targetName = connectArtifactName({
    platform: "webos", product, version, resolution, explicitProduct, packageId: appId
  });
  // Non-default resolutions pack into a scratch directory and then move out,
  // so neither build can overwrite the other's IPK.
  const outputDir =
    resolution === DEFAULT_RESOLUTION ? rootDir : path.join(cacheDir, `webos-package-out-${product}`);
  if (outputDir !== rootDir) {
    await rm(outputDir, { recursive: true, force: true });
    await mkdir(outputDir, { recursive: true });
  }
  const packagedIpk = path.join(outputDir, `${appId}_${version}_all.ipk`);
  const packageArgs = [appStageDir];
  if (product === PRODUCT_CONNECT) {
    packageArgs.push(connectServiceStageDir);
  } else {
    packageArgs.push(serviceStageDir, pluginServiceStageDir);
  }
  packageArgs.push("--outdir", outputDir);
  try {
    await runWebOsToolsBinary("ares-package", packageArgs);
  } catch (error) {
    if (await pathExists(packagedIpk)) {
      console.warn(
        `ares-package exited with an error, but ${packagedIpk} was created successfully. Continuing.`
      );
    } else {
      throw error;
    }
  }

  const targetPath = path.join(rootDir, targetName);
  await rm(targetPath, { force: true });
  if (path.resolve(packagedIpk) !== path.resolve(targetPath)) {
    await rename(packagedIpk, targetPath);
  }
  console.log(`webOS ${resolution} package (${product}): ${targetPath}`);
}

try {
  await packageWebOs(readRequestedResolution());
} catch (error) {
  console.error("\nwebOS packaging failed:");
  console.error(error);
  process.exit(1);
}
