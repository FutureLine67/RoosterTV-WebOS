import { shouldOpenSources } from "./sourceRouting.js";
import { ExperienceModeStore } from "../../data/local/experienceModeStore.js";
import { LayoutPreferences } from "../../data/local/layoutPreferences.js";

export async function resolveExperienceRoute(profileId) {
  if (await shouldOpenSources(profileId)) return "settings";
  const experience = ExperienceModeStore.getForProfile(profileId);
  const layout = LayoutPreferences.getForProfile(profileId);
  return experience.mode || layout.hasChosenLayout ? "home" : "experienceModeSelection";
}
