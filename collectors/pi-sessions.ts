import fs from "node:fs";
import path from "node:path";

import {
	asRecord,
	parseJsonLines,
	sessionEntryIds,
	sumAssistantCost,
	type AttributedCustomMessage,
	type AttributedToolResult,
} from "./shared.js";

interface SessionHeader {
	id?: string;
	cwd?: string;
	parentSession?: string;
}

export interface PiSessionCollection {
	directCost: number;
	delegatedCost: number;
	delegatedCount: number;
	toolResults: AttributedToolResult[];
	customMessages: AttributedCustomMessage[];
	customEntries: unknown[];
	sessionFiles: ReadonlySet<string>;
}

export async function collectPiSessions(rootFile: string): Promise<PiSessionCollection> {
	const sessionFiles = await discoverSessionTree(rootFile);
	const sessionContributions = new Map<string, number>();
	const headers = new Map<string, SessionHeader>();
	const parentFiles = new Set<string>();
	const entriesByFile = new Map<string, unknown[]>();
	const entryIdsByFile = new Map<string, Set<string>>();
	const toolResults: AttributedToolResult[] = [];
	const customMessages: AttributedCustomMessage[] = [];
	const customEntries: unknown[] = [];

	for (const file of sessionFiles) {
		const header = sessionHeaderFromValue(await readFirstJsonLine(file));
		if (!header) continue;
		headers.set(file, header);
		if (header.parentSession && sessionFiles.has(header.parentSession)) parentFiles.add(header.parentSession);
	}
	for (const file of parentFiles) {
		const entries = await readJsonLines(file);
		entriesByFile.set(file, entries);
		entryIdsByFile.set(file, sessionEntryIds(entries));
	}

	for (const file of sessionFiles) {
		const entries = entriesByFile.get(file) ?? await readJsonLines(file);
		const header = headers.get(file) ?? sessionHeaderFromEntries(entries);
		const inheritedIds = header?.parentSession ? entryIdsByFile.get(header.parentSession) : undefined;
		sessionContributions.set(`pi-session:${file}`, sumAssistantCost(entries, inheritedIds));
		collectAttributedRecords(entries, file, header?.id, header?.cwd, toolResults, customMessages, customEntries, inheritedIds);
	}

	const rootKey = `pi-session:${rootFile}`;
	let delegatedCost = 0;
	for (const [key, cost] of sessionContributions) {
		if (key !== rootKey) delegatedCost += cost;
	}

	return {
		directCost: sessionContributions.get(rootKey) ?? 0,
		delegatedCost,
		delegatedCount: Math.max(0, sessionFiles.size - 1),
		toolResults,
		customMessages,
		customEntries,
		sessionFiles,
	};
}

async function discoverSessionTree(rootFile: string): Promise<Set<string>> {
	const visited = new Set<string>([rootFile]);
	const queue: string[] = [rootFile];
	const childrenByDir = new Map<string, Map<string, string[]>>();
	while (queue.length > 0) {
		const current = queue.shift();
		if (!current) continue;

		const stem = path.basename(current, ".jsonl");
		const nestedRoot = path.join(path.dirname(current), stem);
		for (const descendant of await findNestedSessionFiles(nestedRoot)) {
			if (visited.has(descendant)) continue;
			visited.add(descendant);
			queue.push(descendant);
		}

		const dir = path.dirname(current);
		let byParent = childrenByDir.get(dir);
		if (!byParent) {
			byParent = await indexChildrenByParent(dir);
			childrenByDir.set(dir, byParent);
		}
		for (const file of byParent.get(current) ?? []) {
			if (visited.has(file)) continue;
			visited.add(file);
			queue.push(file);
		}
	}
	return visited;
}

async function indexChildrenByParent(dir: string): Promise<Map<string, string[]>> {
	const files = await listTopLevelSessionFiles(dir);
	const byParent = new Map<string, string[]>();
	const batchSize = 16;
	for (let i = 0; i < files.length; i += batchSize) {
		const batch = files.slice(i, i + batchSize);
		const parents = await Promise.all(batch.map((file) => readParentSession(file)));
		for (let j = 0; j < batch.length; j++) {
			const parent = parents[j];
			if (!parent) continue;
			const list = byParent.get(parent);
			if (list) list.push(batch[j]!);
			else byParent.set(parent, [batch[j]!]);
		}
	}
	return byParent;
}

function collectAttributedRecords(
	entries: unknown[],
	sessionFile: string,
	sessionId: string | undefined,
	cwd: string | undefined,
	toolResults: AttributedToolResult[],
	customMessages: AttributedCustomMessage[],
	customEntries: unknown[],
	excludedEntryIds?: ReadonlySet<string>,
): void {
	for (const entry of entries) {
		const record = asRecord(entry);
		if (typeof record?.id === "string" && excludedEntryIds?.has(record.id)) continue;
		if (record?.type === "custom") customEntries.push(record);
		if (record?.type === "custom_message" && typeof record.customType === "string") {
			customMessages.push({
				sessionFile,
				sessionId,
				customType: record.customType,
				content: record.content,
				details: record.details,
				cwd,
			});
			continue;
		}
		const message = asRecord(record?.message);
		if (record?.type !== "message" || message?.role !== "toolResult") continue;
		if (typeof message.toolName !== "string") continue;
		toolResults.push({
			sessionFile,
			sessionId,
			toolName: message.toolName,
			toolCallId: typeof message.toolCallId === "string" ? message.toolCallId : undefined,
			content: message.content,
			details: message.details,
			usage: message.usage,
			cwd,
		});
	}
}

async function listTopLevelSessionFiles(dir: string): Promise<string[]> {
	try {
		const entries = await fs.promises.readdir(dir, { withFileTypes: true });
		return entries
			.filter((entry) => entry.isFile() && entry.name.endsWith(".jsonl"))
			.map((entry) => path.join(dir, entry.name));
	} catch {
		return [];
	}
}

async function readParentSession(filePath: string): Promise<string | null> {
	const first = asRecord(await readFirstJsonLine(filePath));
	return first?.type === "session" && typeof first.parentSession === "string"
		? first.parentSession
		: null;
}

async function readFirstJsonLine(filePath: string): Promise<unknown> {
	let handle: fs.promises.FileHandle;
	try {
		handle = await fs.promises.open(filePath, "r");
	} catch {
		return null;
	}
	try {
		const buffer = Buffer.alloc(8_192);
		const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
		const firstLine = buffer.toString("utf8", 0, bytesRead).split(/\r?\n/, 1)[0];
		return firstLine ? JSON.parse(firstLine) : null;
	} catch {
		return null;
	} finally {
		await handle.close().catch(() => {});
	}
}

async function readJsonLines(filePath: string): Promise<unknown[]> {
	try {
		return parseJsonLines(await fs.promises.readFile(filePath, "utf8"));
	} catch {
		return [];
	}
}

function sessionHeaderFromEntries(entries: unknown[]): SessionHeader | null {
	return sessionHeaderFromValue(entries[0]);
}

function sessionHeaderFromValue(value: unknown): SessionHeader | null {
	const first = asRecord(value);
	if (first?.type !== "session") return null;
	return {
		id: typeof first.id === "string" ? first.id : undefined,
		cwd: typeof first.cwd === "string" ? first.cwd : undefined,
		parentSession: typeof first.parentSession === "string" ? first.parentSession : undefined,
	};
}

async function findNestedSessionFiles(rootDir: string): Promise<string[]> {
	return findFiles(rootDir, async (entry, parentDir) => {
		const isNestedSession = entry.name === "session.jsonl";
		const isTaskSession = path.basename(parentDir) === "tasks" && entry.name.endsWith(".jsonl");
		return (isNestedSession || isTaskSession) && await isPiSessionFile(path.join(parentDir, entry.name));
	});
}

async function isPiSessionFile(filePath: string): Promise<boolean> {
	return sessionHeaderFromValue(await readFirstJsonLine(filePath)) !== null;
}

async function findFiles(
	rootDir: string,
	matches: (entry: fs.Dirent, parentDir: string) => boolean | Promise<boolean>,
): Promise<string[]> {
	const found: string[] = [];
	const stack = [rootDir];
	while (stack.length > 0) {
		const current = stack.pop();
		if (!current) continue;
		let entries: fs.Dirent[];
		try {
			entries = await fs.promises.readdir(current, { withFileTypes: true });
		} catch {
			continue;
		}
		for (const entry of entries) {
			const fullPath = path.join(current, entry.name);
			if (entry.isDirectory()) stack.push(fullPath);
			else if (entry.isFile() && await matches(entry, current)) found.push(fullPath);
		}
	}
	return found;
}
