import { asRecord, finiteNonNegative, setGreatestContribution, sumContributions, type CollectorSummary } from "./shared.js";

export function collectOm(entries: unknown[]): CollectorSummary & { unknownCount: number } {
	const contributions = new Map<string, number>();
	const unknown = new Set<string>();
	for (const entry of entries) {
		const record = asRecord(entry);
		if (record?.type !== "custom" || record.customType !== "om.worker-usage") continue;
		const data = asRecord(record.data);
		if (typeof data?.id !== "string" || !data.id || typeof data.model !== "string" || !data.model) continue;
		if (data.stage !== "observer" && data.stage !== "reflector" && data.stage !== "dropper") continue;
		const usage = asRecord(data.usage);
		const cost = finiteNonNegative(asRecord(usage?.cost)?.total);
		const failed = data.stopReason === "error" || data.stopReason === "aborted"
			|| data.status === "error" || data.status === "aborted";
		const zeroTokens = usage !== null && ["input", "output", "cacheRead", "cacheWrite", "totalTokens"]
			.every((field) => usage[field] === 0)
			&& ["cacheWrite1h", "reasoning"].every((field) => usage[field] === undefined || usage[field] === 0);
		if (cost === undefined || failed && zeroTokens) unknown.add(data.id);
		else setGreatestContribution(contributions, data.id, cost);
	}
	for (const id of contributions.keys()) unknown.delete(id);
	return { cost: sumContributions(contributions), count: contributions.size, unknownCount: unknown.size };
}
