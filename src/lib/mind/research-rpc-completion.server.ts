import { buildEvidenceReport, enrichResearchResult } from "./research-evidence.server.ts";
import { mergeResearchEvidence } from "./research-followup.ts";
import { saveResearchReport, type SavedResearch } from "./research-library.server.ts";
import type { ResearchResult } from "./research.ts";

type Input = {
  owner: string; query: string; result: ResearchResult; deep: boolean; inspect: boolean;
  saveToAccount: boolean; projectId?: string; previous: SavedResearch | null; mayInspect: () => Promise<boolean>;
};
type Dependencies = { enrich?: typeof enrichResearchResult; save?: typeof saveResearchReport };

/** Complete the existing search RPC without initiating a second provider/model dispatch.
 * Browser-local/Chat searches never acquire account persistence implicitly.
 * A retry persists the merged report, but returns only the current attempt to the local report merger.
 */
export async function completeResearchRpc(input: Input, deps: Dependencies = {}): Promise<ResearchResult> {
  const depth = input.deep ? "deep" as const : "quick" as const;
  let result = input.result;
  if (input.inspect) {
    result = await (deps.enrich ?? enrichResearchResult)(result, input.query, result.ok ? depth : "quick", { beforeInspect: input.mayInspect, circuitKey: "owner:" + input.owner + ":research:source" });
  }
  const evidenceSummary = result.summary || "";
  const answer = result.providerAnswer?.trim();
  const summary = answer && evidenceSummary && answer !== evidenceSummary
    ? answer + "\n\n" + evidenceSummary
    : answer || evidenceSummary || undefined;
  result = { ...result, summary };
  if (!input.saveToAccount || (!result.ok && !input.previous)) return result;
  const stored = input.previous ? mergeResearchEvidence(input.previous.result, result) : result;
  const storedReport = buildEvidenceReport(stored, depth);
  storedReport.uncertainties = [...new Set([...storedReport.uncertainties, ...(result.report?.uncertainties ?? [])])];
  const storageResult = { ...stored, persistence: undefined, report: storedReport };
  try {
    const saved = await (deps.save ?? saveResearchReport)(input.owner, {
      question: input.query, result: storageResult, projectId: input.projectId,
      ...(input.previous ? { reportId: input.previous.reportId, expectedRevision: input.previous.revision } : {}),
    });
    return { ...result, persistence: { saved: true, ...saved } };
  } catch {
    return { ...result, persistence: { saved: false, error: "The current evidence could not be saved to your account. Keep or export the browser copy; previously saved account revisions were not changed." } };
  }
}
