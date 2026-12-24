import { type InstalledSkill, isHomeSkillId } from "@openbot/contracts/ipc";

export function firstSkills<Skill extends InstalledSkill>(skills: readonly Skill[], rows: number): Skill[] {
  if (skills.length <= rows) return [...skills];
  const kept = new Set(mostUsefulFirst(skills).slice(0, rows));
  return skills.filter((skill) => kept.has(skill));
}

export function firstSkillsOfEachFolder<Skill extends InstalledSkill>(
  skills: readonly Skill[],
  perFolder: number,
): Skill[] {
  const counts = new Map<string, number>();
  const kept = new Set<Skill>();
  const inFolders = skills.filter((skill) => skill.origin === "workspace");
  for (const skill of inFolders.toSorted((left, right) => (left.slug < right.slug ? -1 : 1))) {
    const folder = skill.location?.slice(0, skill.location.lastIndexOf("/")) ?? "";
    const count = counts.get(folder) ?? 0;
    if (count >= perFolder) continue;
    counts.set(folder, count + 1);
    kept.add(skill);
  }
  return skills.filter((skill) => skill.origin !== "workspace" || kept.has(skill));
}

export function skillsWithinBytes(skills: readonly InstalledSkill[], bytes: number): InstalledSkill[] {
  if (listedBytes(skills) <= bytes) return [...skills];
  const kept = new Map<InstalledSkill, InstalledSkill>();
  let used = 2;
  for (const skill of mostUsefulFirst(skills)) {
    const { description: _description, ...named } = skill;
    const size = listedBytes(named) + 1;
    if (used + size > bytes) break;
    used += size;
    kept.set(skill, named);
  }
  for (const [skill, named] of kept) {
    const size = listedBytes(skill) - listedBytes(named);
    if (used + size > bytes) break;
    used += size;
    kept.set(skill, skill);
  }
  return skills.flatMap((skill) => kept.get(skill) ?? []);
}

function listedBytes(value: InstalledSkill | readonly InstalledSkill[]): number {
  return Buffer.byteLength(JSON.stringify(value));
}

function mostUsefulFirst<Skill extends InstalledSkill>(skills: readonly Skill[]): Skill[] {
  const inFolders = skills.filter((skill) => skill.origin === "workspace");
  const usable = inFolders.filter((skill) => skill.problem === undefined);
  return [
    ...skills.filter((skill) => skill.origin !== "workspace"),
    ...usable.filter((skill) => !isHomeSkillId(skill.skillId)),
    ...usable.filter((skill) => isHomeSkillId(skill.skillId)),
    ...inFolders.filter((skill) => skill.problem !== undefined),
  ];
}
