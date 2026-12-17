export type ErrorCode =
  | "E_SCHEMA"
  | "E_NOTES_UNSORTED"
  | "E_NOTE_DUPLICATE"
  | "E_HOLD_DURATION"
  | "E_NOTE_PAST_END"
  | "E_MISSING_FILE"
  | "E_DUPLICATE_DIFFICULTY"
  | "E_AUDIO_HASH"
  | "E_UNSAFE_PATH";

export interface ValidationIssue {
  code: ErrorCode;
  path: string;
  message: string;
}

export interface ValidationResult {
  ok: boolean;
  issues: ValidationIssue[];
}

export class CustomSongsError extends Error {
  constructor(
    public readonly code: ErrorCode | "E_HASH_MISMATCH" | "E_NETWORK" | "E_NOT_INSTALLED" | "E_INSECURE_URL" | "E_TOO_LARGE" | "E_VALIDATION",
    message: string,
    public readonly issues: ValidationIssue[] = [],
  ) {
    super(message);
    this.name = "CustomSongsError";
  }
}

export function result(issues: ValidationIssue[]): ValidationResult {
  return { ok: issues.length === 0, issues };
}
