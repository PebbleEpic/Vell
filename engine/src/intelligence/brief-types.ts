/** Explicit local repository evidence. These are observations, not inferred
 * implementation facts or commands to execute. */
export type BriefFile = {
  path: string;
  digest: string;
  bytes: number;
  score: number;
  reason: string[];
  excerpts: {
    firstLine: number;
    lastLine: number;
    text: string;
  }[];
};
export type BriefInventory = {
  visited: number;
  files: number;
  skipped: number;
  truncated: boolean;
  languages: {name: string; count: number; bytes: number}[];
  roots: {name: string; count: number}[];
  manifestFiles: string[];
};
export type ProjectBrief = {
  version: 1;
  query: string;
  inventory: BriefInventory;
  candidatesExamined: number;
  bytesRead: number;
  incomplete: boolean;
  reason: string[];
  evidence: BriefFile[];
  instructions: BriefFile[];
  digest: string;
};
export type BriefOptions = {
  maxCandidates?: number;
  maxFiles?: number;
  maxBytes?: number;
  excerptLines?: number;
  signal?: AbortSignal;
};
export const BRIEF_LIMITS=Object.freeze({
  queryBytes: 4096,
  queryTerms: 48,
  inventoryFiles: 5000,
  candidateFiles: 120,
  evidenceFiles: 16,
  readBytes: 4*1024*1024,
  outputBytes: 32*1024,
  excerptLines: 24,
  guidanceFiles: 12,
  maxFileBytes: 128*1024,
  snippetsPerFile: 2,
  maxLineBytes: 1000,
});
