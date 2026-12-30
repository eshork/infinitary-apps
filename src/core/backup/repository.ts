/** A refusal whose words are for the person: the backup stops and Settings says why. */
export class BackupRefusal extends Error {
  constructor(
    message: string,
    /** Set when the answer is a question: the person confirms and asks again. */
    readonly asks?: "public",
  ) {
    super(message);
    this.name = "BackupRefusal";
  }
}

export type ResolvedRepository = {
  /** What git pushes to and fetches from. */
  address: string;
  /** GitHub's numeric id, or the address for a repository GitHub does not name. */
  id: string;
  /** What Settings shows. */
  name: string;
  /** Null for an address GitHub does not answer for. */
  private: boolean | null;
};

const GITHUB_NAME = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}$/;
const GITHUB_URL = /^https:\/\/(?:www\.)?github\.com\/([^/\s]+\/[^/\s]+?)(?:\.git)?\/?$/i;

/** `owner/name` of a GitHub repository, from that or its web address; undefined for any other text. */
export function githubName(value: string): string | undefined {
  const text = value.trim();
  const named = GITHUB_URL.exec(text)?.[1] ?? text;
  return GITHUB_NAME.test(named) ? named : undefined;
}

/**
 * An address git can push to that is not on GitHub: a web or ssh address or a
 * folder on this computer. Anything else, including git's `ext::` transport
 * that runs a command, is refused.
 */
export function plainAddress(value: string): string | undefined {
  const text = value.trim();
  if (text === "" || text.startsWith("-") || /[\s\0]/.test(text)) return undefined;
  if (/^(?:https?|ssh):\/\/[^/]+\/.+/i.test(text)) return text;
  if (/^[\w.-]+@[\w.-]+:[^\s]+$/.test(text)) return text;
  if (/^(?:\/|[A-Za-z]:[\\/])/.test(text)) return text;
  return undefined;
}
