import { type ApiProject, type ForgeApiResponse, OversizedAnswer } from "../../api";
import type { WorkflowRun } from "../../workflows";
import type { GitHubWatchFacts, GitHubWatchReads } from "./watchReads";
import { type RunJson, type RunsTogether, runOf } from "./workflows";

/**
 * What the project's own GitHub calls tell of its workflow runs
 * (docs/forge.md, "Reading many runs together"): a list of runs names each as
 * its own read does, so reading those runs next costs no REST call, and a
 * write to its workflows ends what was known of every finished run.
 */
export class GitHubRunCalls implements RunsTogether {
  constructor(
    private readonly facts: GitHubWatchFacts,
    private readonly options: {
      host: string;
      project: () => ApiProject | null;
      signIn: () => string | undefined;
      reads: () => GitHubWatchReads;
    },
  ) {}

  /** The project's page, as its runs' addresses begin. */
  page(): string {
    const project = this.options.project();
    return `https://${this.options.host}/${project?.owner}/${project?.name}`;
  }

  reads(): GitHubWatchReads {
    return this.options.reads();
  }

  get finished() {
    return this.facts.finished;
  }

  reader(): string | undefined {
    const signIn = this.options.signIn();
    return signIn && this.options.project() ? `${signIn}\n${this.page()}` : undefined;
  }

  heard(run: WorkflowRun): void {
    this.facts.keepRun(this.page(), run);
    const reader = this.reader();
    if (reader) this.finished.heard(reader, run);
  }

  /** Makes a gateway call, hearing its list of runs even when it is too long to answer. */
  async through(
    method: string,
    path: string,
    call: () => Promise<ForgeApiResponse>,
  ): Promise<ForgeApiResponse> {
    try {
      const answer = await call();
      this.heardList(method, path, answer);
      return answer;
    } catch (caught) {
      if (caught instanceof OversizedAnswer && caught.answer)
        this.heardList(method, path, caught.answer);
      throw caught;
    } finally {
      this.wrote(method, path);
    }
  }

  /** A write to the project's workflows, answered or not, may have set any finished run going again. */
  wrote(method: string, path: string): void {
    if (method !== "GET" && method !== "HEAD" && this.workflowPath(path) !== undefined)
      this.finished.forget(this.page());
  }

  private heardList(method: string, path: string, answer: ForgeApiResponse): void {
    if (method !== "GET" || answer.status !== 200) return;
    if (!/^\/(workflows\/[^/?]+\/)?runs(\?|$)/.test(this.workflowPath(path) ?? "")) return;
    try {
      const { workflow_runs } = JSON.parse(answer.body) as { workflow_runs: RunJson[] };
      for (const run of workflow_runs) this.heard(runOf(run));
    } catch (caught) {
      console.warn("[forge] a list of workflow runs was not read for later:", caught);
    }
  }

  /** What follows `/actions` in an API path of the project's workflows. */
  private workflowPath(path: string): string | undefined {
    const project = this.options.project();
    const at = /^\/repos\/([^/?]+\/[^/?]+)\/actions(\/.*)$/.exec(path);
    if (!project || !at) return undefined;
    const own = `${encodeURIComponent(project.owner)}/${encodeURIComponent(project.name)}`;
    return at[1]?.toLowerCase() === own.toLowerCase() ? at[2] : undefined;
  }
}
