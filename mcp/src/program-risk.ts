import { isProgramId, readSnapshot, type RiskRecord, type RiskSnapshot } from "./risk-snapshot.js";

type Metadata = Extract<RiskSnapshot, { status: "ready" }>["data"]["snapshot"];

export interface ProgramRisk {
  program_id: string | null;
  authority_type: "upgrade";
  assessment_status: RiskRecord["assessment_status"] | "not_found" | "invalid_input"
    | "missing_snapshot" | "invalid_snapshot";
  snapshot: Metadata | null;
  records: RiskRecord[];
  evidence: RiskRecord["evidence"] | null;
  missing_reasons: string[];
}

export async function queryProgramRisk(programId: unknown): Promise<ProgramRisk> {
  return (await lookupRisk(programId)).risk;
}

export async function lookupRisk(programId: unknown): Promise<{ risk: ProgramRisk; digest?: string }> {
  const empty: ProgramRisk = {
    program_id: null,
    authority_type: "upgrade",
    assessment_status: "invalid_input",
    snapshot: null,
    records: [],
    evidence: null,
    missing_reasons: [],
  };
  if (!isProgramId(programId)) return { risk: empty };
  empty.program_id = programId;
  const result = await readSnapshot();
  if (result.status !== "ready") {
    return { risk: { ...empty, assessment_status: result.status, missing_reasons: [result.reason] } };
  }

  const { snapshot, programs } = result.data;
  const row = programs[programId];
  if (!row) return { risk: { ...empty, assessment_status: "not_found", snapshot } };
  const risk: ProgramRisk = {
    program_id: programId,
    authority_type: row.authority_type,
    assessment_status: row.assessment_status,
    snapshot,
    records: [{ target: programId, ...row }],
    evidence: row.evidence,
    missing_reasons: row.missing_reasons,
  };
  return { risk, digest: result.digest };
}
