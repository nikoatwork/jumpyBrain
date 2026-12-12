// Match equal source lines in order, including repeated paragraphs. Linear space
// and time; this is a presentation hint, not an edit script or a merge algorithm.
export function externalLineChanges(before: string, after: string) {
  const oldLines = before.split("\n"), lines = after.split("\n");
  const positions = new Map<string, { indices: number[]; next: number }>();
  oldLines.forEach((line, index) => {
    if (!positions.has(line)) positions.set(line, { indices: [], next: 0 });
    positions.get(line)!.indices.push(index);
  });
  let last = -1;
  const matches = lines.map((line) => {
    const entry = positions.get(line);
    if (!entry) return -1;
    while (entry.next < entry.indices.length && entry.indices[entry.next]! <= last) entry.next++;
    if (entry.next === entry.indices.length) return -1;
    return last = entry.indices[entry.next++]!;
  });
  return { matches, changed: matches.map((match, index) => match < 0 && Boolean(lines[index]?.trim())) };
}
