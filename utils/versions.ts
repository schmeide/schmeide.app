// What the versions view (#230, #231) reads out of builds.list, newest first.
type Listed = {
  readonly kind: string;
  readonly status: string;
  readonly version: number | null;
  readonly parentVersion?: number | null;
  readonly movedTo: number | null;
};

const RELEASES: readonly string[] = ["promote", "discard", "rollback", "branch"];

// A passed build that is a version of the app, numbered or from before versions were kept.
export const isVersion = (build: Listed): boolean =>
  build.status === "passed" && !RELEASES.includes(build.kind);

// A passed promote, discard, roll back or branch: a line between the versions.
export const isRelease = (build: Listed): boolean =>
  build.status === "passed" && RELEASES.includes(build.kind);

// The version that was live before `live`, or null. Live in turn, newest first: what each passed
// promote and roll back put live, then the first version, which went live by itself.
export const previousLive = (builds: readonly Listed[], live: number | null): number | null => {
  const numbers = builds.flatMap(({ version }) => (version === null ? [] : [version]));
  const first = numbers.length > 0 ? Math.min(...numbers) : null;
  const order = [
    ...builds
      .filter((build) => isRelease(build) && build.kind !== "discard" && build.kind !== "branch")
      .map(({ movedTo }) => movedTo),
    first,
  ];
  const previous = order[0] === live ? (order[1] ?? null) : null;
  return previous === live ? null : previous;
};

// Maps each numbered version to its effective parent version. Uses `parentVersion` when present;
// for legacy versions without `parentVersion`, falls back to the highest earlier version number
// (except for the initial build or lowest version, which has no parent).
const parentMapOf = (builds: readonly Listed[]): ReadonlyMap<number, number | null> => {
  const numbered = builds
    .filter((build): build is Listed & { readonly version: number } => build.version !== null)
    .sort((a, b) => a.version - b.version);
  const map = new Map<number, number | null>();
  for (let index = 0; index < numbered.length; index++) {
    const entry = numbered[index];
    if (entry.parentVersion !== undefined && entry.parentVersion !== null) {
      map.set(entry.version, entry.parentVersion);
    } else if (entry.kind === "initial" || index === 0) {
      map.set(entry.version, null);
    } else {
      map.set(entry.version, numbered[index - 1].version);
    }
  }
  return map;
};

// The set of version numbers on `target`'s lineage, itself included.
export const ancestorsOf = (
  builds: readonly Listed[],
  target: number | null
): ReadonlySet<number> => {
  const line = new Set<number>();
  if (target === null) return line;
  const parents = parentMapOf(builds);
  let at: number | null | undefined = target;
  while (at !== null && at !== undefined && !line.has(at)) {
    line.add(at);
    at = parents.get(at);
  }
  return line;
};

// The versions a move from `live` to `target` takes off or puts on the live app.
export const between = <T extends Listed>(
  builds: readonly T[],
  live: number,
  target: number
): readonly T[] => {
  const hasParentLinks = builds.some(
    (build) => build.parentVersion !== undefined && build.parentVersion !== null
  );
  if (!hasParentLinks) {
    return builds.filter(
      ({ version }) =>
        version !== null && version > Math.min(live, target) && version <= Math.max(live, target)
    );
  }
  const liveLine = ancestorsOf(builds, live);
  const targetLine = ancestorsOf(builds, target);
  if (targetLine.has(live)) {
    return builds.filter(
      ({ version }) => version !== null && targetLine.has(version) && !liveLine.has(version)
    );
  }
  if (liveLine.has(target)) {
    return builds.filter(
      ({ version }) => version !== null && liveLine.has(version) && !targetLine.has(version)
    );
  }
  // Across branches: going backward lists what leaves live; going forward lists what comes on.
  return target < live
    ? builds.filter(
        ({ version }) => version !== null && liveLine.has(version) && !targetLine.has(version)
      )
    : builds.filter(
        ({ version }) => version !== null && targetLine.has(version) && !liveLine.has(version)
      );
};

export type VersionTreeItem<T extends Listed> =
  | { readonly kind: "release"; readonly build: T }
  | { readonly kind: "version"; readonly build: T; readonly offBranch: readonly T[] };

// Groups versions into the current line (ancestors of `headVersion`) as full rows, with off-branch
// versions attached under the current-line version they branched from, preserving newest-first order.
export const buildVersionTree = <T extends Listed>(
  builds: readonly T[],
  headVersion: number | null
): { readonly currentLine: ReadonlySet<number>; readonly items: readonly VersionTreeItem<T>[] } => {
  const shown = builds.filter((build) => isVersion(build) || isRelease(build));
  const versions = shown.filter(isVersion);
  const currentLine = ancestorsOf(versions, headVersion);
  if (headVersion === null || !currentLine.has(headVersion)) {
    return {
      currentLine,
      items: shown.map((build) =>
        isRelease(build) ? { kind: "release", build } : { kind: "version", build, offBranch: [] }
      ),
    };
  }

  const parents = parentMapOf(versions);
  const branchPointOf = (version: number): number | null => {
    const seen = new Set<number>();
    let at: number | null | undefined = parents.get(version);
    while (at !== null && at !== undefined && !seen.has(at)) {
      if (currentLine.has(at)) return at;
      seen.add(at);
      at = parents.get(at);
    }
    return null;
  };

  // Collect off-branch versions keyed by the current-line version they branched from (newest first).
  const offByAnchor = new Map<number, T[]>();
  const collapsed = new Set<number>();
  for (const build of versions) {
    if (build.version === null || currentLine.has(build.version)) continue;
    const anchor = branchPointOf(build.version);
    if (anchor === null) continue;
    const list = offByAnchor.get(anchor) ?? [];
    list.push(build);
    offByAnchor.set(anchor, list);
    collapsed.add(build.version);
  }

  const items: VersionTreeItem<T>[] = [];
  for (const build of shown) {
    if (isRelease(build)) {
      items.push({ kind: "release", build });
      continue;
    }
    if (build.version !== null && collapsed.has(build.version)) continue;
    items.push({
      kind: "version",
      build,
      offBranch: build.version === null ? [] : (offByAnchor.get(build.version) ?? []),
    });
  }

  return { currentLine, items };
};
