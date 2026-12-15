import type { TaskType } from '../types';

/** Portable authoring manifests. Paths are relative to their owning manifest. */
export type TargetKind = 'group' | 'problemset' | 'problem';
export type Section =
  | 'legend'
  | 'input'
  | 'output'
  | 'scoring'
  | 'interaction'
  | 'notes'
  | 'tutorial';

export interface ParsedStatement {
  name: string;
  timeLimit: number;
  memoryLimit: number;
  inputFile: string;
  outputFile: string;
  sections: Partial<Record<Section, string>>;
  samples: { input: string }[];
  warnings: string[];
}

export interface LatexProfile {
  directory: string;
  entry: string;
  engine: 'xelatex';
  /** Optional replacement style file, resolved against the import config root. */
  stylesheet?: string;
}

export interface SourceProblem {
  source: string;
  id?: string;
  tex?: string;
  name?: string;
  interactive?: boolean;
  taskType?: TaskType;
}

export interface SourceSet {
  id: string;
  name: string;
  source: string;
  latexProfile?: string;
  language?: string;
  pdfOutput?: string;
  problems?: SourceProblem[];
}

export interface ImportConfig {
  version: 1;
  group: { name: string };
  latex: {
    defaultProfile: string;
    profiles: Record<string, LatexProfile>;
    pathAliases: Record<string, string>;
  };
  problemsets: SourceSet[];
}

export interface CollectionManifest {
  version: 1;
  kind: 'group' | 'problemset';
  name: string;
  entries: { id: string; name: string; path: string }[];
  pdfOutput?: string;
}

export interface LatexManifest {
  version: 1;
  kind: 'problem';
  name: string;
  entry: string;
  sourceRoot: string;
  engine: 'xelatex';
  aliases: Record<string, string>;
  /** Exact names used only by usepackage/RequirePackage, not directory prefixes. */
  packageAliases?: Record<string, string>;
}

export interface ImportOptions {
  /** Explicit opt-in to split statement bodies and import examples. */
  statementContent?: boolean;
  target: string;
  config?: string;
  set?: string;
  dryRun?: boolean;
  update?: boolean;
}
