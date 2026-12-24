import { parseStructSpecification, StructRegistry, type StructPayload } from 'wpilib-struct';

/** Studio has its own layouts for these, and rejects a log whose schemas differ. */
const geometry = new Map(
	Object.entries({
		Translation2d: 'double x;double y',
		Rotation2d: 'double value',
		Pose2d: 'Translation2d translation;Rotation2d rotation',
		Transform2d: 'Translation2d translation;Rotation2d rotation',
		Translation3d: 'double x;double y;double z',
		Quaternion: 'double w;double x;double y;double z',
		Rotation3d: 'Quaternion q',
		Pose3d: 'Translation3d translation;Rotation3d rotation',
		Transform3d: 'Translation3d translation;Rotation3d rotation',
		ChassisSpeeds: 'double vx;double vy;double omega',
		SwerveModuleState: 'double speed;Rotation2d angle',
		SwerveModulePosition: 'double distance;Rotation2d angle',
	}),
);
const maxSchemas = 256;

type Value = number | boolean | string | Value[] | { [key: string]: Value };

/** Checks and decodes struct values. One schema that Studio rejects would otherwise fail the whole log. */
export class Structs {
	/** Schemas to register with Studio, in the order they were first used. */
	readonly used = new Map<string, string>();
	private readonly registry = new StructRegistry({ codeGeneration: false });
	private readonly specifications: ReadonlyMap<string, string>;
	private readonly costs = new Map<string, number>();

	constructor(specifications: ReadonlyMap<string, string>) {
		this.specifications = specifications;
		for (const [name, specification] of specifications) {
			try {
				this.registry.register(name, specification);
			} catch {
				// Reported by `prepare()` if a signal uses it.
			}
		}
	}

	/** Check a schema and those it contains, and mark them as used. Returns the message size of a decoded value. */
	prepare(name: string, parents: readonly string[] = []): number {
		const known = this.costs.get(name);
		if (known !== undefined) return known;
		const specification = this.specifications.get(name);
		if (specification === undefined) throw new Error(`The schema for ${name} is missing.`);
		if (!/^\w+$/u.test(name) || parents.includes(name) || parents.length > 32) {
			throw new Error(`Studio does not support the schema for ${name}.`);
		}
		const fields = parseStructSpecification(specification);
		const standard = geometry.get(name);
		if (
			fields.length === 0 ||
			new Set(fields.map((field) => field.name)).size !== fields.length ||
			(standard !== undefined && JSON.stringify(parseStructSpecification(standard)) !== JSON.stringify(fields))
		) {
			throw new Error(`Studio does not support the schema for ${name}.`);
		}
		let cost = 16;
		for (const field of fields) {
			const count = field.arraySize ?? 1;
			const primitive = /^(?:bool|char|u?int(?:8|16|32|64)|float(?:32|64)?|double)$/u.test(field.value);
			cost += 16 + field.name.length * 2 + count * (primitive ? 16 : this.prepare(field.value, [...parents, name]));
		}
		// Studio allows 65,536 fields. This is stricter, and far beyond what fits in a log record.
		if (cost > 1 << 20) throw new Error(`The schema for ${name} is too large.`);
		if (!(Number(this.registry.getByteLength(name)) > 0)) throw new Error(`The schema for ${name} is incomplete.`);
		if (this.used.size >= maxSchemas) throw new Error('The log has too many struct schemas.');
		this.used.set(name, specification);
		this.costs.set(name, cost);
		return cost;
	}

	byteLength(name: string): number {
		return Number(this.registry.getByteLength(name));
	}

	/** `undefined` if the value has a number Studio can't show. */
	decode(name: string, array: boolean, bytes: Uint8Array): Value | undefined {
		const decoded = array ? this.registry.decodeArray(name, bytes) : this.registry.decode(name, bytes);
		if (typeof decoded === 'string') throw new Error(`The schema for ${decoded} is missing.`);
		return plain(decoded);
	}
}

function plain(value: StructPayload[string] | StructPayload[]): Value | undefined {
	switch (typeof value) {
		case 'bigint': {
			const number = Number(value);
			return Number.isSafeInteger(number) ? number : undefined;
		}
		case 'number':
			return Number.isFinite(value) ? value : undefined;
		case 'object': {
			if (Array.isArray(value)) {
				const result: Value[] = [];
				for (const item of value) {
					const copy = plain(item);
					if (copy === undefined) return undefined;
					result.push(copy);
				}
				return result;
			}
			const result: { [key: string]: Value } = {};
			for (const [key, item] of Object.entries(value)) {
				const copy = plain(item);
				if (copy === undefined) return undefined;
				result[key] = copy;
			}
			return result;
		}
		default:
			return value;
	}
}
