# A workflow read takes many runs

INF-18531 measured who used GitHub's hourly calls: two reviews of the same week read about 3,300 finished runs one at a time and filled the whole hour.
The captain chose its first cut, "Make reading old runs cheap, and make bulk reading wait"; this is the first half.

## What a crewmate now reads

- read_workflow's `runId` takes one run id or up to 50, and its description says so: "Repeat; up to 50".
  On commands the call template shows it as `--run-id`'s placeholder.
  Home: the field's description in `READ_WORKFLOW_TOOL` (`src/core/pi/forgeTools.ts`).
- read_workflow's description adds when to do it and what it costs: several finished runs take one request together where each alone takes two, each answers as it would alone, and a job's log takes one run id.
  Home: the tool's description.

A read of one run is unchanged.
The first mate's prompt and tools are unchanged beyond the help row named below; it does not hold this tool.

The commands block for a crewmate holding every bridged tool grows by 13 characters, about 4 tokens, which keeps the call templates just under their cap of 920.
On tools, the tool's description grows by 193 characters and its schema by the list form, about 85 tokens together.

A verb's help now gives the whole shape of any field that takes one item or a list, so `--run-id` names its limit of 50 there.
The first mate's fields of that kind read the same way, such as `string | string[] (items at least 1)` in place of `string or string[]`.

## Altered sentences

From `node scripts/served-sentences.ts`, in the prompt and the call template alike:

- Before: `infinitary-forge-axi workflow --run-id <runId> ...`.
  After: `infinitary-forge-axi workflow --run-id "<Repeat; up to 50>" ...`.
  Kept: the flag still takes a run id, and now says it can be repeated.
