import { ancestorsOf, between, buildVersionTree, isRelease, previousLive } from "../versions";

const version = (number: number, parentVersion: number | null = null, kind = "change") => ({
  kind,
  status: "passed",
  version: number,
  parentVersion,
  movedTo: number,
});
const release = (kind: string, movedTo: number | null, status = "passed") => ({
  kind,
  status,
  version: null,
  parentVersion: null,
  movedTo,
});

describe("isRelease", () => {
  it("treats branch builds as releases, not versions", () => {
    expect(isRelease(release("branch", 3))).toBe(true);
    expect(isRelease(release("branch", 3, "failed"))).toBe(false);
  });
});

describe("previousLive", () => {
  it("is the version a promote or roll back replaced, or the first version", () => {
    expect(previousLive([version(3), release("promote", 2), version(2), version(1)], 2)).toBe(1);
    expect(
      previousLive(
        [
          release("rollback", 1),
          release("branch", 2),
          release("discard", 2),
          release("promote", 3),
          version(1),
        ],
        1
      )
    ).toBe(3);
  });

  it("is null while the first version is live, or when the list does not match what is live", () => {
    expect(previousLive([version(2), version(1)], 1)).toBeNull();
    expect(previousLive([release("promote", 3), version(1)], 2)).toBeNull();
    expect(previousLive([release("promote", 2, "failed"), version(2), version(1)], 1)).toBeNull();
  });
});

describe("between", () => {
  it("lists the versions after the lower one, up to the higher one", () => {
    const builds = [version(4), version(3), release("promote", 2), version(2), version(1)];
    expect(between(builds, 3, 1).map((build) => build.version)).toEqual([3, 2]);
    expect(between(builds, 1, 3).map((build) => build.version)).toEqual([3, 2]);
  });

  it("follows branches when parentVersion is known", () => {
    // 1 -> 2 -> 3 -> 4 -> 5, and 3 -> 6
    const builds = [
      version(6, 3),
      version(5, 4),
      version(4, 3),
      version(3, 2),
      version(2, 1),
      version(1, null, "initial"),
    ];
    // Moving from live 5 back to 3 leaves out 5 and 4, not 6.
    expect(between(builds, 5, 3).map((build) => build.version)).toEqual([5, 4]);
    // Moving from live 3 forward to 6 puts on 6, not 4 or 5.
    expect(between(builds, 3, 6).map((build) => build.version)).toEqual([6]);
  });
});

describe("ancestorsOf", () => {
  it("walks parentVersion links on a branched tree", () => {
    const builds = [
      version(6, 3),
      version(5, 4),
      version(4, 3),
      version(3, 2),
      version(2, 1),
      version(1, null, "initial"),
    ];
    expect([...ancestorsOf(builds, 6)].sort((a, b) => a - b)).toEqual([1, 2, 3, 6]);
    expect([...ancestorsOf(builds, 3)].sort((a, b) => a - b)).toEqual([1, 2, 3]);
  });

  it("falls back to linear order when parentVersion is null", () => {
    const builds = [version(3), version(2), version(1, null, "initial")];
    expect([...ancestorsOf(builds, 3)].sort((a, b) => a - b)).toEqual([1, 2, 3]);
  });
});

describe("buildVersionTree", () => {
  it("keeps current-line versions at top level and groups off-branch versions under their branch point", () => {
    // 1 -> 2 -> 3 -> 4 -> 5, and 3 -> 6 (working on 6).
    const builds = [
      version(6, 3),
      release("branch", 3),
      version(5, 4),
      version(4, 3),
      version(3, 2),
      version(2, 1),
      version(1, null, "initial"),
    ];
    const tree = buildVersionTree(builds, 6);
    expect(tree.currentLine).toEqual(new Set([1, 2, 3, 6]));
    expect(
      tree.items.map((item) =>
        item.kind === "release"
          ? `release:${item.build.kind}:${item.build.movedTo}`
          : {
              version: item.build.version,
              offBranch: item.offBranch.map((child) => child.version),
            }
      )
    ).toEqual([
      { version: 6, offBranch: [] },
      "release:branch:3",
      { version: 3, offBranch: [5, 4] },
      { version: 2, offBranch: [] },
      { version: 1, offBranch: [] },
    ]);
  });

  it("groups versions built after the working version under the working version", () => {
    // Working from 3 while 4 and 5 exist on the old branch.
    const builds = [
      release("branch", 3),
      version(5, 4),
      version(4, 3),
      version(3, 2),
      version(2, 1),
      version(1, null, "initial"),
    ];
    const tree = buildVersionTree(builds, 3);
    expect(tree.currentLine).toEqual(new Set([1, 2, 3]));
    expect(
      tree.items
        .filter((item) => item.kind === "version")
        .map((item) => ({
          version: item.build.version,
          offBranch: item.offBranch.map((child) => child.version),
        }))
    ).toEqual([
      { version: 3, offBranch: [5, 4] },
      { version: 2, offBranch: [] },
      { version: 1, offBranch: [] },
    ]);
  });
});
