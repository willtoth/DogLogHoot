/** Runs the parser like Studio does, and enforces the rules that make Studio reject a log. */
import assert from 'node:assert/strict';
import type { LogColumn, LogWriter } from '@team581/doglog-studio-extension/parser';
import parser from '../src/hoot.ts';

export type Entry = { type: string; unit: unknown; times: number[]; values: any[] };
export type Log = { entries: Map<string, Entry>; warnings: string[]; structs: Map<string, string>; columns: LogColumn<any>[] };

function size(value: unknown): number {
	if (typeof value === 'string') return 16 + value.length * 2;
	if (ArrayBuffer.isView(value)) return 16 + value.byteLength;
	if (Array.isArray(value)) return value.reduce((sum: number, item) => sum + size(item), 16);
	if (typeof value === 'object' && value) {
		return Object.entries(value).reduce((sum, [key, item]) => sum + key.length * 2 + size(item), 16);
	}
	return 16;
}

function check(type: string, value: unknown): void {
	if (type.endsWith('[]')) {
		assert.ok(Array.isArray(value));
		for (const item of value) check(type.slice(0, -2), item);
	} else if (type === 'int64') assert.ok(Number.isSafeInteger(value));
	else if (type === 'double' || type === 'float') assert.ok(Number.isFinite(value));
	else if (type === 'boolean' || type === 'string') assert.equal(typeof value, type);
	else {
		assert.match(type, /^struct:\w+$/u);
		(function visit(item: unknown): void {
			if (typeof item === 'number') assert.ok(Number.isFinite(item));
			else if (typeof item === 'object' && item) Object.values(item).forEach(visit);
			else assert.ok(typeof item === 'string' || typeof item === 'boolean');
		})(value);
	}
}

export async function open(bytes: Uint8Array<ArrayBuffer>, chunk?: number): Promise<Log> {
	const log: Log = { entries: new Map(), warnings: [], structs: new Map(), columns: [] };
	const writer = {
		registerColumn: (column: LogColumn<any>) => log.columns.push(column),
		registerStruct: (name: string, specification: string) => log.structs.set(name, specification),
		warn: (message: string) => log.warnings.push(message),
		setProgress: (fraction: number) => assert.ok(fraction >= 0 && fraction <= 1),
	} as unknown as LogWriter;
	if (chunk) {
		const chunks = Array.from({ length: Math.ceil(bytes.length / chunk) }, (_, i) => bytes.slice(i * chunk, (i + 1) * chunk));
		const stream = new ReadableStream<Uint8Array<ArrayBuffer>>({
			start(controller) {
				for (const part of chunks) controller.enqueue(part);
				controller.close();
			},
		});
		await parser.parseStream!(stream, writer);
	} else {
		await parser.parse(new File([bytes], 'log.hoot'), writer);
	}
	for (const { name, type, metadata, timestamps, timestampUnit, read } of log.columns) {
		assert.equal(timestampUnit, 'us');
		const raw = (await read()) as any;
		assert.ok(size({ raw: raw.dictionary ?? (Array.isArray(raw) ? raw.slice(0, 65536) : 0) }) < 3.4 * 1024 * 1024);
		const values: any[] = raw.dictionary ? Array.from(raw.codes as Uint32Array, (code) => raw.dictionary[code]) : Array.from(raw);
		assert.equal(values.length, timestamps.length, name);
		for (const value of values) check(type, value);
		const entry: Entry = log.entries.get(name) ?? { type, unit: metadata?.['unit'], times: [], values: [] };
		assert.equal(entry.type, type, name);
		for (const time of timestamps) entry.times.push(time);
		for (const value of values) entry.values.push(value);
		log.entries.set(name, entry);
	}
	return log;
}

export function at({ entries }: Log, name: string, seconds: number): unknown {
	const entry = entries.get(name);
	assert.ok(entry, `${name} is missing`);
	return entry.values[entry.times.indexOf(Math.round(seconds * 1e6))];
}
