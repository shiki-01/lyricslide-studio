/** Generates a unique id for a parsed StudioLyricsLine. Not cryptographically meaningful. */
let counter = 0;

export function generateLineId(): string {
	counter = (counter + 1) % Number.MAX_SAFE_INTEGER;
	return `l_${Date.now().toString(36)}_${counter.toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}
