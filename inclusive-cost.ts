import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import fs from "node:fs";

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

function importCollectors() {
	return Promise.all([
		import("./collectors/archimedes.js"),
		import("./collectors/bacnh85.js"),
		import("./collectors/better.js"),
		import("./collectors/dynamic-workflows.js"),
		import("./collectors/fabric.js"),
		import("./collectors/ferris.js"),
		import("./collectors/herdr-sessions.js"),
		import("./collectors/j0k3r.js"),
		import("./collectors/lite.js"),
		import("./collectors/minimal.js"),
		import("./collectors/om.js"),
		import("./collectors/pi-sessions.js"),
		import("./collectors/taskflow.js"),
	]);
}

type CollectorModules = Awaited<ReturnType<typeof importCollectors>>;
let collectorsPromise: Promise<CollectorModules> | undefined;

function loadCollectors(): Promise<CollectorModules> {
	if (!collectorsPromise) {
		collectorsPromise = importCollectors().catch((err) => {
			collectorsPromise = undefined;
			throw err;
		});
	}
	return collectorsPromise;
}

export default function inclusiveCost(pi: ExtensionAPI): void {
	let statusGeneration = 0;

	const refreshStatus = async (ctx: ExtensionContext): Promise<void> => {
		const generation = ++statusGeneration;
		const totals = await computeTotals(ctx);
		if (generation !== statusGeneration) return;
		const delegatedCount = totals?.foldedCount ?? 0;
		if (!totals || delegatedCount === 0 && totals.omUnknownCount === 0) {
			ctx.ui.setStatus(STATUS_KEY, undefined);
			return;
		}
		ctx.ui.setStatus(STATUS_KEY, ctx.ui.theme.fg("dim", `$${totals.inclusive.toFixed(2)} (incl${totals.omUnknownCount ? `, OM unknown: ${totals.omUnknownCount}` : ""})`));
	};

	pi.on("session_start", (_event, ctx) => {
		ctx.ui.setStatus(STATUS_KEY, undefined);
		const generation = statusGeneration + 1;
		void refreshStatus(ctx).catch(() => {
			if (generation !== statusGeneration) return;
			try {
				ctx.ui.notify("Could not refresh inclusive cost.", "warning");
			} catch {
				// Ignore stale UI contexts when the host disposes without session_shutdown.
			}
		});
	});
	pi.on("turn_end", (_event, ctx) => refreshStatus(ctx));
	pi.on("agent_end", (_event, ctx) => refreshStatus(ctx));
	pi.on("session_shutdown", (_event, ctx) => {
		statusGeneration++;
		ctx.ui.setStatus(STATUS_KEY, undefined);
	});

	pi.registerCommand("cost", {
		description: "Show session cost including delegated runs",
		handler: async (_args, ctx) => {
			const totals = await computeTotals(ctx);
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

async function computeTotals(ctx: ExtensionContext): Promise<CostTotals | null> {
	let rootFile: string | undefined;
	try {
		rootFile = ctx.sessionManager.getSessionFile();
	} catch {
		return null;
	}
	if (!rootFile) return null;
	try {
		if (!(await fs.promises.stat(rootFile)).isFile()) return null;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
		throw error;
	}

	const [
		{ collectArchimedes },
		{ collectBacnh85 },
		{ collectBetter },
		{ collectDynamicWorkflows },
		{ collectFabric },
		{ collectFerris },
		{ collectHerdrSessions },
		{ collectJ0k3r },
		{ collectLite },
		{ collectMinimal },
		{ collectOm },
		{ collectPiSessions },
		{ collectTaskflow },
	] = await loadCollectors();

	const sessions = await collectPiSessions(rootFile);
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
