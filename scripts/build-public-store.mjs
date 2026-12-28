import { destination } from "./prepare-public-store.mjs";
import { spawn } from "node:child_process";
import { rm, copyFile, readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PRODUCT_CONNECT, PRODUCT_FULL, connectArtifactName } from "./connectProducts.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function run(script, args = [], env = {}) {
  await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script, ...args], {
      cwd: destination,
      env: { ...process.env, ...env },
      stdio: "inherit"
    });
    child.on("error", reject);
    child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`${script} failed ${code}`))));
  });
}

await run("scripts/build.mjs");
// Store edition excludes optional plugin runtime assets for both products.
for (const file of [
  "assets/runtime/plugin-worker.js",
  "assets/libs/quickjs-emscripten.global.js",
  "assets/libs/quickjs-mvp.wasm"
]) {
  await rm(path.join(destination, "dist", file), { force: true });
}

const app = JSON.parse(await readFile(path.join(destination, "dist/appinfo.json"), "utf8"));
const version = String(app.version);
const products = [PRODUCT_CONNECT, PRODUCT_FULL];
for (const product of products) {
  await run("scripts/package-webos.mjs", [`--product=${product}`], { NUVIO_CONNECT_PRODUCT: product });
  await run("scripts/package-tizen.mjs", [`--product=${product}`], {
    NUVIO_CONNECT_PRODUCT: product,
    TIZEN_INCLUDE_PLUGIN_SERVICE: "0",
    TIZEN_STORE_BUILD: "0"
  });
}

const expectedFiles = [];
for (const product of products) {
  expectedFiles.push(
    connectArtifactName({ platform: "webos", product, version, resolution: "1920x1080", explicitProduct: true }),
    connectArtifactName({ platform: "tizen", product, version, explicitProduct: true })
  );
}
const available = await readdir(destination);
for (const name of expectedFiles) {
  if (!available.includes(name)) {
    throw new Error(`Expected product package was not created: ${name}`);
  }
}
for (const product of products) {
  const ipk = connectArtifactName({ platform: "webos", product, version, resolution: "1920x1080", explicitProduct: true });
  const wgt = connectArtifactName({ platform: "tizen", product, version, explicitProduct: true });
  const suffix = product === PRODUCT_CONNECT ? "connect" : "full";
  const outputs = [
    [`RoosterTV-smart-store-candidate-${suffix}.ipk`, ipk],
    [`RoosterTV-smart-store-candidate-${suffix}.wgt`, wgt]
  ];
  for (const [outputName, sourceName] of outputs) {
    const output = path.join(root, outputName);
    await copyFile(path.join(destination, sourceName), output);
    console.log(`Store candidate (${product}) ${output}`);
  }
}
console.log(`Store candidates created for ${products.length} products and 2 platforms each.`);
