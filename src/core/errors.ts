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

export type ManagerErrorCode =
  | ErrorCode
  | "E_HASH_MISMATCH"
  | "E_NETWORK"
  | "E_NOT_INSTALLED"
  | "E_INSECURE_URL"
  | "E_TOO_LARGE"
  | "E_VALIDATION"
  /** The target folder was not installed by this app (no or untrustworthy .install.json). */
  | "E_INSTALL_CONFLICT"
  /** The new release ships without audio and the installed audio does not match it: the user must pick a file. */
  | "E_AUDIO_REQUIRED"
  /** A different file of the song was picked and its length does not fit the map (SPEC §5.5). */
  | "E_AUDIO_LENGTH"
  | "E_LOCKED"
  /** The user cancelled a download. */
  | "E_CANCELLED";

export class CustomSongsError extends Error {
  constructor(
    public readonly code: ManagerErrorCode,
    message: string,
    public readonly issues: ValidationIssue[] = [],
    public readonly details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "CustomSongsError";
  }
}

export function result(issues: ValidationIssue[]): ValidationResult {
  return { ok: issues.length === 0, issues };
}
