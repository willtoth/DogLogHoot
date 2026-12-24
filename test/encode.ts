/** Writes HOOT files, to test signals and damage that the recorded fixtures don't have. */
import { endOfStream, prefixes } from '../src/huffman.ts';

const codes: { bits: number; length: number }[] = [];
for (const [window, match] of prefixes.entries()) codes[match & 0x1ff] ??= { bits: window, length: match >> 9 };

const canLengths = [0, 1, 2, 3, 4, 5, 6, 7, 8, 12, 16, 20, 24, 32, 48, 64];

export const types = {
	boolean: 1,
	int64: 2,
	float: 3,
	double: 4,
	string: 5,
	'boolean[]': 6,
	'int64[]': 7,
	'float[]': 8,
	'double[]': 9,
	'string[]': 10,
	schema: 11,
	struct: 12,
	network: 13,
};

export class HootWriter {
	private readonly wide: boolean;
	private out = new Uint8Array(1024);
	private length = 80;
	private bits = 0;
	private buffered = 0;
	private readonly payloads = new Map<number, Uint8Array>();

	constructor({ compliancy = 21, bus = 'All networks' } = {}) {
		this.wide = compliancy === 21;
		this.out.set(new TextEncoder().encode(bus));
		this.out[70] = compliancy;
		this.out[71] = this.wide ? 2 : 1;
	}

	private symbol(symbol: number): void {
		const { bits, length } = codes[symbol]!;
		this.bits |= bits << this.buffered;
		this.buffered += length;
		while (this.buffered >= 8) this.flush();
	}

	private flush(): void {
		if (this.length === this.out.length) {
			const out = new Uint8Array(this.out.length * 2);
			out.set(this.out);
			this.out = out;
		}
		this.out[this.length++] = this.bits & 0xff;
		this.bits >>>= 8;
		this.buffered -= 8;
	}

	private record(id: number, time: number, network: number, payload: Uint8Array, extended: boolean): void {
		const code = extended ? 15 : canLengths.findIndex((length) => length >= payload.length);
		const header = new DataView(new ArrayBuffer(15));
		header.setUint32(0, id, true);
		header.setUint32(4, (time - 1) >>> 0, true);
		header.setUint16(8, (code << 12) | (extended ? 0x800 : 0) | Math.floor((time - 1) / 2 ** 32), true);
		header.setUint8(10, network);
		const plain = this.wide ? 11 : 10;
		for (let i = 0; i < plain; i++) this.symbol(header.getUint8(i));
		if (extended) {
			header.setUint32(11, payload.length, true);
			for (let i = 11; i < 15; i++) this.symbol(header.getUint8(i));
		}
		const bytes = new Uint8Array(extended ? payload.length : canLengths[code]!);
		bytes.set(payload);
		const previous = this.payloads.get(id);
		for (const [i, byte] of bytes.entries()) this.symbol((byte - (previous?.[i] ?? 0)) & 0xff);
		this.payloads.set(id, bytes);
	}

	can(id: number, time: number, payload: Uint8Array, network = 0): this {
		this.record(id, time, network, payload, false);
		return this;
	}

	custom(kind: 'value' | 'name' | 'unit' | 'schema', type: keyof typeof types, signal: number, time: number, payload: Uint8Array): this {
		const top = { value: 0xe0, name: 0xe1, unit: 0xe2, schema: 0xe3 }[kind];
		const extended = payload.length > 64;
		const id = ((top << 24) | (types[type] << 18) | (extended ? 0 : (payload.length & 63) << 12) | signal) >>> 0;
		this.record(id, time, 0, payload, extended);
		return this;
	}

	name(type: keyof typeof types, signal: number, name: string): this {
		return this.custom('name', type, signal, 1, text(name));
	}

	finish(endMarker = true): Uint8Array<ArrayBuffer> {
		if (endMarker) this.symbol(endOfStream);
		this.buffered = Math.ceil(this.buffered / 8) * 8;
		while (this.buffered > 0) this.flush();
		return this.out.slice(0, this.length);
	}
}

export const text = (value: string) => new TextEncoder().encode(value);
export const doubles = (...values: number[]) => new Uint8Array(Float64Array.from(values).buffer);
export const int64s = (...values: bigint[]) => new Uint8Array(BigInt64Array.from(values).buffer);
export const strings = (...values: string[]) =>
	new Uint8Array(
		values.flatMap((value) => {
			const bytes = text(value);
			return [...new Uint8Array(Uint32Array.of(bytes.length).buffer), ...bytes];
		}),
	);

/** A payload with `value` in some of its bits. */
export function packed(length: number, ...fields: [bit: number, width: number, value: number][]) {
	let bits = 0n;
	for (const [bit, width, value] of fields) bits |= BigInt.asUintN(width, BigInt(value)) << BigInt(bit);
	return Uint8Array.from({ length }, (_, i) => Number((bits >> BigInt(i * 8)) & 0xffn));
}
