/** 2.154.0: the kind of an archived file is part of its storage path (/api/archive) — only these three, never free text */
export const ARCHIVE_KINDS = ['video', 'image', 'audio'] as const;
export type ArchiveKind = (typeof ARCHIVE_KINDS)[number];
export const archiveKind = (v: unknown): ArchiveKind | null =>
  (ARCHIVE_KINDS as readonly unknown[]).includes(v) ? (v as ArchiveKind) : null;
