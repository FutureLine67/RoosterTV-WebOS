// Only source inputs belong in a fresh build stage. Package caches and old
// release archives can be much larger than the source and are rebuilt there.
export function isStoreBuildInput(relative) {
  const parts = relative.split(/[\\/]/);
  if ([".git", "node_modules", "dist", ".cache", ".rooster-ci"].includes(parts[0])) return false;
  return parts.length !== 1 || !/\.(ipk|wgt|zip|tpk)$/i.test(parts[0]);
}
