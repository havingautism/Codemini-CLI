import test from "node:test";
import assert from "node:assert/strict";
import {
  buildSkillBatchMetadata,
  groupSkillsByPackage,
  skillPackageGroupKey,
  skillPackageSourceKind,
} from "../codemini-web/client/src/lib/skill-display.js";

test("groupSkillsByPackage groups remote skills and leaves local ungrouped", () => {
  const skills = [
    {
      name: "alpha",
      scope: "global",
      packageSource: "https://github.com/acme/tools",
      packageName: "acme/tools",
      source: "https://github.com/acme/tools",
      mode: "agent_requested",
      enabled: true,
    },
    {
      name: "beta",
      scope: "global",
      packageSource: "https://github.com/acme/tools",
      packageName: "acme/tools",
      source: "https://github.com/acme/tools",
      mode: "always",
      enabled: true,
    },
    {
      name: "local-one",
      scope: "global",
      source: "web-create",
      mode: "manual",
      enabled: true,
    },
    {
      name: "builtin-help",
      scope: "builtin",
      source: "builtin",
      mode: "manual",
      enabled: true,
    },
  ];

  const grouped = groupSkillsByPackage(skills);
  assert.equal(grouped.packages.length, 1);
  assert.equal(grouped.packages[0].packageName, "acme/tools");
  assert.equal(grouped.packages[0].sourceKind, "git");
  assert.deepEqual(
    grouped.packages[0].items.map((item) => item.name),
    ["beta", "alpha"],
  );
  assert.deepEqual(
    grouped.ungrouped.map((item) => item.name),
    ["builtin-help", "local-one"],
  );
});

test("skillPackageSourceKind separates npx, git, and local sources", () => {
  assert.equal(skillPackageSourceKind("npx skills@latest add acme/tools"), "npx");
  assert.equal(skillPackageSourceKind("npm:@acme/skills"), "npx");
  assert.equal(skillPackageSourceKind("https://github.com/acme/tools"), "git");
  assert.equal(skillPackageSourceKind("acme/tools"), "git");
  assert.equal(skillPackageSourceKind("git@github.com:acme/tools.git"), "git");
  assert.equal(skillPackageSourceKind("E:\\skills\\mine"), "local");
  assert.equal(skillPackageSourceKind("web-create"), "local");
  assert.equal(skillPackageSourceKind(""), "local");
});

test("skillPackageGroupKey groups a remote package in the single installation domain", () => {
  const globalSkill = {
    name: "alpha",
    scope: "global",
    packageSource: "owner/repo",
    source: "owner/repo",
  };
  const projectSkill = {
    name: "alpha",
    scope: "project",
    projectDir: "E:/proj",
    packageSource: "owner/repo",
    source: "owner/repo",
  };
  assert.equal(
    skillPackageGroupKey(globalSkill),
    skillPackageGroupKey(projectSkill),
  );
});

test("batch updates preserve every field the user did not choose", () => {
  const manual = { scope: "global", mode: "manual" };
  assert.deepEqual(buildSkillBatchMetadata(manual, {}), {});
  assert.deepEqual(buildSkillBatchMetadata(manual, { enabled: false }), { enabled: false });
  assert.deepEqual(buildSkillBatchMetadata(manual, { contexts: ["daily"] }), { contexts: ["daily"] });
  assert.deepEqual(buildSkillBatchMetadata(manual, { mode: "agent_requested" }), {
    mode: "agent_requested", disableModelInvocation: false,
  });
  const builtin = { scope: "builtin", mode: "manual" };
  assert.deepEqual(buildSkillBatchMetadata(builtin, { enabled: true, mode: "always" }), { mode: "always" });
  const locked = { source: "https://github.com/acme/tools", routingAuthorLocked: true };
  assert.deepEqual(buildSkillBatchMetadata(locked, { mode: "always", enabled: true }), { enabled: true });
});
