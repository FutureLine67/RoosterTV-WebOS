import { shouldOpenSources } from "./sourceRouting.js";
import { ExperienceModeStore } from "../../data/local/experienceModeStore.js";

export async function resolveExperienceRoute(profileId) {
  if (await shouldOpenSources(profileId)) return "settings";
  const experience = ExperienceModeStore.getForProfile(profileId);
  if (!experience.mode) ExperienceModeStore.setForProfile(profileId, { mode: "ESSENTIAL" });
  return "home";
}
