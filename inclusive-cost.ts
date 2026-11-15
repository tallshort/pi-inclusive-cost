import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

import { collectArchimedes } from "./collectors/archimedes.js";
import { collectBacnh85 } from "./collectors/bacnh85.js";
import { collectBetter } from "./collectors/better.js";
import { collectDynamicWorkflows } from "./collectors/dynamic-workflows.js";
import { collectFabric } from "./collectors/fabric.js";
import { collectFerris } from "./collectors/ferris.js";
import { collectHerdrSessions } from "./collectors/herdr-sessions.js";
import { collectJ0k3r } from "./collectors/j0k3r.js";
import { collectLite } from "./collectors/lite.js";
import { collectOm } from "./collectors/om.js";
import { collectMinimal } from "./collectors/minimal.js";
import { collectPiSessions } from "./collectors/pi-sessions.js";
import { collectTaskflow } from "./collectors/taskflow.js";

const STATUS_KEY = "00-inclusiveCost";

interface CostTotals {
	direct: number;
	delegated: number;
	inclusive: number;
	foldedCount: number;
	omCost: number;
	omCount: number;
	omUnknownCount: number;
}

export default function inclusiveCost(pi: ExtensionAPI): void {
	pi.on("session_start", (_event, ctx) => updateStatus(ctx));
	pi.on("turn_end", (_event, ctx) => updateStatus(ctx));
	pi.on("agent_end", (_event, ctx) => updateStatus(ctx));
	pi.on("session_shutdown", (_event, ctx) => ctx.ui.setStatus(STATUS_KEY, undefined));

	pi.registerCommand("cost", {
		description: "Show session cost including delegated runs",
		handler: async (_args, ctx) => {
			const totals = computeTotals(ctx);
			if (!totals) {
				ctx.ui.notify("No session file for this chat yet.", "warning");
				return;
			}
			const lines = [
				`Direct (this thread): $${totals.direct.toFixed(2)}`,
				`Subagents and delegated work: $${totals.delegated.toFixed(2)} (${totals.foldedCount - totals.omCount} contribution${totals.foldedCount - totals.omCount === 1 ? "" : "s"} included)`,
			];
			if (totals.omCount > 0 || totals.omUnknownCount > 0) {
				lines.push(`Observational memory workers: $${totals.omCost.toFixed(2)} (${totals.omCount} priced, ${totals.omUnknownCount} unknown)`);
			}
			lines.push(`Inclusive total: $${totals.inclusive.toFixed(2)} (known costs only)`);
			ctx.ui.notify(lines.join("\n"), "info");
		},
	});
}

function updateStatus(ctx: ExtensionContext): void {
	const totals = computeTotals(ctx);
	const delegatedCount = totals?.foldedCount ?? 0;
	if (!totals || delegatedCount === 0 && totals.omUnknownCount === 0) {
		ctx.ui.setStatus(STATUS_KEY, undefined);
		return;
	}
	ctx.ui.setStatus(STATUS_KEY, ctx.ui.theme.fg("dim", `$${totals.inclusive.toFixed(2)} (incl${totals.omUnknownCount ? `, OM unknown: ${totals.omUnknownCount}` : ""})`));
}

function computeTotals(ctx: ExtensionContext): CostTotals | null {
	let rootFile: string | undefined;
	try {
		rootFile = ctx.sessionManager.getSessionFile();
	} catch {
		return null;
	}
	if (!rootFile) return null;

	const sessions = collectPiSessions(rootFile);
	const archimedes = collectArchimedes(sessions.toolResults);
	const bacnh85 = collectBacnh85(sessions.toolResults, sessions.customMessages);
	const better = collectBetter(sessions.toolResults, undefined, sessions.customEntries);
	const dynamicWorkflows = collectDynamicWorkflows(sessions.toolResults);
	const fabric = collectFabric(rootFile, sessions.toolResults);
	const ferris = collectFerris(sessions.toolResults);
	const j0k3r = collectJ0k3r(sessions.toolResults);
	const herdr = collectHerdrSessions(sessions.toolResults, sessions.customMessages, sessions.sessionFiles, sessions.customEntries);
	const lite = collectLite(sessions.toolResults, sessions.customMessages);
	const minimal = collectMinimal(rootFile);
	const om = collectOm(sessions.customEntries);
	const taskflow = collectTaskflow(sessions.toolResults);
	const delegated = sessions.delegatedCost + archimedes.cost + bacnh85.cost + better.cost + dynamicWorkflows.cost + fabric.cost + ferris.cost + herdr.cost + j0k3r.cost + lite.cost + minimal.cost + taskflow.cost;
	return {
		direct: sessions.directCost,
		delegated,
		inclusive: sessions.directCost + delegated + om.cost,
		foldedCount: sessions.delegatedCount + archimedes.count + bacnh85.count + better.count + dynamicWorkflows.count + fabric.count + ferris.count + herdr.count + j0k3r.count + lite.count + minimal.count + taskflow.count + om.count,
		omCost: om.cost,
		omCount: om.count,
		omUnknownCount: om.unknownCount,
	};
}
