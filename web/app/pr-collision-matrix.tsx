"use client";

export type PairCell = {
  a: number;
  b: number;
  sameFiles: string[] | null;
  gitConflict?: boolean;
};
export type CollisionMatrix = {
  pairs: PairCell[];
  mergeOrder: number[] | null;
  stale?: boolean;
  checking?: boolean;
  failed?: boolean;
};

type Cell = { overlap: boolean; filesUnknown: boolean; gitUnknown: boolean; git?: boolean };

function lookup(numbers: number[], pairs: PairCell[]) {
  const index = new Map(numbers.map((n, i) => [n, i]));
  const grid: (Cell | undefined)[][] = numbers.map(() => numbers.map(() => undefined));
  for (const pair of pairs) {
    const i = index.get(pair.a);
    const j = index.get(pair.b);
    if (i === undefined || j === undefined) continue;
    const sameFiles = pair.sameFiles;
    const filesUnknown = sameFiles === null;
    const overlap = sameFiles !== null && sameFiles.length > 0;
    const gitUnknown = pair.gitConflict === undefined;
    const cell: Cell = {
      overlap,
      filesUnknown,
      gitUnknown,
      ...(gitUnknown ? {} : { git: pair.gitConflict }),
    };
    grid[i][j] = cell;
    grid[j][i] = cell;
  }
  return grid;
}

function label(cell: Cell | undefined) {
  if (!cell) return "n/a";
  if (cell.gitUnknown || cell.filesUnknown) return "Unavailable";
  if (cell.git) return cell.overlap ? "Conflict · same files" : "Conflict";
  if (cell.overlap) return "Same files";
  return "Clear";
}

/** Pairwise PR collision matrix and suggested merge order for the PR flow surface. */
export function PrCollisionMatrix({ numbers, matrix }: { numbers: number[]; matrix?: CollisionMatrix | null }) {
  if (!matrix || numbers.length < 2) return null;
  const grid = lookup(numbers, matrix.pairs);
  return (
    <section aria-label="PR collision matrix" className="space-y-2">
      <h3 className="text-sm font-medium">Conflicts and overlap</h3>
      {matrix.failed && <p role="status" className="text-sm break-words">{"Git could not compare these pull requests. It tries again in a minute." + (matrix.stale ? " This table may be out of date." : "")}</p>}
      {!matrix.failed && (matrix.checking || matrix.stale) && <p role="status" className="text-sm text-muted-foreground">{matrix.checking ? "Comparing these pull requests…" : "Comparing again. This table may be out of date."}</p>}
      {matrix.checking || (matrix.failed && !matrix.stale) ? null : <>{matrix.mergeOrder?.length
        ? <p className="text-sm break-words">Suggested merge order: {matrix.mergeOrder.map(n => `#${n}`).join(" → ")}</p>
        : <p className="text-sm break-words">No safe merge order for every conflicting PR.</p>}
      <div className="w-full max-w-full overflow-x-auto">
        <table className="text-xs border-collapse min-w-0">
          <thead>
            <tr>
              <th scope="col" className="p-1 text-left font-normal text-muted-foreground" />
              {numbers.map(n => <th key={n} scope="col" className="p-1 font-medium">#{n}</th>)}
            </tr>
          </thead>
          <tbody>
            {numbers.map((rowNum, i) => (
              <tr key={rowNum}>
                <th scope="row" className="p-1 text-left font-medium">#{rowNum}</th>
                {numbers.map((colNum, j) => (
                  <td key={colNum} className="p-1 align-top border-t max-w-[5.5rem] break-words">
                    {i === j ? "·" : label(grid[i][j])}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div></>}
    </section>
  );
}
