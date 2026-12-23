const MAX_NAMES = 3;

/** One line per warning, naming the files it is about. */
export function importWarningLines(
  files: Array<{ name: string; warnings?: string[] }>,
): string[] {
  const byWarning = new Map<string, string[]>();
  for (const { name, warnings = [] } of files)
    for (const warning of warnings) {
      const names = byWarning.get(warning);
      if (names) names.push(name);
      else byWarning.set(warning, [name]);
    }
  return [...byWarning].map(([warning, names]) => {
    const more = names.length - MAX_NAMES;
    const listed = names.slice(0, MAX_NAMES).join(", ");
    return `${warning.replace(/\.$/, "")}: ${listed}${more > 0 ? ` and ${more} more` : ""}`;
  });
}
