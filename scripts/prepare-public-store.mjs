import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { transformAsync } from "@babel/core";
import { isStoreBuildInput } from "./storeBuildInputs.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const stage = await mkdir(path.join(os.tmpdir(), "roostertv-smart-store-" + Date.now()), { recursive: true });
const destination = stage || path.join(os.tmpdir(), "roostertv-smart-store-" + Date.now());
await cp(root, destination, {
  recursive: true,
  filter: file => isStoreBuildInput(path.relative(root, file))
});
const { symlink } = await import("node:fs/promises");
await symlink(path.join(root, "node_modules"), path.join(destination, "node_modules"), "junction");

async function replaceMethods(relative, overrides) {
  const filename = path.join(destination, relative);
  const source = await readFile(filename, "utf8");
  const found = new Set();
  const result = await transformAsync(source, {
    configFile: false, babelrc: false,
    plugins: [({ types: t, template }) => ({
      visitor: {
        "ClassMethod|ObjectMethod"(node) {
          const name = node.node.key.name;
          if (!Object.hasOwn(overrides, name)) return;
          found.add(name);
          node.node.body = t.blockStatement(template.statements.ast(overrides[name]));
        }
      }
    })]
  });
  for (const name of Object.keys(overrides)) {
    if (!found.has(name)) throw new Error("Missing store operation " + relative + " " + name);
  }
  await writeFile(filename, result.code);
}

await replaceMethods("js/data/repository/addonRepository.js", {
  getInstalledAddonUrls: "return [];",
  getCachedInstalledAddons: "return [];",
  getInstalledAddons: "return options.includeMediaServers ? MediaServerRepository.addons() : [];",
  refreshInstalledAddons: "return [];",
  fetchAddon: 'return {status:"error", message:"Provider installation unavailable."};',
  addAddon: 'throw new Error("Provider installation unavailable.");',
  removeAddon: "return false;",
  setAddonOrder: "return false;",
  setAddonEnabledStates: "return false;",
  setAddonDisplayNameOverrides: "return false;",
  restoreManifestCache: "",
  scheduleManifestCachePersist: "",
  canEdit: "return false;"
});

await writeFile(path.join(destination, "js/data/remote/api/addonApi.js"), `
function unavailable() { return Promise.reject(new Error("Add-on services unavailable in this edition.")); }
export const AddonApi = {
  getManifest: unavailable,
  getMeta: unavailable,
  getStreams: unavailable,
  getSubtitles: unavailable
};
`);

// Repository call sites also use these individual transport modules. Disable
// them at the network boundary so cached or built-in providers cannot execute.
for (const [file, exported, method] of [
  ["catalogApi.js", "CatalogApi", "getCatalog"],
  ["metaApi.js", "MetaApi", "getMeta"],
  ["streamApi.js", "StreamApi", "getStreams"],
  ["subtitleApi.js", "SubtitleApi", "getSubtitles"]
]) {
  await writeFile(path.join(destination, "js/data/remote/api", file),
    `export const ${exported} = {${method}() { return Promise.reject(new Error("Add-on services unavailable in this edition.")); }};`);
}
await replaceMethods("js/data/repository/subtitleRepository.js", {
  resolveCanonicalId: 'return "";'
});

// Replace the executable provider manager, removing its runtime dependency tree.
const pluginFile = path.join(destination, "js/core/player/pluginManager.js");
const pluginSource = await readFile(pluginFile, "utf8");
const methods = [...pluginSource.slice(pluginSource.indexOf("export const PluginManager =")).matchAll(/^  (?:async )?([a-zA-Z]\w*)\(/gm)].map(match => match[1]);
const returns = {
  getCapabilitySnapshot: 'return {executable:false,candidate:false,quota:{},runtimeStatus:"disabled"};',
  getRuntimeStatus: 'return Promise.resolve(this.getCapabilitySnapshot());',
  getSummary: 'return {repositories:[],scrapers:[],sources:[],settings:{pluginsEnabled:false},runtime:this.getCapabilitySnapshot()};',
  getSearchTimeoutMs: "return 0;",
  getEffectiveProfileId: "return 1;",
  hasCompatibleScrapers: "return false;",
  executeScrapersStreaming: "return Promise.resolve([]);",refreshInstalledRepositories:"return Promise.resolve([]);",reconcileWithRemoteRepoUrls:"return Promise.resolve([]);"
};
const emptyLists = new Set(["listRepositories", "listScrapers", "listPluginSources"]);
await writeFile(pluginFile, `export const ANDROID_PLUGIN_MANAGEMENT_USER_AGENT = "";
export function androidResultString() { return ""; }
export function resultToStream() { return null; }
export const PluginManager = {
  get pluginsEnabled() {return false;},
  get groupStreamsByRepository() {return false;},
  ${methods.map(name => name + "() {" + (returns[name] || (emptyLists.has(name) ? "return [];" : 'throw new Error("Provider execution unavailable.");')) + "}").join(",\n")}
};`);

await replaceMethods("js/ui/screens/settings/settingsScreenMethods-07-render-plugins-section.js", {
  renderPluginsSection: 'return "";',
  renderContentDiscoverySection: `if (this.mediaServersView) return renderMediaServersSection(this);
    localSettings(this);
    this.actionMap.set("contentDiscovery:servers", () => {this.mediaServersView = "list";});
    this.actionMap.set("contentDiscovery:skip", () => Router.navigate("home"));
    return '<div class="settings-group-card"><h2>Sources</h2>' +
      this.renderActionRow({focusKey:"contentDiscovery:iptv",title:"Live TV playlists",leadingIcon:"live_tv"}) +
      this.renderActionRow({focusKey:"contentDiscovery:servers",title:"Media servers",leadingIcon:"dns"}) +
      (this.addSource ? this.renderActionRow({focusKey:"contentDiscovery:skip",title:"Skip for now"}) : "") + '</div>';`
});

await writeFile(path.join(destination, "js/core/profile/librarySyncService.js"),
  'export const LibrarySyncService = {getLastPullStatus(){return {state:"ok"};},async pull(){return [];},async push(){return true;}};');
await writeFile(path.join(destination, "js/core/profile/pluginSyncService.js"),
  'export function mapRemotePluginRows(){return [];} export function buildPluginPushRows(){return [];} export const PluginSyncService = {ensureReadyForPull(){return Promise.resolve(false);},getLastPullStatus(){return "unsupported";},getLastPullError(){return null;},async pull(){return [];},async push(){return true;}};');
const routing = path.join(destination, "js/ui/navigation/routerMethods-02-complete-route-return-back-guard.js");
let routingSource = await readFile(routing, "utf8");
const navigation = "async navigate(routeName, params = {}, options = {}) {";
if (!routingSource.includes(navigation)) throw new Error("Navigation contract changed.");
routingSource = routingSource.replace(navigation, navigation + '\nif (["plugin","plugins","addonOrder","catalogOrder","essentialAddonSetup"].includes(routeName)) { routeName = "settings"; params = {addSource:true}; }');
await writeFile(routing, routingSource);
const sourceSetup = path.join(destination, "js/core/profile/sourceSetup.js");
let setup = await readFile(sourceSetup, "utf8");
const end = setup.indexOf("// A failed or timed-out");
if (end < 0) throw new Error("Source setup contract changed.");
setup = 'export function hasMediaSource({servers, playlists}) { return [...servers, ...playlists].some(source => source && source.enabled !== false); }\n\n' + setup.slice(end);
await writeFile(sourceSetup, setup);
const experienceFile = path.join(destination, "js/ui/screens/onboarding/experienceModeSelectionScreen.js");
let experience = await readFile(experienceFile, "utf8");
for (const [key, description] of [
  ["experience_mode_essential_card_subtitle", "Playlists, media servers, playback basics, Trakt, and account settings."],
  ["experience_mode_advanced_card_subtitle", "Full settings, layout controls, playback, and diagnostics."]
]) {
  const expression = new RegExp('t\\("' + key + '", "[^"\\n]*"\\)');
  if (!expression.test(experience)) throw new Error("Experience setup contract changed: " + key);
  experience = experience.replace(expression, JSON.stringify(description));
}
await writeFile(experienceFile, experience);
const webosPackaging = path.join(destination, "scripts/package-webos.mjs");
let packaging = await readFile(webosPackaging, "utf8");
packaging = packaging.replace("stageApp(resolution), stageService(), stagePluginService()", "stageApp(resolution), stageService()");
packaging = packaging.replace("packageArgs.push(serviceStageDir, pluginServiceStageDir);", "packageArgs.push(serviceStageDir);");
await writeFile(webosPackaging, packaging);
await writeFile(path.join(destination, "STORE-EDITION"), "Provider installation and execution excluded.\n");
console.log(destination);

export { destination };
