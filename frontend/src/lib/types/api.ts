/**
 * Contract types for the local AI alignment backend (FastAPI, 127.0.0.1:8765).
 * Mirrors backend/src/lyricslide_backend/schemas.py (camelCase JSON aliases).
 */

export type DeviceType = 'cuda' | 'mps' | 'cpu';
export type EngineType = 'stable-ts' | 'ctc-forced-aligner';
export type EndTimestampMode = 'always' | 'gap' | 'never';
export type JobEventType = 'queued' | 'stage' | 'progress' | 'completed' | 'cancelled' | 'error';
export type AlignMode = 'full' | 'words-only';
export type WordGranularity = 'word' | 'char';

export interface HealthResponse {
	status: 'ok';
	version: string;
	device: DeviceType;
	gpuName: string | null;
	ffmpegAvailable: boolean;
	demucsAvailable: boolean;
	availableEngines: string[];
}

export interface AudioUploadResponse {
	audioId: string;
	filename: string;
	durationMs: number;
	sampleRate: number;
	channels: number;
	needsTranscode: boolean;
	sourceUrl: string;
}

export interface AlignLineInput {
	id?: string | null;
	text: string;
	timestamp?: number | null;
	endTimestamp?: number | null;
	sliceEndTimestamp?: number | null;
}

export interface AlignRequest {
	audioId: string;
	lines?: AlignLineInput[] | null;
	lyricsText?: string | null;
	language?: string;
	model?: string;
	engine?: EngineType;
	mode?: AlignMode;
	granularity?: WordGranularity;
	useDemucs?: boolean;
	useVad?: boolean;
	endTimestampMode?: EndTimestampMode;
	gapThresholdMs?: number;
}

export interface AlignJobCreateResponse {
	jobId: string;
	status: string;
}

export interface AlignedWord {
	text: string;
	startMs: number;
	endMs: number;
	confidence: number;
}

export interface AlignedLine {
	index: number;
	id: string | null;
	timestamp: number;
	endTimestamp: number | null;
	text: string;
	confidence: number;
	words: AlignedWord[];
}

export interface VadSegment {
	startMs: number;
	endMs: number;
}

export interface AlignResult {
	lines: AlignedLine[];
	vadSegments: VadSegment[];
	hasVocals: boolean;
	vocalsUrl: string | null;
	engine: string;
	model: string;
	durationMs: number;
}

export interface JobEvent {
	jobId: string;
	type: JobEventType;
	stage: string | null;
	progress: number;
	message: string;
	result: AlignResult | null;
	error: string | null;
}
